#!/usr/bin/env node
/**
 * 零信号金狗「触发层放宽」扫描·取数（2026-12-11；只读、零写库；182 跑）
 *
 * 把扫描计算需要的库内输入一次取齐成一个小 JSON，之后的重放 / 门层评估 / 事后走势全部在本地纯计算
 * （零 DB）：
 *   实验配置 + 策略包定义 + 集合成员（token_meta 原始快照）+ BUY 信号行（紧凑字段）+ 成交行 + 毕业事件
 *   + 引擎启动时注入 FA 的三份库内名单（新钱包画像 / smart_bot / sniper）
 *
 * 闸门：树内版本须等于期望（缺省 PT149 / FP79），不过即中止（红线 15）。
 * 用法：RJ_ROOT=<工作树> node scripts/tmp-gd-scan-fetch.cjs <实验id> <集合id> <输出 json>
 */
'use strict';
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(process.env.RJ_ROOT || process.cwd());
require(require.resolve('dotenv', { paths: [ROOT] })).config({ path: path.join(ROOT, 'config/.env') });

const [EXP, COLL, OUT] = process.argv.slice(2);
if (!EXP || !COLL || !OUT) {
  console.error('用法：RJ_ROOT=<工作树> node scripts/tmp-gd-scan-fetch.cjs <实验id> <集合id> <输出 json>');
  process.exit(2);
}
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const FPC = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const EXPECT_PT = process.env.EXPECT_PT || 'PT149';
const EXPECT_FP = process.env.EXPECT_FP || 'FP79';
console.log(`VERSION_CHECK PT=${PTR.POINT_TYPE_VERSION} FP=${FPC.FACTOR_PREBUY_VERSION} 期望 ${EXPECT_PT}/${EXPECT_FP}`);
if (PTR.POINT_TYPE_VERSION !== EXPECT_PT || FPC.FACTOR_PREBUY_VERSION !== EXPECT_FP) {
  console.error('✗ 树内版本与期望不符，中止');
  process.exit(3);
}
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager.js'));
const { loadFreshWalletWinrates } = require(path.join(ROOT, 'src/core/fresh-wallet-profiles.js'));
const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const lower = (s) => String(s || '').toLowerCase();

async function allById(mk) {
  const out = [];
  let cur = null;
  for (;;) {
    let q = mk();
    if (cur !== null) q = q.gt('id', cur);
    const { data, error } = await q.order('id', { ascending: true }).limit(1000);
    if (error) throw new Error(error.message);
    if (!data || !data.length) break;
    out.push(...data);
    if (data.length < 1000) break;
    cur = data[data.length - 1].id;
  }
  return out;
}

(async () => {
  const db = dbManager.getClient();
  const { data: expRows, error: e1 } = await db.from('experiments').select('config,trading_mode').eq('id', EXP).limit(1);
  if (e1) throw new Error(e1.message);
  if (!expRows || !expRows.length) throw new Error('实验不存在: ' + EXP);
  if (expRows[0].trading_mode !== 'backtest') throw new Error('不是回测实验: ' + expRows[0].trading_mode);
  const cfg = expRows[0].config || {};
  if (lower((cfg.backtest || {}).caseCollectionId) !== lower(COLL)) throw new Error(`实验通道不是该集合：${(cfg.backtest || {}).caseCollectionId}`);
  const { data: packRows, error: e2 } = await db.from('strategy_library').select('id,name,version,definition').eq('id', cfg.strategyId).limit(1);
  if (e2) throw new Error(e2.message);
  if (!packRows || !packRows.length) throw new Error('策略包不存在: ' + cfg.strategyId);
  const { data: members, error: e3, count } = await db.from('case_collection_tokens')
    .select('token_address,platform,token_meta,note,sync_state,tick_count').eq('collection_id', COLL);
  if (e3) throw new Error(e3.message);
  if (count != null && count !== members.length) throw new Error(`集合成员对账失配 count=${count} 取回=${members.length}`);
  for (const m of members) if (!m.token_meta || !m.token_meta.payload || !('blockTimeIso' in m.token_meta)) throw new Error('成员 token_meta 非正式快照形状: ' + m.token_address);
  const sigs = await allById(() => db.from('strategy_signals').select('id,token_address,token_symbol,created_at,executed,metadata')
    .eq('experiment_id', EXP).eq('signal_type', 'BUY'));
  const signals = sigs.map((s) => ({
    id: String(s.id), a: lower(s.token_address), sym: s.token_symbol, at: s.created_at, exec: s.executed === true,
    leg: (s.metadata && s.metadata.signalGate && s.metadata.signalGate.legId) || null,
    type: (s.metadata && s.metadata.pointType && s.metadata.pointType.type) || null,
    xr: (s.metadata && s.metadata.execution_reason) || null,
    prim: (s.metadata && s.metadata.gateLayer && s.metadata.gateLayer.primary) || null,
    fpRetry: (s.metadata && s.metadata.fpRetry) || null,
  }));
  const trades = await allById(() => db.from('trades').select('token_address,created_at,trade_direction,trade_status').eq('experiment_id', EXP));
  const tradeRows = trades.filter((t) => t.trade_status === 'success')
    .map((t) => ({ a: lower(t.token_address), at: t.created_at, dir: t.trade_direction }));
  const { data: grad, error: e4 } = await db.from('case_events').select('token_address,block_time').eq('collection_id', COLL).eq('kind', 'graduation');
  if (e4) throw new Error(e4.message);
  const fresh = await loadFreshWalletWinrates(db);
  let smartBot = null;
  let sniper = null;
  const listErr = [];
  try { smartBot = await FourMemeFactorAggregator.loadSmartBotWallets(db, ((cfg.fourmemeWs || {}).factorParams || {}).smartBotCategory); } catch (e) { listErr.push('smartBot: ' + e.message); }
  try { sniper = await FourMemeFactorAggregator.loadSniperWallets(db); } catch (e) { listErr.push('sniper: ' + e.message); }
  const out = {
    at: new Date().toISOString(),
    versions: { pt: PTR.POINT_TYPE_VERSION, fp: FPC.FACTOR_PREBUY_VERSION },
    exp: EXP, cfg, pack: packRows[0], members, signals, trades: tradeRows,
    graduation: (grad || []).map((g) => ({ a: lower(g.token_address), at: g.block_time })),
    freshWalletWinrates: [...fresh.entries()],
    smartBotWallets: smartBot ? [...smartBot] : null,
    sniperWallets: sniper ? [...sniper] : null,
    listErr,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log(`GD_SCAN_FETCH_OK ${OUT}｜成员 ${members.length}｜BUY 信号 ${signals.length}｜成交行 ${tradeRows.length}｜毕业 ${(grad || []).length}｜新钱包画像 ${fresh.size}｜smartBot ${smartBot ? smartBot.size : '加载失败'}｜sniper ${sniper ? sniper.size : '加载失败'}${listErr.length ? '｜⚠ ' + listErr.join('；') : ''}`);
})().then(() => process.exit(0)).catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); });
