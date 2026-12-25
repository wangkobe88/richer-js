'use strict';
// T292 小集合对拍准备（一次性脚本；182 跑）：
//   ① Case 集合 t292-steady260（三窗 v88 持续上涨执行交易的 260 张票；地址清单由本地快照导出、不手敲）
//      ——经 CaseCollectionService 正规入口：create + addToken → 进程内串行链复制 → 等全 synced；
//   ② 两条回测实验行（同一份配置=克隆自 BASE_EXP 只换集合）：t292-steady260-base / t292-steady260-t292（只建行不启动）。
//   ⚠ 启动前检查别的进程有没有正在同步的 Case 集合（service 构造后首调 _ensureSweep 是全局 update）。
// 用法：RICHER_ROOT=<工作树> node tmp-t292-setup.cjs <集合名> <清单.json> <BASE_EXP> [--rows-only | --coll-only]
const path = require('path'); const fs = require('fs');
const ROOT = process.env.RICHER_ROOT || '/home/ubuntu/richer-js';
require(path.join(ROOT, 'node_modules/dotenv')).config({ path: path.join(ROOT, 'config/.env') });
const [NAME, LIST_FILE, BASE_EXP] = process.argv.slice(2);
const ROWS_ONLY = process.argv.includes('--rows-only'); const COLL_ONLY = process.argv.includes('--coll-only');
const OUT_DIR = '/home/ubuntu/scratch-t292';
if (!NAME || !LIST_FILE || !BASE_EXP) { console.error('用法：<集合名> <清单.json> <BASE_EXP>'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOKENS = JSON.parse(fs.readFileSync(LIST_FILE, 'utf8'));
if (!Array.isArray(TOKENS) || TOKENS.length !== 260 || TOKENS.some((t) => !/^0x[0-9a-f]{40}$/.test(t.addr))) { console.error('⛔ 清单形状不对：' + (TOKENS && TOKENS.length)); process.exit(3); }

(async () => {
  const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
  const db = dbManager.getClient();
  const { data: syncing, error: se } = await db.from('case_collection_tokens').select('collection_id, token_address, sync_started_at').eq('sync_state', 'syncing').limit(20);
  if (se) throw new Error('查 syncing 失败: ' + se.message);
  const fresh = (syncing || []).filter((r) => r.sync_started_at && Date.now() - new Date(r.sync_started_at).getTime() < 10 * 60000);
  if (fresh.length) { console.error('⛔ 中止：有别的进程正在同步 Case 集合（' + fresh.length + ' 行 syncing，租约内）——等它收尾再跑'); process.exit(5); }
  console.log('无其它同步在进行（syncing 行 ' + (syncing || []).length + '）');

  // ── ① 集合 ──
  let colId = null;
  if (!ROWS_ONLY) {
    const { CaseCollectionService } = require(path.join(ROOT, 'src/web/services/CaseCollectionService.js'));
    const svc = new CaseCollectionService();
    const list = await svc.list();
    const exist = list.find((c) => c.name === NAME);
    let col = exist;
    if (!col) {
      col = await svc.create({ name: NAME, description: 'T292 小集合（2026-12-02）：三窗基线 v88（43227afc / ced31084 / a47a80a9）里持续上涨类型执行交易的全部 260 张票——持续上涨「高而短的上涨腿」两条显式激活臂（rise_leg_too_short / rise_leg_start_high）引擎对拍用' });
      console.log('CREATED', NAME, col.id);
    } else console.log('EXISTS', NAME, col.id, 'tokenCount', exist.tokenCount);
    fs.writeFileSync(path.join(OUT_DIR, 'coll-id.txt'), col.id);
    colId = col.id;
    const already = new Set(((await svc.syncStatus(col.id)).tokens || []).map((t) => String(t.tokenAddress || '').toLowerCase()));
    let ok = 0; const fails = [];
    for (const t of TOKENS) {
      if (already.has(t.addr)) { ok++; continue; }
      try { await svc.addToken(col.id, { tokenAddress: t.addr, note: `${t.w} ${t.sym}｜v88 fire 帧 腿龄 ${t.legSec}s 起点 ${t.svf == null ? '-' : t.svf + '%'}｜盈亏 ${t.pnl} B` }); ok++; }
      catch (e) { fails.push(`${t.addr.slice(0, 10)} ${t.sym}: ${e.message}`); }
    }
    console.log(`addToken 成功 ${ok}/${TOKENS.length}${fails.length ? '，失败：\n  ' + fails.join('\n  ') : ''}`);
    const t0 = Date.now(); let last = 0;
    for (;;) {
      const st = await svc.syncStatus(col.id); const s = st.summary; const running = st.tokens.filter((t) => t.running).length;
      if (Date.now() - last > 15000) { console.log(`  [${Math.round((Date.now() - t0) / 1000)}s] total=${s.total} synced=${s.synced} pending=${s.pending} syncing=${s.syncing} failed=${s.failed} 运行中=${running}`); last = Date.now(); }
      if (Number.isFinite(s.total) && s.synced + s.failed >= s.total && running === 0 && Date.now() - t0 > 5000) break;
      if (Date.now() - t0 > 40 * 60000) { console.error('⛔ 等待同步超时'); break; }
      await sleep(2000);
    }
    const st = await svc.syncStatus(col.id);
    console.log(`集合 ${NAME} ${col.id}：` + JSON.stringify(st.summary));
    const bad = st.tokens.filter((t) => t.syncState !== 'synced' || t.syncError);
    for (const t of bad) console.log(`  ✗ ${String(t.tokenAddress).slice(0, 10)} ${String(t.syncState).padEnd(8)} ticks=${String(t.tickCount).padStart(6)}${t.syncError ? ' ERR=' + t.syncError : ''}`);
    const zero = st.tokens.filter((t) => t.syncState === 'synced' && !(t.tickCount > 0));
    console.log(`逐票复核：synced ${st.tokens.filter((t) => t.syncState === 'synced').length} / 清单 ${TOKENS.length}；零 tick 的 ${zero.length} 张${zero.length ? '：' + zero.map((t) => String(t.tokenAddress).slice(0, 10)).join(',') : ''}`);
    if (bad.length || zero.length) { console.error('⛔ 集合成员不完整——不建实验行'); process.exit(4); }
  } else {
    colId = fs.readFileSync(path.join(OUT_DIR, 'coll-id.txt'), 'utf8').trim();
    console.log('ROWS_ONLY：集合 ' + colId);
  }

  // ── ② 实验行（同一份配置只换集合）──
  const { data: base, error: be } = await db.from('experiments').select('*').eq('id', BASE_EXP).single();
  if (be || !base) throw new Error('基底实验不存在: ' + BASE_EXP + ' ' + (be && be.message));
  const baseCfg = typeof base.config === 'string' ? JSON.parse(base.config) : base.config;
  console.log(`基底 ${base.experiment_name}（${base.id}）｜模式 ${base.trading_mode}｜strategyId ${baseCfg.strategyId}｜backtest ${JSON.stringify(baseCfg.backtest)}｜pointTypes ${JSON.stringify(baseCfg.pointTypes)}｜perCard ${JSON.stringify(baseCfg.positionManagement)}`);
  const rows = [];
  for (const arm of ['base', 't292']) {
    const name = `t292-steady260-${arm}`;
    const { data: dup } = await db.from('experiments').select('id, status').eq('experiment_name', name).limit(1);
    if (dup && dup.length) { console.log(`EXISTS ${name} = ${dup[0].id}（${dup[0].status}）——不重复建`); rows.push(dup[0].id); continue; }
    const cfg = JSON.parse(JSON.stringify(baseCfg));
    delete cfg.strategyResolved;
    cfg.backtest = { caseCollectionId: colId, maxTickRows: baseCfg.backtest && baseCfg.backtest.maxTickRows, signalGateReal: baseCfg.backtest ? baseCfg.backtest.signalGateReal : true };
    const row = {
      experiment_name: name,
      experiment_description: `T292 小集合对拍·${arm === 'base' ? '对照臂（改动前代码）' : '两条臂（rise_leg_too_short / rise_leg_start_high 仅持续上涨激活）'}：集合 ${NAME}（三窗 v88 持续上涨执行交易 260 票）；配置克隆自 ${base.experiment_name}（${base.id.slice(0, 8)}）只换集合`,
      status: 'stopped', trading_mode: 'backtest', strategy_type: base.strategy_type, blockchain: base.blockchain || 'bsc', kline_type: base.kline_type || '1m', config: cfg,
    };
    const { data: ins, error: ie } = await db.from('experiments').insert(row).select('id, experiment_name, status, trading_mode').single();
    if (ie) throw new Error('建实验行失败 ' + name + ': ' + ie.message);
    console.log(`CREATED-ROW ${arm} ${ins.id} ${ins.experiment_name} ${ins.status} ${ins.trading_mode}`);
    rows.push(ins.id);
  }
  fs.writeFileSync(path.join(OUT_DIR, 'plan.txt'), `base|${rows[0]}|base\nt292|${rows[1]}|t292\n`);
  console.log('PLAN\n' + fs.readFileSync(path.join(OUT_DIR, 'plan.txt'), 'utf8'));
  console.log('SETUP-DONE');
  dbManager.destroy && dbManager.destroy();
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
