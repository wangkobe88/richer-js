#!/usr/bin/env node
// ============================================================================
// 离线批量代币分类——token_profiles 表构建（批 3.1 分类器首个离线驱动，2026-09-23）
//
// token 全集两种口径（可同时给，取并集；至少给一个）：
//   --experiment <id>  一个实验涉及的全部 token（experiment_tokens，回测实验自动解析源实验）
//   --days <N>         自「最新 ticks 时刻」往前 N 天内创建的 token（wss_events token_create；T266 2026-11-30
//                      用户裁定「跑数据从最新的数据往前回溯 14 天或更久」——daily 管线的 scope 是 virtual 实验，
//                      无实验在跑时不产出，近期票的分类行长期缺失/停留在旧版分类器）
// 对 token 全集从 wss_price_ticks 拉全史 ticks → slim tick（mine 同构映射：含尘/outlier，
// priceReliable=!outlier&&px>0&&bnb>=minTickBnb）→ classifyToken（bsc-v3，
// wash/pump_dump/high_mcap_wash/quality/high_mcap/normal/low_quality/low_activity；
// v2 起顺带产出涨幅 max/final_change_percent——BNB 计价，base=首个可用价 tick，
// 退役页面涨幅分析的替代数据源，web/压缩/清理一律读 token_profiles 两列）
// → upsert token_profiles（token_address 全局 PK，与在线 OPB 同 shape）。
//
// 处理形态（T266 2026-11-30 起按块流式）：全集按地址排序后切块（缺省 2000 token/块），逐块
// 「拉 ticks → 排链上真序 → 分类 → upsert」，块完成即释放——--days 45 = 42 万 token / 876 万 tick
// （占 token_profiles 全表 86%），旧「全量驻留内存再统一分类」形态内存与进度都不可控。
// --experiment 小集合通常一块跑完，输出协议行（daily 管线 lib/parse.js 逐行锚定）逐字保留。
//   --resume <file>    断点续跑（可选）：每块 upsert 成功即把块号追加进文件，重启带 --resume 跳过已完成块。
//                      文件首行=全集指纹（token 数/首尾地址/块大小/分类器版本），指纹不符即拒跑——
//                      --days 的「最新 ticks」锚会随采集移动 → 全集变 → 块界错位，续跑将静默漏票。
// 时间窗取票（--days）：wss_events token_create 按天切片 + 片内 (block_time, token_address) 复合 keyset 翻页
// （forEachTokenCreatePage）——单页候选行 ≤ 当日行数，开销有上界。
//
// category_visible_at 口径：离线用 computeFirstIdleVisibleAt（复刻 OPB 双触发
// 首 idle/bigIdle 可见时刻），无空窗（token 仍活）→ null → 回退 classified_at（保守）。
// 重复 upsert 幂等（onConflict token_address 覆盖重分类）。
//
// 用法：node scripts/build-token-profiles.cjs (--experiment <id> | --days <N>) [--resume <file>]
// 重查询（全史 ticks）——只在 182 远程跑（红线）；--days 大窗（数十万 token）须 NODE_OPTIONS=--max-old-space-size=8192。
// ============================================================================
const path = require('path');
const fs = require('fs');
if (require.main === module) {
  const { runToolDispatch } = require('./lib/richer-tool-dispatch.cjs');
  const _dispatch = runToolDispatch({
    name: 'build-token-profiles',
    wt: path.join(__dirname, '..'),
    argv: process.argv.slice(2),
    rustArgs: (args) => ['build-token-profiles', ...args],
  });
  if (_dispatch.handled) process.exit(_dispatch.exitCode);
}

require('dotenv').config({ path: path.join(__dirname, '../', 'config/.env') });
const { classifyToken, computeFirstIdleVisibleAt, mapDbTickRow, CLASSIFIER_VERSION } = require('./shared/token-classifier');
const { DEFAULT_SCORING_PARAMS } = require('./shared/classifier-constants');

const UPSERT_BATCH = 100;            // token_profiles upsert 行/批
const TICK_BATCH = 100;              // ticks 查询 token/批（地址 .in ≤100）
const TICK_PAGE = 1000;              // ticks 查询行/页（PostgREST max-rows）
const CREATE_PAGE = 1000;            // token_create 全集行/页
const CHUNK_TOKENS_DEFAULT = 2000;   // 流式处理块大小（token/块）
const DAY_MS = 86400000;

/**
 * 时间窗全集分页的 keyset 过滤串：(block_time, token_address) 复合键（supabase `.or()` 逻辑树）。
 * token_create 的 block_time 是秒级、同秒多行——只用 block_time 单键时页界落在同秒行组中间必漏行/重复；
 * token_address 单键排序则须对全窗行排序（182 实测 45d 窗：首屏 8s statement timeout、翻页 4.3s/页）。
 * @param {{bt:string,addr:string}|null} cursor 上一页末行的 (block_time, token_address)；片内首屏 null
 * @returns {string|null} supabase `.or()` 逻辑树串（block_time 晚于游标 ∨ 同秒且地址大于游标）
 */
function tokenCreateKeysetFilter(cursor) {
  if (!cursor) return null;
  return `block_time.gt.${cursor.bt},and(block_time.eq.${cursor.bt},token_address.gt.${cursor.addr})`;
}

/**
 * 时间窗 token_create 全集翻页：按天切片，片内 (block_time, token_address) 复合 keyset。
 * 为什么切片：库内无 (block_time, token_address) 复合索引，片内排序须对候选行做 top-N 排序——不切片时候选行 =
 * 「游标到窗尾」的全部行（182 实测 45d 窗 ~480ms/页、首屏 5s；库有负载时超 8s statement timeout，429 页里任一页超时
 * 整轮即败）；切成一天后候选行 ≤ 当日 token_create 行（万级），单页开销有上界。
 * 同键重复行（同 token 同秒两行）落在页界时只取到一行——全集按 token 去重，无影响。
 * @param {object} sb supabase client
 * @param {{sinceMs:number, untilMs:number}} win 时间窗闭区间 [sinceMs, untilMs]（毫秒）
 * @param {(rows:Array)=>void} onPage 每页回调（按 (block_time, token_address) 升序）
 */
async function forEachTokenCreatePage(sb, win, onPage) {
  const slices = Math.max(1, Math.ceil((win.untilMs - win.sinceMs) / DAY_MS));
  for (let k = 0; k < slices; k++) {
    const sliceStart = win.sinceMs + k * DAY_MS;
    const sliceEnd = k === slices - 1 ? win.untilMs + 1 : sliceStart + DAY_MS;   // 末片上界开区间 → 含 untilMs 本身
    const fromIso = new Date(sliceStart).toISOString(), toIso = new Date(sliceEnd).toISOString();
    let cursor = null;
    for (;;) {
      let q = sb.from('wss_events').select('token_address,platform,payload,block_time')
        .eq('kind', 'token_create').gte('block_time', fromIso).lt('block_time', toIso)
        .order('block_time', { ascending: true }).order('token_address', { ascending: true }).limit(CREATE_PAGE);
      const flt = tokenCreateKeysetFilter(cursor);
      if (flt) q = q.or(flt);
      const { data, error } = await q;
      if (error) throw new Error(`wss_events token_create 查询失败（片 ${fromIso} ~ ${toIso}，${cursor ? '片内续页' : '片内首页'}）: ` + error.message);
      if (!data || !data.length) break;
      onPage(data);
      if (data.length < CREATE_PAGE) break;
      const last = data[data.length - 1];
      cursor = { bt: last.block_time, addr: last.token_address };
    }
  }
}

/** 续跑文件首行：全集指纹（续跑时块界与分类器版本必须与首跑一致） */
function universeFingerprint(tokenList, chunkTokens) {
  return `# universe=${tokenList.length} first=${tokenList[0] || ''} last=${tokenList[tokenList.length - 1] || ''} chunk=${chunkTokens} classifier=${CLASSIFIER_VERSION}`;
}

/** 读续跑文件 → 已完成块号集合；指纹不符 / 格式非法 throw（宁拒跑不漏票） */
function readResumeFile(file, fingerprint) {
  const done = new Set();
  if (!fs.existsSync(file)) return done;
  let head = null;
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) { if (head === null) head = line; continue; }
    if (!/^\d+$/.test(line)) throw new Error(`续跑文件格式非法（非块号行）: ${file} → ${line}`);
    done.add(Number(line));
  }
  if (head === null) throw new Error(`续跑文件缺首行指纹，拒跑: ${file}`);
  if (head !== fingerprint) {
    throw new Error(`续跑文件指纹不符，拒跑（token 全集/块大小/分类器版本已变；换新文件或删旧文件重新开始）\n  文件 ${head}\n  当前 ${fingerprint}`);
  }
  return done;
}

function buildProfileRow(addr, r, visMs, nowIso) {
  return {
    token_address: addr,
    category: r.category,
    source: 'offline',
    classifier_version: CLASSIFIER_VERSION,
    classified_at: nowIso,
    category_visible_at: visMs != null ? new Date(visMs).toISOString() : nowIso,
    peak_mcap_usd: r.maxMarketCap || 0,
    max_change_percent: r.maxChangePercent ?? null,   // (可用价峰-基准)/基准*100，BNB 计价；null=无可用价 tick
    final_change_percent: r.finalChangePercent ?? null,
    profile: {
      version: 1,
      category: r.category,
      source: 'offline',
      classified_at: nowIso,
      classifier_version: CLASSIFIER_VERSION,
      max_market_cap_usd: r.maxMarketCap || 0,
      max_change_percent: r.maxChangePercent ?? null,
      final_change_percent: r.finalChangePercent ?? null,
      class_info: r.classInfo,
      config_snapshot: { qualityMarketCapThreshold: DEFAULT_SCORING_PARAMS.qualityMarketCapThreshold },
      reason: r.reason || null,
      category_visible_at: visMs != null ? new Date(visMs).toISOString() : nowIso,
      flash_crash_period: r.flashCrashPeriod || null,   // 闪崩段；无闪崩段时=块砸盘段（bsc-v3）
      block_dump: r.blockDump || null,                  // 块砸盘段（bsc-v3 第二判据；{peakTime,peakPrice,floorTime,floorPrice,blocks,dropPct} | null）
      violent_crash_blocks: r.violentCrashBlocks || [],
      first_tick_time: r.firstTickTime ? new Date(r.firstTickTime).toISOString() : null,
      last_tick_time: r.lastTickTime ? new Date(r.lastTickTime).toISOString() : null,
      conflict: null,
    },
  };
}

/** 无 tick 的 token（实验记录但无成交流）：low_activity 占位（MIN_TICKS 语义同构） */
function buildNoTickRow(addr, nowIso) {
  return {
    token_address: addr, category: 'low_activity', source: 'offline',
    classifier_version: CLASSIFIER_VERSION, classified_at: nowIso, category_visible_at: nowIso,
    peak_mcap_usd: 0, max_change_percent: null, final_change_percent: null,
    profile: { version: 1, category: 'low_activity', source: 'offline', classified_at: nowIso, classifier_version: CLASSIFIER_VERSION, max_market_cap_usd: 0, max_change_percent: null, final_change_percent: null, class_info: null, reason: 'low_activity: 无 ticks', category_visible_at: nowIso, flash_crash_period: null, block_dump: null, violent_crash_blocks: [], first_tick_time: null, last_tick_time: null, conflict: null },
  };
}

/**
 * @param {{argv?:string[], chunkTokens?:number}} [opts] 测试注入用（argv 缺省 = process.argv.slice(2)；chunkTokens 缺省 CHUNK_TOKENS_DEFAULT）
 */
async function main(opts = {}) {
  const argv = opts.argv || process.argv.slice(2);
  const chunkTokens = opts.chunkTokens || CHUNK_TOKENS_DEFAULT;
  let expId = null, days = null, resumeFile = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--experiment') expId = argv[++i];
    else if (argv[i] === '--days') days = Number(argv[++i]);
    else if (argv[i] === '--resume') resumeFile = argv[++i];
    else { console.error(`未知参数: ${argv[i]}`); process.exit(1); }
  }
  if (!expId && days == null) { console.error('须给 --experiment <experimentId> 或 --days <N>（可同时给）'); process.exit(1); }
  if (days != null && !(Number.isFinite(days) && days > 0)) { console.error(`--days 非法: ${days}（须为正数）`); process.exit(1); }

  const { dbManager } = require('../src/services/dbManager');
  const sb = dbManager.getClient();
  const meta = new Map();   // token → totalSupply

  if (expId) {
    // ── 回测实验 → 源实验（experiment_tokens 挂源）──
    const { data: exp, error: expErr } = await sb.from('experiments').select('id,config').eq('id', expId).single();
    if (expErr || !exp) { console.error('实验不存在:', expErr && expErr.message); process.exit(1); }
    let cfg = exp.config || {};
    if (typeof cfg === 'string') cfg = JSON.parse(cfg);
    const srcId = (cfg.backtest && cfg.backtest.sourceExperimentId) || expId;
    console.log(`实验 ${expId.slice(0, 8)} → 代币源实验 ${srcId.slice(0, 8)}`);

    // ── experiment_tokens：token 全集 + totalSupply（raw_api_data，mine 路 2 同构）──
    const tokens = [];
    for (let off = 0; ; off += 1000) {
      // 复合排序 (created_at, token_address)：仅 created_at 排序时同批批量插入的行全部并列（实测回测窗口实验 9297 行
      // created_at 全等），PostgREST 对并列行不保证跨页稳定 → range 翻页静默漏行（实测漏 131 票）。token_address
      // 作次级键让不同票全序确定；并列残差只剩同一 token 的重复行（token 级去重不受影响）。
      const { data, error } = await sb.from('experiment_tokens')
        .select('token_address, raw_api_data, created_at')
        .eq('experiment_id', srcId).order('created_at', { ascending: true }).order('token_address', { ascending: true }).range(off, off + 999);
      if (error) throw new Error('experiment_tokens 查询失败: ' + error.message);
      tokens.push(...(data || []));
      if (!data || data.length < 1000) break;
    }
    // 同 token 多行取最新（mine 同构）
    for (const r of tokens) {
      const ts = Number(r.raw_api_data && r.raw_api_data.totalSupply);
      meta.set(r.token_address, Number.isFinite(ts) && ts > 0 ? ts : 0);
    }
    console.log(`--experiment token ${meta.size}`);
  }

  if (days != null) {
    // ── 时间窗口径：最新 ticks 时刻往前 N 天内创建的 token（wss_events token_create；按天切片 + 片内复合 keyset 分页）──
    // 「最新数据」锚 = wss_price_ticks 最大 id 行的 block_time（非墙钟——采集有停采期，墙钟回溯会漏掉停采前的数据）
    const { data: latest, error: latestErr } = await sb.from('wss_price_ticks').select('id,block_time')
      .order('id', { ascending: false }).limit(1);
    if (latestErr || !latest || !latest.length) throw new Error('wss_price_ticks 最新行查询失败: ' + (latestErr && latestErr.message));
    const latestMs = new Date(latest[0].block_time).getTime();
    const sinceMs = latestMs - days * DAY_MS;
    const sinceIso = new Date(sinceMs).toISOString();
    const { FLAP_TOTAL_SUPPLY } = require('../src/collectors/flap-ankr-ws-collector.js');
    const { GANG_TOTAL_SUPPLY } = require('../src/collectors/gang-ankr-ws-collector.js');
    let n = 0;
    await forEachTokenCreatePage(sb, { sinceMs, untilMs: latestMs }, (data) => {
      for (const r of data) {
        // 发行量口径同 OPB 全史路径：flap/gang 固定常量，four.meme 取 payload.totalSupply
        let supply = Number(r.payload && r.payload.totalSupply);
        if (r.platform === 'flap') supply = FLAP_TOTAL_SUPPLY;
        else if (r.platform === 'gang') supply = GANG_TOTAL_SUPPLY;
        if (!meta.has(r.token_address)) { meta.set(r.token_address, Number.isFinite(supply) && supply > 0 ? supply : 0); n++; }
      }
    });
    console.log(`--days ${days}：自最新 ticks ${latest[0].block_time} 回溯至 ${sinceIso}，新建 token ${n}`);
  }
  // 全集按地址排序：块界与库返回序无关（续跑可复现）
  const tokenList = [...meta.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  console.log(`token 全集 ${tokenList.length}`);   // 协议行（daily 管线 parse.js 锚定 `^token 全集 N$`，勿加后缀；分类器版本见「写入」行）

  // ── 续跑文件 ──
  let done = new Set();
  if (resumeFile) {
    const fp = universeFingerprint(tokenList, chunkTokens);
    done = readResumeFile(resumeFile, fp);
    if (!fs.existsSync(resumeFile)) fs.writeFileSync(resumeFile, fp + '\n');
    if (done.size) console.log(`[续跑] ${resumeFile} 已完成 ${done.size} 块，跳过`);
  }

  // ── 按块流式：拉全史 ticks（.in 100/批 + range 1000 分页）→ 链上真序 → 分类 → upsert ──
  const chunkCount = Math.ceil(tokenList.length / chunkTokens);
  const dist = new Map();
  let totalTicks = 0, tokensWithTicks = 0, written = 0, fetchMs = 0;
  const t0 = Date.now();
  for (let c = 0; c < chunkCount; c++) {
    if (done.has(c)) continue;
    const part = tokenList.slice(c * chunkTokens, (c + 1) * chunkTokens);
    const tLoad = Date.now();
    const slimByTok = new Map();
    let chunkTicks = 0;
    for (let i = 0; i < part.length; i += TICK_BATCH) {
      const batch = part.slice(i, i + TICK_BATCH);
      for (let off = 0; ; off += TICK_PAGE) {
        const { data, error } = await sb.from('wss_price_ticks')
          .select('token_address,trader_address,trade_type,block_time,block_number,log_index,bnb_amount,price_bnb,price_usd,price_outlier')
          .in('token_address', batch).order('block_time', { ascending: true }).range(off, off + TICK_PAGE - 1);
        if (error) throw new Error('ticks 查询失败: ' + error.message);
        for (const t of (data || [])) {
          const slim = mapDbTickRow(t); // DB 行 → slim tick（与在线 OPB 全史路径共用的单一真相）
          if (!slim) continue;
          if (!slimByTok.has(t.token_address)) slimByTok.set(t.token_address, []);
          slimByTok.get(t.token_address).push(slim);
          chunkTicks++;
        }
        if (!data || data.length < TICK_PAGE) break;
      }
    }
    // ★链上真序 (ts, blockNumber, logIndex)：库查询只按 block_time（秒级）排序，同秒多笔的块内顺序由库返回序决定
    //   （非链上真序）。BSC 现行 ~0.45s/块、99% 的票同秒多笔——闪崩段/暴力块/块砸盘的「块末价」依赖块内真序，
    //   缺 log_index 时分类结果随返回序漂移（实测 1.1~1.8% 可分类票类别翻转，主方向 wash→high_mcap_wash）。
    for (const arr of slimByTok.values()) arr.sort((x, y) => x.ts - y.ts || x.blockNumber - y.blockNumber || (x.logIndex ?? 0) - (y.logIndex ?? 0));
    fetchMs += Date.now() - tLoad;

    // ── 分类 ──
    const nowIso = new Date().toISOString();
    const rows = [];
    for (const [addr, ticks] of slimByTok) {
      const r = classifyToken(ticks, { totalSupply: meta.get(addr) || 0 }, { diagnostic: true });
      const visMs = computeFirstIdleVisibleAt(ticks);
      dist.set(r.category, (dist.get(r.category) || 0) + 1);
      rows.push(buildProfileRow(addr, r, visMs, nowIso));
    }
    // 无 tick 的 token：low_activity 占位
    for (const addr of part) {
      if (slimByTok.has(addr)) continue;
      dist.set('low_activity', (dist.get('low_activity') || 0) + 1);
      rows.push(buildNoTickRow(addr, nowIso));
    }

    // ── upsert（块内全部写成功才记续跑块号——半途失败整块重做，幂等）──
    for (let i = 0; i < rows.length; i += UPSERT_BATCH) {
      const { error } = await sb.from('token_profiles').upsert(rows.slice(i, i + UPSERT_BATCH), { onConflict: 'token_address' });
      if (error) throw new Error('token_profiles 写入失败: ' + error.message);
    }
    written += rows.length; totalTicks += chunkTicks; tokensWithTicks += slimByTok.size;
    if (resumeFile) fs.appendFileSync(resumeFile, `${c}\n`);
    const el = (Date.now() - t0) / 1000;
    const doneChunks = c + 1 - [...done].filter((x) => x <= c).length;
    console.log(`[进度] 块 ${doneChunks}/${chunkCount - done.size}（累计 token ${Math.min((c + 1) * chunkTokens, tokenList.length)}/${tokenList.length}）ticks ${totalTicks} 已写 ${written}（${el.toFixed(0)}s${doneChunks > 1 ? '，均 ' + (el / doneChunks).toFixed(1) + 's/块' : ''}）`);
  }
  console.log(`ticks ${totalTicks} / ${tokensWithTicks} token（${fetchMs}ms）`);
  console.log(`写入 token_profiles ${written} 行（source=offline, ${CLASSIFIER_VERSION}）`);
  console.log('── 分类分布 ──');
  for (const [cat, n] of [...dist.entries()].sort((x, y) => y[1] - x[1])) console.log(`  ${cat.padEnd(16)} ${String(n).padStart(4)}`);
}

if (require.main === module) main().catch(e => { console.error('FATAL', e.message, e.stack); process.exit(1); });
module.exports = { main, tokenCreateKeysetFilter, forEachTokenCreatePage, universeFingerprint, readResumeFile, CHUNK_TOKENS_DEFAULT };
