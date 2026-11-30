#!/usr/bin/env node
/**
 * T265 卖出体系重整对拍报告（一次性 tmp 脚本，2026-11-30；182 跑——读全量 strategy_signals + trades，
 * PostgREST 单次 1000 行静默截断 → 一律 keyset 分页）。
 *
 * 用户：「请完成本策略修改，然后进行回测验证，我预计这个策略在早期还是会有很多问题，我们随后一一修正」
 * ——本报告除总览/逐腿外，重点是**问题清单**（慢性失血 / 尖刺腿入场即卖 / 止损腿卖后走势 / 被门拦截分布）。
 *
 * 臂（2026-11-30 同一批串行跑，182 driver scripts/tmp-t265-ab-run.sh v2——逐臂克隆后立即启动；实验 id 从
 * driver 日志的 NEW 行读，不写死）：
 *   集合窗 pt三窗-steady_trend_climb（基底 9c4cf824，T264 保留基线）≈3.5 min/臂：
 *     v77o v77 腿 @旧代码 af5e0054（改前真身）/ v78 主包 v78 9 腿 @新代码 / v77n v77 腿 @新代码（隔离引擎改动）
 *   全局 48h 窗 w1003（10-03~10-05，全部点位类型；基底 592b9f42，T264 保留基线）≈9 min/臂：
 *     同上三条 + nspk v78 去尖刺上涨腿 / nstb v78 去下跌止损B（归因）
 * 引擎语义：T265 起「卖腿被卖出过滤门拦截 = 一次已发出 → 按 cooldownSec 起冷却」是全局的——v77 腿在新代码上
 * 也吃这条（其 4 条带 cooldownSec 的腿）。v77o↔v77n 量化这部分差异；两者接近 ⇒ v77n↔v78 的差可全归卖腿。
 *
 * 用法：node scripts/tmp-t265-sell-system-report.cjs [--set coll|w1003] [--arms v78,v77n] [--fwd v78,v77n] [--top 20]
 *   --fwd  指定臂追加 tick 级分析（wss_price_ticks 逐票）：精确峰值/回吐、每笔卖出后 1min/5min 走势
 */
'use strict';
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });

const SETS = {
  coll: {
    title: '集合窗 pt三窗-steady_trend_climb（steady 类型持仓；基底 9c4cf824）',
    arms: {
      v77o: { id: null, family: 'v77', label: 'v77 腿 @旧代码（改前真身）' },
      v78: { id: null, family: 'v78', label: 'v78 卖出体系 9 腿' },
      v77n: { id: null, family: 'v77', label: 'v77 腿 @新代码（隔离引擎改动）' },
      nodt: { id: null, family: 'v78', label: 'v78 去掉下跌止损 A+B' },
      dtls: { id: null, family: 'v78', label: '下跌止损只在亏损时触发（候选修正①）' },
      dtgd: { id: null, family: 'v78', label: '临近毕业（进度≥60%）豁免回撤止损（候选修正②）' },
      sg2: { id: null, family: 'v78', label: '★ 强下跌趋势门（高市值 30s·20% / 超高 30s·30%，SG2 基线）' },
      // T265 续二（2026-11-30 六条反馈修正）：driver scripts/tmp-t265b-ab-run.sh，日志 logs/t265b-ab-driver.log
      base: { id: '0e30e845-9612-4440-bed9-18c1d3552d45', family: 'v78', label: '★ 续 基线（主包 v78 九腿 + 强下跌门 SG2 @8cda6b67；实验 0e30e845）' },
      same78: { id: null, family: 'v78', label: '同代码基线（v78 冻结包 + 基线当时门层状态〔第七门关、中等市值强下跌线关〕）——应与 base 逐笔相同' },
      fixoff: { id: null, family: 'v79', label: '★ 反馈修正（F 腿 + A/B 按类型确认窗 + 中等市值线·短线在涨不卖），第七门关' },
      fixflt: { id: null, family: 'v79', label: '反馈修正 + 第七门 filter（买入前低活跃 ∧ 价格未跌 → 过滤断流信号）' },
      fixext: { id: null, family: 'v79', label: '反馈修正 + 第七门 extend（低活跃未跌的断流 ≥120s 才放行）' },
      fixnof: { id: null, family: 'v79', label: '拆解：修正臂去掉下跌止损F（按类型确认窗 + 中等市值线）' },
      fixf15: { id: null, family: 'v79', label: '拆解：F 只缩腿龄不降深度（fallLegSec>=5 AND fallLegDepthPct>=15）' },
      btonly: { id: null, family: 'v79', label: '拆解：只留按类型确认窗（无 F；中等市值线关；第七门关）' },
      midonly: { id: null, family: 'v78', label: '拆解：只留中等市值强下跌线（v78 九腿原样；第七门关）' },
      v79: { id: null, family: 'v79', label: '★★ 定稿基线：主包 v79（F 5s·15% + A/B byType + 中等市值线；第七门缺省关）——应与 fixf15 逐笔相同' },
      // T265 续三（2026-11-30 第八门「活跃度尚在不小亏离场」）：driver scripts/tmp-t265c-ab-run.sh，日志 logs/t265c-ab-driver.log
      //   首拍 @915a8b75（注册表缺省=只开中等市值）；复拍=缺省改关后的代码（actdflt / actmid2 / actall2）
      actoff: { id: null, family: 'v79', label: '续三 同代码基线（第八门显式关；主包 v80）——与 v79 的差只应来自其间的代码改动' },
      actmid: { id: null, family: 'v79', label: '★ 第八门只开中等市值（首拍=注册表缺省 @915a8b75）' },
      actall: { id: null, family: 'v79', label: '第八门全类型启用（实验级 {"*":{"activityHold":{}}}）' },
      actdflt: { id: null, family: 'v79', label: '复拍：注册表缺省（缺省改关后、无覆盖）——应与 actoff 逐笔相同' },
      actmid2: { id: null, family: 'v79', label: '复拍：显式只开中等市值——应与 actmid 逐笔相同' },
      actall2: { id: null, family: 'v79', label: '复拍：全类型启用——应与 actall 逐笔相同' },
      actall3: { id: null, family: 'v79', label: '复拍：全类型启用第三次跑（跑间抖动定性）' },
      // T269（2026-11-30 用户逐票复盘两条裁定）：driver scripts/tmp-t269-ab-run.sh，日志 logs/t269-ab-driver.log；基底=主包当前版
      't269-base': { id: null, family: 'v79', label: 'T269 同代码基线（主包当前版；两条豁免缺省关闭）' },
      't269-dump25': { id: null, family: 'v79', label: '★ 直线砸盘腿不过强下跌趋势门（dumpDropPct 25）' },
      't269-spkex': { id: null, family: 'v79', label: '★ 尖刺上涨腿不受在场门拦（spikeExempt active；腿条件不变）' },
      't269-spkex2': { id: null, family: 'v79', label: '尖刺腿加 10 秒快速高拉 OR 臂 + 不受在场门拦' },
      't269-dflt': { id: null, family: 'v79', label: '复拍：注册表缺省（冲高落袋腿豁免启用后）——应与 t269-spkex 逐笔相同' },
      't269-spoff': { id: null, family: 'v79', label: '复拍：冲高落袋腿豁免显式 skip——应与 t269-base 逐笔相同' },
      // T270（2026-11-30 用户「下跌止损……至少不要卖在『买入』点位/价格超短期上涨上」）：driver scripts/tmp-t270-ab-run.sh，日志 logs/t270-ab-driver.log；基底=主包当前版
      't270-base': { id: null, family: 'v79', label: 'T270 同代码基线（主包当前版；过滤臂缺省关闭、确认窗上限原样）——应与 e58a758c 逐笔相同' },
      't270-nb': { id: null, family: 'v79', label: '★ 零证据不盲卖（对拍包 t270-ab-main-noblind：下跌止损 A/B/F 确认窗上限 3s → 60s）' },
      't270-gate': { id: null, family: 'v79', label: '★ 下跌止损过滤臂（五档：短线在涨/主动买占优 + 最近一笔是买入 → 过滤）' },
      't270-both': { id: null, family: 'v79', label: '★★ 零证据不盲卖 + 下跌止损过滤臂（两者都开）' },
      // 追加一（误配）：policy 写成 {"*":{两臂}}——'*' 是维度级整体覆盖，三档强度线被一并替换 = 五档两臂、不设强度线（不是只开低 / 地板）
      't270-glow': { id: null, family: 'v79', label: '（误配臂）下跌止损两臂开到五档且不设强度线' },
      't270-nbglow': { id: null, family: 'v79', label: '（误配臂）零证据不盲卖 + 两臂开到五档且不设强度线' },
      // 追加二：只开低 / 地板市值（逐类型写；三档强度线保持注册表）
      't270-glow2': { id: null, family: 'v79', label: '★ 下跌止损过滤臂只开低 / 地板市值（最小范围）' },
      't270-nbglow2': { id: null, family: 'v79', label: '★ 零证据不盲卖 + 过滤臂只开低 / 地板市值' },
      // 主包 v82 部署后的复拍（2026-11-30 用户裁定采用「零证据不盲卖」）
      't270-v82': { id: null, family: 'v79', label: '★★ 主包 v82 复拍（零证据不盲卖已进包；过滤臂缺省关闭）= 现行基线——应与 t270-nb 逐笔相同' },
    },
    pairs: [['v77n', 'v77o', '引擎/代码改动的影响（v77 腿不变）'], ['v78', 'v77n', '卖出体系重整（同代码，只差卖腿）★'], ['v78', 'v77o', '改前 → 改后（用户实际经历的总体差）'],
      ['nodt', 'v78', '去掉两条下跌止损 A+B（负值=下跌止损合计净正贡献）'], ['dtls', 'v78', '下跌止损只在亏损时触发（候选修正①）'], ['dtgd', 'v78', '临近毕业（进度≥60%）豁免回撤止损（候选修正②）'],
      ['sg2', 'v78', '★ 强下跌趋势门（SG2）相对九腿首版'], ['sg2', 'v77n', '★ 强下跌趋势门（SG2）相对 v77（同代码）'], ['sg2', 'v77o', '★ 强下跌趋势门（SG2）相对改前'],
      ['same78', 'base', 'T265 续二 同代码复跑基线（新代码 dd7b71ba + v78 冻结包 + 基线当时门层状态）vs 基线 0e30e845——应逐笔相同'],
      ['fixoff', 'base', '★ T265 续二 六条反馈修正（不含第七门）vs 基线'],
      ['fixoff', 'same78', '★ 反馈修正（同代码、只差包 v78 → v79）'],
      ['fixflt', 'fixoff', '第七门 filter 的增量（相对修正臂）'],
      ['fixext', 'fixoff', '第七门 extend 的增量（相对修正臂）'],
      ['fixext', 'fixflt', 'extend vs filter'],
      ['fixnof', 'base', '拆解：按类型确认窗 + 中等市值线（不含 F）vs 基线'],
      ['fixoff', 'fixnof', '拆解：下跌止损F（5s·10%）的净贡献'],
      ['fixf15', 'fixnof', '拆解：F′（5s·15%，只缩腿龄）的净贡献'],
      ['fixf15', 'fixoff', '拆解：F′（5s·15%）vs F（5s·10%）'],
      ['fixf15', 'base', '拆解：F′ 修正臂 vs 基线'],
      ['btonly', 'base', '拆解：只留按类型确认窗 vs 基线'],
      ['midonly', 'base', '拆解：只留中等市值强下跌线 vs 基线'],
      ['fixnof', 'btonly', '拆解：在按类型确认窗之上加中等市值线'],
      ['fixnof', 'midonly', '拆解：在中等市值线之上加按类型确认窗'],
      ['v79', 'fixf15', '★★ 定稿基线（主包 v79 本体、无覆盖）≡ 定稿对拍臂 fixf15——应逐笔相同'],
      ['v79', 'base', '★★★ 定稿 v79 vs 续基线（本轮修正的总体效果）'],
      ['actoff', 'v79', '续三 同代码基线 vs 定稿基线 26700249（应逐笔相同；不同=其间代码改动〔如 T267 买侧臂〕的影响）'],
      ['actmid', 'actoff', '★★ 第八门只开中等市值的增量（同代码、同包，只差第八门开关）——续三 A/B：−0.14pt，变好 0 / 变差 4'],
      ['actall', 'actoff', '★★ 第八门全类型启用的增量（同代码、同包，只差实验级 policy）——续三 A/B：−0.43pt，变好 9 / 变差 35'],
      ['actall', 'actmid', '第八门：推广到其余市值档的增量'],
      ['actdflt', 'actoff', '缺省改关后复拍：注册表缺省（无覆盖）vs 首拍同代码基线（显式关）——应逐笔相同'],
      ['actmid2', 'actmid', '缺省改关后复拍：显式只开中等市值 vs 首拍（注册表缺省开启）——应逐笔相同'],
      ['actall2', 'actall', '缺省改关后复拍：全类型启用 vs 首拍——应逐笔相同'],
      ['actall3', 'actall', '全类型启用第三次跑 vs 首拍（同配置多跑的回测抖动定性）'],
      ['actall3', 'actall2', '全类型启用第三次跑 vs 第二次跑'],
      ['t269-dump25', 't269-base', '★ T269 直线砸盘腿豁免的增量（同代码同包，只差三档强度线的 dumpDropPct）'],
      ['t269-spkex', 't269-base', '★ T269 冲高落袋腿不受在场门拦的增量（同代码同包，只差 spikeExempt）'],
      ['t269-spkex2', 't269-spkex', 'T269 再加 10 秒快速高拉 OR 臂的增量（只差对拍包）'],
      ['t269-spkex2', 't269-base', 'T269 冲高落袋（豁免 + 快速高拉臂）合计 vs 同代码基线'],
      ['t269-dflt', 't269-spkex', '缺省改启用后复拍：注册表缺省 vs 首拍豁免臂（实验级 active）——应逐笔相同'],
      ['t269-spoff', 't269-base', '缺省改启用后复拍：显式 skip vs 首拍同代码基线——应逐笔相同'],
      ['t269-dflt', 't269-spoff', '★★ T269 冲高落袋腿豁免缺省启用的净效果（同代码同包，只差 spikeExempt）'],
      ['t270-nb', 't270-base', '★ T270 零证据不盲卖的增量（同代码，只差对拍包的确认窗上限）'],
      ['t270-gate', 't270-base', '★ T270 下跌止损过滤臂的增量（同代码同包，只差实验级 policy）'],
      ['t270-both', 't270-base', '★★ T270 两者都开的增量'],
      ['t270-both', 't270-nb', '过滤臂在「零证据不盲卖」之上的增量'],
      ['t270-both', 't270-gate', '「零证据不盲卖」在过滤臂之上的增量'],
      ['t270-glow', 't270-base', '（误配臂）两臂开到五档且不设强度线的增量——强度线 + 两臂 vs 只有两臂'],
      ['t270-glow', 't270-gate', '（误配臂）去掉三档强度线、只留两臂的增量（相对过滤臂）'],
      ['t270-nbglow', 't270-nb', '（误配臂）两臂开到五档且不设强度线，在「零证据不盲卖」之上的增量'],
      ['t270-glow2', 't270-base', '★ T270 过滤臂只开低 / 地板市值的增量（最小范围）'],
      ['t270-nbglow2', 't270-nb', '★ 过滤臂（只开低 / 地板市值）在「零证据不盲卖」之上的增量'],
      ['t270-glow2', 't270-gate', '过滤臂范围：只开低 / 地板市值 vs 五档（带强度线）'],
      ['t270-v82', 't270-nb', '★★ 主包 v82 复拍 vs 对拍臂——应逐笔相同'],
      ['t270-v82', 't270-base', '★★★ 现行基线（主包 v82）vs T270 前基线（主包 v81）'],
    ],
  },
  w1003: {
    title: '全局 48h 窗 w1003（10-03 00:00 ~ 10-05 00:00，全部点位类型；基底 592b9f42）',
    arms: {
      v77o: { id: null, family: 'v77', label: 'v77 腿 @旧代码（改前真身）' },
      v78: { id: null, family: 'v78', label: 'v78 卖出体系 9 腿' },
      v77n: { id: null, family: 'v77', label: 'v77 腿 @新代码（隔离引擎改动）' },
      nspk: { id: null, family: 'v78', label: 'v78 去尖刺上涨腿' },
      nstb: { id: null, family: 'v78', label: 'v78 去下跌止损B' },
      nodt: { id: null, family: 'v78', label: 'v78 去掉下跌止损 A+B' },
      dtls: { id: null, family: 'v78', label: '下跌止损只在亏损时触发（候选修正①）' },
      dtgd: { id: null, family: 'v78', label: '临近毕业（进度≥60%）豁免回撤止损（候选修正②）' },
    },
    pairs: [['v77n', 'v77o', '引擎/代码改动的影响（v77 腿不变）'], ['v78', 'v77n', '卖出体系重整（同代码，只差卖腿）★'], ['v78', 'v77o', '改前 → 改后（用户实际经历的总体差）'],
      ['nspk', 'v78', '去掉尖刺上涨腿（负值=尖刺腿正贡献）'], ['nstb', 'v78', '去掉下跌止损B（负值=止损B 正贡献）'],
      ['nodt', 'v78', '去掉两条下跌止损 A+B（负值=下跌止损合计净正贡献）'], ['dtls', 'v78', '下跌止损只在亏损时触发（候选修正①）'], ['dtgd', 'v78', '临近毕业（进度≥60%）豁免回撤止损（候选修正②）']],
  },
};

const ID_LABEL = {
  stallCloseAlmost: '断流90s', stallCloseBase: '断流55s', stallStop: '断流止损', mmShapeBreak: '做市破位',
  trendLostSell: '下跌趋势确认', downtrendStopA: '下跌止损A', downtrendStopB: '下跌止损B', downtrendStopF: '下跌止损F',
  hardStopLoss: '硬止损', graduationTakeProfit1: '毕业①', graduationTakeProfit2: '毕业②',
  spikeUpTrim: '尖刺上涨', profitTakeProfit100: '收益100%止盈',
  force_sell: '收尾强平', graduationSell: '毕业全清', stopLossPrice: '引擎级止损', stopLossTime: '引擎级时间止损',
};
/** v77 包无 id 腿（位置命名） */
const IDX_LABEL_V77 = { 4: '硬止损', 5: '毕业①', 6: 'pump失衡', 7: '收益100%止盈', 8: '毕业②', 9: '-25全清', 10: '-25减1卡', 11: '-35全清', 12: '市值拱形', 13: '高点停滞', 14: '-15锁盈', 15: '时间止损', 16: 'famous进场撤离', 17: '高浮盈保护', 18: 'trimA', 19: 'trimB' };
const STOP_LEGS = {
  v79: ['下跌止损A', '下跌止损B', '下跌止损F', '硬止损'],
  v78: ['下跌止损A', '下跌止损B', '硬止损'],
  v77: ['下跌趋势确认', '硬止损', '-25全清', '-35全清', '高浮盈保护'],
};
const GATE_LABEL = { pump_arm_hold: '泵失衡臂', famous_hold: 'famous在场', smart_hold: '聪明钱在场', machine_hold: '机器吸筹', recovery_hold: '低位回涨',
  strong_downtrend_hold: '强下跌趋势', stall_quiet_hold: '低活跃度断流过滤', activity_hold: '活跃度尚在不小亏离场',
  weak_zhuang_heat_hold: '弱庄形态变热保持' };
const SPT_LABEL = { ultra_cap: '超高市值', high_cap: '高市值', mid_cap: '中等市值', low_cap: '低市值', normal: '地板市值' };

const argv = process.argv.slice(2);
const argOf = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const SET = SETS[argOf('--set') || 'coll'];
// --exp key=id:family:label,…  临时指定臂（调试/复用：跑别的实验 id；不做出场对比）
if (argOf('--exp')) {
  SET.arms = Object.fromEntries(argOf('--exp').split(',').map((s) => { const [k, rest] = s.split('='); const [id, family, ...label] = rest.split(':'); return [k, { id, family: family || 'v78', label: label.join(':') || k }]; }));
  SET.pairs = [];
}
const only = argOf('--arms');
const use = Object.entries(SET.arms).filter(([k]) => !only || only.split(',').includes(k));
const PAIRS = SET.pairs.filter(([a, b]) => !only || (only.split(',').includes(a) && only.split(',').includes(b)));
const FWD = (argOf('--fwd') || '').split(',').map((s) => s.trim()).filter(Boolean);
const TOP = Number(argOf('--top') || 20);
// 实验 id：从 182 driver 日志读（NEW <tag> <id>；tag = coll-<臂> / w-<臂>）——--driver-log 可给多个（逗号分隔，按序读、后者覆盖；
// T265 续三起各轮 driver 日志分文件：t265-ab / t265b-ab / t265c-ab-driver.log）
const DRIVER_LOGS = (argOf('--driver-log') || '/home/ubuntu/richer-js-t265/logs/t265-ab-driver.log').split(',').map((x) => x.trim()).filter(Boolean);
for (const DRIVER_LOG of DRIVER_LOGS) {
  if (argOf('--exp') || !fs.existsSync(DRIVER_LOG)) continue;
  const pre = (argOf('--set') || 'coll') === 'w1003' ? 'w' : 'coll';
  for (const line of fs.readFileSync(DRIVER_LOG, 'utf8').split('\n')) {
    const m = /NEW (\S+) (\S+)/.exec(line);
    if (!m || !m[1].startsWith(pre + '-')) continue;
    const key = m[1].slice(pre.length + 1);
    if (SET.arms[key]) SET.arms[key].id = m[2];
  }
}

const f = (x, n = 4) => (Number.isFinite(x) ? x.toFixed(n) : '-');
const sgn = (x, n = 4) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(n) : '-');
const pct = (x) => (Number.isFinite(x) ? x.toFixed(2) + '%' : '-');
const pt = (x, n = 1) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(n) : '-');
const med = (arr) => { if (!arr.length) return NaN; const a = [...arr].sort((x, y) => x - y); return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2; };
const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : NaN);
const ts = (s) => new Date(s).getTime();
const short = (t) => String(t || '').slice(0, 10) + '…';

async function fetchAll(makeQuery, key = 'id') {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 400; page++) {
    let q = makeQuery().order(key, { ascending: true }).limit(1000);
    if (cursor) q = q.gt(key, cursor);
    const r = await q;
    if (r.error) throw new Error(r.error.message);
    const rows = r.data || [];
    out.push(...rows);
    if (rows.length < 1000) break;
    cursor = rows[rows.length - 1][key];
  }
  return out;
}

/** 腿位置 id → 短名（按臂引用的包定义逐腿推导；无 id 腿按 v77 位置表） */
async function loadLegMap(db, expId) {
  const e = await db.from('experiments').select('config').eq('id', expId).limit(1);
  if (e.error) throw new Error(e.error.message);
  const cfg = (e.data && e.data[0] && e.data[0].config) || {};
  const map = {};
  if (cfg.strategyId) {
    const p = await db.from('strategy_library').select('name, version, definition').eq('id', cfg.strategyId).limit(1);
    if (p.error) throw new Error(p.error.message);
    const row = p.data && p.data[0];
    if (row) {
      for (const [i, l] of (row.definition.sellLegs || []).entries()) {
        const posId = `sell_${i}_${l.priority || 0}`;
        map[posId] = ID_LABEL[l.id] || IDX_LABEL_V77[i] || `P${l.priority}#${i}`;
      }
      // 库不存历史版：腿名按**当前库版**位置 id 推导——实验启动后包改过版则位置 id 可能已换腿（T262b 同款漂移）
      const ran = cfg.strategyResolved && cfg.strategyResolved.version;
      const drift = ran != null && Number(ran) !== Number(row.version);
      return { map, n: (row.definition.sellLegs || []).length, drift,
        pack: drift ? `${row.name} v${row.version}（⚠ 实验跑的是 v${ran}，腿名按当前库版——可能对不上）` : `${row.name} v${row.version}` };
    }
  }
  return { map, pack: '?', n: 0 };
}

async function loadArm(db, key, a) {
  const { map: LEG, pack, n: nLegs } = await loadLegMap(db, a.id);
  const legName = (id) => LEG[id] || ID_LABEL[id] || id || '(无腿id)';
  const tradeRows = await fetchAll(() => db.from('trades').select('id, token_address, token_symbol, trade_direction, input_amount, output_amount, unit_price, created_at, success, signal_id, metadata').eq('experiment_id', a.id));
  const sigRows = await fetchAll(() => db.from('strategy_signals').select('id, token_address, token_symbol, reason, created_at, executed, metadata').eq('experiment_id', a.id).eq('action', 'sell'));
  const legs = {}; const gate = {}; const sigLeg = new Map();
  const sqToks = new Map(); // T265 续二：被第七门（低活跃度断流过滤）拦过的票 → 拦截次数
  const winByType = {}; // T265 续二：确认窗按类型覆盖（metadata.sellDebounce.type）→ 笔数/强制/等待
  const legBySpt = {}; // 下跌止损腿成交按卖出点位类型分布
  const legOf = (id) => legs[id] = legs[id] || { rows: 0, exec: 0, blocked: 0, pp: [], wait: [], over: 0, forced: 0, bnb: 0, hold: [], fsec: [], fdep: [], tok: new Set(), btok: new Set(), peak: [] };
  for (const s of sigRows) {
    const m = s.metadata || {};
    const id = m.strategyId || '(无)';
    if (s.id) sigLeg.set(s.id, { id, pp: Number(m.profitPercent), hold: Number(m.holdDuration) });
    const L = legOf(id);
    L.rows++;
    const tok = String(s.token_address || '').toLowerCase();
    if (m.execution_status === 'blocked') {
      L.blocked++; L.btok.add(tok);
      const g = (m.sellGateLayer && m.sellGateLayer.primary && m.sellGateLayer.primary.code) || '?';
      const G = gate[id] = gate[id] || {};
      const E = G[g] = G[g] || { n: 0, tok: new Set() };
      E.n++; E.tok.add(tok);
      if (g === 'stall_quiet_hold') sqToks.set(tok, (sqToks.get(tok) || 0) + 1);
      continue;
    }
    const ex = s.executed === true || s.executed === 'true' || m.execution_status === 'executed';
    if (!ex) continue;
    L.exec++; L.tok.add(tok);
    const pp = Number(m.profitPercent); if (Number.isFinite(pp)) L.pp.push(pp);
    const pk = Number(m.trendFactors && m.trendFactors.peakProfitPct); if (Number.isFinite(pk)) L.peak.push(pk);
    const hd = Number(m.holdDuration); if (Number.isFinite(hd)) L.hold.push(hd);
    const d = m.sellDebounce;
    if (d && d.mode === 'window') {
      const w = Number(d.waitMs); L.wait.push(w); if (w > Number(d.debounceMs)) L.over++; if (d.forced === true) L.forced++;
      // T265 续二：按类型覆盖窗（留痕带 type）与全部确认窗按卖出点位类型分布
      const spt = (m.sellPointType && m.sellPointType.type) || '—';
      const W = winByType[spt] = winByType[spt] || { n: 0, forced: 0, wait: [], byLeg: {} };
      W.n++; if (d.forced === true) W.forced++; if (Number.isFinite(w)) W.wait.push(w);
      W.byLeg[legName(id)] = (W.byLeg[legName(id)] || 0) + 1;
      if (/下跌止损/.test(legName(id))) { const s = legBySpt[legName(id)] = legBySpt[legName(id)] || {}; s[spt] = (s[spt] || 0) + 1; }
    }
    if (/下跌止损|下跌趋势/.test(legName(id))) {
      const fs = Number(m.trendFactors && m.trendFactors.fallLegSec); const fd = Number(m.trendFactors && m.trendFactors.fallLegDepthPct);
      if (Number.isFinite(fs)) L.fsec.push(fs); if (Number.isFinite(fd)) L.fdep.push(fd);
    }
  }
  const perTok = {}; let buyN = 0; let buyBnb = 0; let sellBnb = 0; let sellN = 0; let unlinked = 0;
  for (const t of tradeRows) {
    if (t.success !== true && t.success !== 'true') continue;
    const tok = String(t.token_address || '').toLowerCase();
    const P = perTok[tok] = perTok[tok] || { symbol: t.token_symbol, buy: 0, sell: 0, buyN: 0, sellN: 0, firstBuy: null, lastSell: null, sells: [], entryPrice: null };
    if (t.trade_direction === 'buy') {
      const amt = Number(t.input_amount); buyN++; buyBnb += amt; P.buy += amt; P.buyN++;
      if (!P.firstBuy || t.created_at < P.firstBuy) { P.firstBuy = t.created_at; P.entryPrice = Number(t.unit_price); }
    } else if (t.trade_direction === 'sell') {
      const amt = Number(t.output_amount); sellN++; sellBnb += amt; P.sell += amt; P.sellN++;
      if (!P.lastSell || t.created_at > P.lastSell) P.lastSell = t.created_at;
      const sl = t.signal_id ? sigLeg.get(t.signal_id) : null;
      const id = sl ? sl.id : ((t.metadata && t.metadata.signalId) ? 'force_sell' : null);
      const leg = id ? legOf(id) : null;
      const name = leg ? legName(id) : '强平/无信号';
      if (leg) leg.bnb += amt; else unlinked++;
      P.sells.push({ ts: t.created_at, bnb: amt, id, name, pp: sl && Number.isFinite(sl.pp) ? sl.pp : Number(t.metadata && t.metadata.profitPercent), hold: sl ? sl.hold : NaN, price: Number(t.unit_price) });
    }
  }
  const stops = STOP_LEGS[a.family];
  const toks = [];
  for (const [t, P] of Object.entries(perTok)) {
    if (P.buyN === 0) continue;
    P.pnl = P.sell - P.buy; P.tok = t;
    P.sells.sort((x, y) => ts(x.ts) - ts(y.ts));
    P.seqRaw = P.sells.map((s) => s.name);
    P.seq = collapse(P.seqRaw);
    P.peakPP = Math.max(...P.sells.map((s) => Number.isFinite(s.pp) ? s.pp : -Infinity), -Infinity);
    P.finalPP = P.sells.length ? P.sells[P.sells.length - 1].pp : NaN;
    P.stopFired = P.sells.some((s) => stops.includes(s.name));
    toks.push([t, P]);
  }
  // 序列分布
  const seqStats = {};
  for (const [, P] of toks) {
    const S = seqStats[P.seq] = seqStats[P.seq] || { n: 0, pnl: 0, win: 0, stop: 0 };
    S.n++; S.pnl += P.pnl; if (P.pnl > 1e-9) S.win++; if (P.stopFired) S.stop++;
  }
  const pnl = sellBnb - buyBnb;
  const wins = toks.filter(([, P]) => P.pnl > 1e-9).length;
  return { key, id: a.id, family: a.family, label: a.label, pack, nLegs, LEG, legName, legs, gate, sigN: sigRows.length, perTok, toks, seqStats, sqToks, winByType, legBySpt,
    buyN, buyBnb, sellBnb, sellN, pnl, roi: buyBnb > 0 ? (pnl / buyBnb) * 100 : 0, tokens: toks.length, wins, winRate: toks.length ? (wins / toks.length) * 100 : 0, unlinked };
}

function collapse(arr) {
  const out = [];
  for (const x of arr) { const last = out[out.length - 1]; if (last && last.name === x) last.n++; else out.push({ name: x, n: 1 }); }
  return out.map((x) => (x.n > 1 ? `${x.name}×${x.n}` : x.name)).join('→');
}

// ── tick 级分析（--fwd）：精确峰值 / 回吐 / 卖后走势 ─────────────────────────────
async function ticksOf(db, tok, cache) {
  if (cache.has(tok)) return cache.get(tok);
  const rows = await fetchAll(() => db.from('wss_price_ticks').select('id,price_bnb,block_time,price_outlier').eq('token_address', tok));
  const ticks = rows.filter((r) => r.price_outlier !== true && Number(r.price_bnb) > 0)
    .map((r) => ({ t: ts(r.block_time), p: Number(r.price_bnb) })).sort((a, b) => a.t - b.t || a.p - b.p);
  cache.set(tok, ticks);
  return ticks;
}
const priceAt = (ticks, t) => { // ≤t 的最后一笔价
  let lo = 0; let hi = ticks.length - 1; let ans = null;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (ticks[mid].t <= t) { ans = ticks[mid].p; lo = mid + 1; } else hi = mid - 1; }
  return ans;
};
const firstAfter = (ticks, t) => { let lo = 0; let hi = ticks.length - 1; let ans = null; while (lo <= hi) { const mid = (lo + hi) >> 1; if (ticks[mid].t >= t) { ans = ticks[mid].p; hi = mid - 1; } else lo = mid + 1; } return ans; };
const extremeBetween = (ticks, t0, t1, max) => {
  let best = null;
  for (let i = 0; i < ticks.length; i++) { if (ticks[i].t < t0) continue; if (ticks[i].t > t1) break; if (best === null || (max ? ticks[i].p > best : ticks[i].p < best)) best = ticks[i].p; }
  return best;
};
async function fwdAnalyse(db, R, cache) {
  let n = 0;
  for (const [tok, P] of R.toks) {
    if (++n % 50 === 0) console.log(`  [fwd ${R.key}] ${n}/${R.toks.length}`);
    const ticks = await ticksOf(db, tok, cache);
    if (!ticks.length || !P.firstBuy) { P.tk = null; continue; }
    // 价格一律取 tick（成交 unit_price 与 wss_price_ticks.price_bnb 量纲不同——flap 计价盘差百倍级，只能同源比）
    const t0 = ts(P.firstBuy); const t1 = ts(P.lastSell);
    const entry = priceAt(ticks, t0) || firstAfter(ticks, t0);
    if (!(entry > 0)) { P.tk = null; continue; }
    const peak = extremeBetween(ticks, t0, t1, true);
    const exitPx = priceAt(ticks, t1);
    P.tk = { peakPP: peak ? (peak / entry - 1) * 100 : NaN, exitPP: exitPx > 0 ? (exitPx / entry - 1) * 100 : NaN, lastPx: exitPx };
    for (const s of P.sells) {
      const st = ts(s.ts);
      const p0 = priceAt(ticks, st) || firstAfter(ticks, st);
      if (!(p0 > 0)) { s.f1 = null; s.f5 = null; continue; }
      const a1 = firstAfter(ticks, st + 60e3); const a5 = firstAfter(ticks, st + 300e3);
      s.f1 = a1 ? (a1 / p0 - 1) * 100 : null; s.f5 = a5 ? (a5 / p0 - 1) * 100 : null;
      const mn = extremeBetween(ticks, st, st + 300e3, false); const mx = extremeBetween(ticks, st, st + 300e3, true);
      s.min5 = mn ? (mn / p0 - 1) * 100 : null; s.max5 = mx ? (mx / p0 - 1) * 100 : null;
      const mx30 = extremeBetween(ticks, st, st + 1800e3, true);
      s.max30 = mx30 ? (mx30 / p0 - 1) * 100 : null;
    }
  }
}

const fwdRow = (name, arr) => {
  const A = arr.filter((x) => x !== null && x !== undefined && Number.isFinite(x));
  if (!A.length) return `${name.padEnd(12)} 0 笔有后续成交`;
  const neg = A.filter((x) => x < 0).length; const bigUp = A.filter((x) => x >= 10).length; const bigDn = A.filter((x) => x <= -10).length;
  return `${name.padEnd(12)} ${String(A.length).padStart(4)}笔 | 中位 ${pt(med(A))}% 均值 ${pt(avg(A))}% | 为负 ${Math.round((neg / A.length) * 100)}% | ≥+10% ${bigUp} | ≤−10% ${bigDn}`;
};

(async () => {
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  const R = {};
  for (const [k, a] of use) {
    const st = await db.from('experiments').select('status').eq('id', a.id).limit(1);
    const status = st.data && st.data[0] && st.data[0].status;
    if (status !== 'completed') { console.log(`⚠ 臂 ${k} (${a.id.slice(0, 8)}) status=${status || '未建'}——跳过`); continue; }
    R[k] = await loadArm(db, k, a);
    console.log(`[load] ${k} ${R[k].pack}（${R[k].nLegs} 腿）信号 ${R[k].sigN} 成交 ${R[k].buyN}买/${R[k].sellN}卖`);
  }
  const cols = Object.keys(R);
  if (!cols.length) { console.log('无已完成臂'); process.exit(1); }

  // ═══ 1. 总览 ═══
  console.log(`\n═══ 1. 总览 · ${SET.title} ═══`);
  console.log('臂 | 说明 | 包 | 买入笔 | 票数 | 投入 BNB | PnL BNB | ROI | 胜率(票) | 卖出成交笔 | 卖信号行');
  for (const k of cols) {
    const r = R[k];
    console.log(`${k.padEnd(5)} | ${r.label} | ${r.pack} | ${r.buyN} | ${r.tokens} | ${f(r.buyBnb, 2)} | ${sgn(r.pnl)} | ${pct(r.roi)} | ${r.wins}/${r.tokens}=${pct(r.winRate)} | ${r.sellN} | ${r.sigN}`);
  }
  for (const [ka, kb] of PAIRS) {
    if (!R[ka] || !R[kb]) continue;
    console.log(`   Δ ${ka} − ${kb}：ROI ${pt(R[ka].roi - R[kb].roi, 2)}pt | PnL ${sgn(R[ka].pnl - R[kb].pnl)} B | 胜率 ${pt(R[ka].winRate - R[kb].winRate, 2)}pt`);
  }

  // ═══ 2. 逐腿 ═══
  console.log('\n═══ 2. 逐腿：卖信号行 / 成交笔 / 成交时浮盈（均值·中位）/ 持有秒（中位）/ 确认窗实际等待 / 卖出所得 BNB / 被门拦截次数（去重后=拦截事件）═══');
  for (const k of cols) {
    const r = R[k];
    console.log(`\n── ${k} ${r.label}｜${r.pack}`);
    const ids = Object.keys(r.legs).sort((a, b) => (r.legs[b].exec - r.legs[a].exec) || (r.legs[b].blocked - r.legs[a].blocked));
    for (const id of ids) {
      const L = r.legs[id];
      if (!L.exec && !L.blocked) continue;
      const w = L.wait;
      console.log(`  ${r.legName(id).padEnd(11)} ${String(id).padEnd(11)} 成交 ${String(L.exec).padStart(4)}（${String(L.tok.size).padStart(3)} 票）｜浮盈 ${L.pp.length ? `${pt(avg(L.pp))}%·中${pt(med(L.pp))}%` : '  —  '}｜持有中位 ${L.hold.length ? Math.round(med(L.hold)) + 's' : '—'}`
        + `${w.length ? `｜等待 均${(avg(w) / 1000).toFixed(1)}s 中${(med(w) / 1000).toFixed(1)}s 超窗${Math.round((L.over / w.length) * 100)}% 强制${L.forced}` : ''}｜所得 ${f(L.bnb, 3)}`
        + `${L.blocked ? `｜被拦 ${L.blocked}（${L.btok.size} 票）` : ''}`);
    }
    if (r.unlinked) console.log(`  （无卖信号行的卖出成交 ${r.unlinked} 笔）`);
  }

  // ═══ 3. 出场分解 ═══
  console.log('\n═══ 3. 出场分解：每票卖出腿序列 → 票数 / Σ盈亏 / 胜率 ═══');
  for (const k of cols) {
    const r = R[k];
    const arr = Object.entries(r.seqStats).sort((a, b) => b[1].n - a[1].n);
    console.log(`\n── ${k}（${arr.length} 种序列 / ${r.tokens} 票）`);
    for (const [seq, S] of arr.slice(0, 14)) console.log(`  ${String(S.n).padStart(4)} 票｜Σ ${sgn(S.pnl).padStart(8)}｜胜 ${S.win}｜${seq}`);
    const rest = arr.slice(14);
    if (rest.length) console.log(`  其余 ${rest.length} 种序列共 ${rest.reduce((a, [, S]) => a + S.n, 0)} 票 Σ ${sgn(rest.reduce((a, [, S]) => a + S.pnl, 0))}`);
  }

  // ═══ 4. 被门拦截：门 × 腿 ═══
  console.log('\n═══ 4. 被卖出过滤门拦截：腿 × 门（拦截事件数 / 涉及票数；同一票同一腿连续拦截只落首行）═══');
  for (const k of cols) {
    const r = R[k];
    const lines = Object.entries(r.gate).map(([id, G]) => [id, Object.entries(G).map(([g, E]) => `${GATE_LABEL[g] || g}×${E.n}/${E.tok.size}票`).join(' ')]);
    console.log(`\n── ${k}：${lines.length ? '' : '零拦截'}`);
    for (const [id, s] of lines.sort((a, b) => r.legName(a[0]).localeCompare(r.legName(b[0])))) console.log(`  ${r.legName(id).padEnd(11)} ${s}`);
  }

  // ═══ 5. 问题清单 ═══
  console.log('\n═══ 5. 问题清单 ═══');
  for (const k of cols) {
    const r = R[k];
    const legsByName = {};
    for (const [id, L] of Object.entries(r.legs)) { const n = r.legName(id); const A = legsByName[n] = legsByName[n] || { exec: 0, blocked: 0, pp: [], hold: [], bnb: 0, fsec: [], fdep: [], wait: [] }; A.exec += L.exec; A.blocked += L.blocked; A.tok = A.tok || new Set(); L.tok.forEach((t) => A.tok.add(t)); A.bnb += L.bnb; A.pp.push(...L.pp); A.hold.push(...L.hold); A.fsec.push(...L.fsec); A.fdep.push(...L.fdep); A.wait.push(...L.wait); }
    console.log(`\n── ${k} ${r.label}`);
    // 5a 慢性失血（信号快照口径：峰值≥各卖信号时刻 profitPercent 的最大值=下界）
    const bleed = r.toks.filter(([, P]) => P.peakPP >= 50 && !P.stopFired && P.finalPP <= P.peakPP - 40);
    const bleedAll = r.toks.filter(([, P]) => P.peakPP >= 50 && P.finalPP <= P.peakPP - 40);
    console.log(`  5a 慢性失血（信号口径）：峰值≥50% 的 ${r.toks.filter(([, P]) => P.peakPP >= 50).length} 票中，峰值→末次卖出回吐≥40pt 的 ${bleedAll.length} 票（其中无任何止损腿成交 ${bleed.length} 票）Σ盈亏 ${sgn(bleed.reduce((a, [, P]) => a + P.pnl, 0))}`);
    for (const [, P] of bleed.sort((a, b) => (b[1].peakPP - b[1].finalPP) - (a[1].peakPP - a[1].finalPP)).slice(0, 10)) {
      console.log(`     ${String(P.symbol || '').padEnd(10)} ${short(P.tok)} 峰 ${pt(P.peakPP, 0)}% → 末 ${pt(P.finalPP, 0)}%（回吐 ${pt(P.peakPP - P.finalPP, 0)}pt）｜${P.seq}｜Σ ${sgn(P.pnl, 3)}`);
    }
    // 5b 尖刺上涨
    const S = legsByName['尖刺上涨'];
    if (S) {
      const early = S.hold.filter((h) => h <= 60).length; const very = S.hold.filter((h) => h <= 30).length;
      console.log(`  5b 尖刺上涨：成交 ${S.exec} 笔｜浮盈 均${pt(avg(S.pp))}% 中${pt(med(S.pp))}%｜入场≤30s ${very} 笔、≤60s ${early} 笔（${S.hold.length ? Math.round((early / S.hold.length) * 100) : 0}%）｜被拦 ${S.blocked}`);
      const toksS = r.toks.filter(([, P]) => P.seqRaw.includes('尖刺上涨'));
      const multi = toksS.filter(([, P]) => P.seqRaw.filter((x) => x === '尖刺上涨').length >= 3);
      const earlyT = toksS.filter(([, P]) => { const i = P.seqRaw.indexOf('尖刺上涨'); return i >= 0 && P.sells[i].hold <= 60; });
      console.log(`      涉及 ${toksS.length} 票 Σ ${sgn(toksS.reduce((a, [, P]) => a + P.pnl, 0))}｜单票尖刺≥3 次 ${multi.length} 票 Σ ${sgn(multi.reduce((a, [, P]) => a + P.pnl, 0))}｜首次尖刺在入场 60s 内 ${earlyT.length} 票 Σ ${sgn(earlyT.reduce((a, [, P]) => a + P.pnl, 0))}（胜 ${earlyT.filter(([, P]) => P.pnl > 0).length}）`);
      const hb = [[0, 30], [30, 60], [60, 180], [180, 600], [600, 1e9]].map(([lo, hi]) => `${lo}~${hi >= 1e9 ? '∞' : hi}s:${S.hold.filter((h) => h >= lo && h < hi).length}`).join(' ');
      console.log(`      持有时长分布 ${hb}｜浮盈分布 ${[[20, 30], [30, 50], [50, 100], [100, 1e9]].map(([lo, hi]) => `${lo}~${hi >= 1e9 ? '∞' : hi}%:${S.pp.filter((p) => p >= lo && p < hi).length}`).join(' ')}`);
    } else console.log('  5b 尖刺上涨：本臂无此腿');
    // 5c 下跌止损 A/B
    for (const nm of ['下跌止损A', '下跌止损B', '下跌止损F', '下跌趋势确认']) {
      const A = legsByName[nm];
      if (!A || !A.exec) { if (A) console.log(`  5c ${nm}：零成交（被拦 ${A.blocked}）`); continue; }
      { const pr = A.pp.filter((p) => p > 0); const ls = A.pp.filter((p) => p <= 0); console.log(`  5c ${nm}：成交 ${A.exec} 笔｜浮盈 均${pt(avg(A.pp))}% 中${pt(med(A.pp))}%｜盈利中卖出 ${pr.length} 笔（均 ${pt(avg(pr))}%）、亏损中 ${ls.length} 笔（均 ${pt(avg(ls))}%）｜腿龄中位 ${A.fsec.length ? Math.round(med(A.fsec)) + 's' : '—'} 腿内跌幅中位 ${A.fdep.length ? pt(med(A.fdep), 0) + '%' : '—'}｜被拦 ${A.blocked}｜所得 ${f(A.bnb, 3)}`); }
    }
    // 5d 收益100%止盈
    const T = legsByName['收益100%止盈'];
    if (T) {
      const toksT = r.toks.filter(([, P]) => P.seqRaw.includes('收益100%止盈'));
      const nexts = {};
      for (const [, P] of toksT) { const i = P.seqRaw.lastIndexOf('收益100%止盈'); const nx = P.seqRaw.slice(i + 1); const key = nx.length ? collapse(nx) : '(直接到收尾)'; nexts[key] = (nexts[key] || 0) + 1; }
      console.log(`  5d 收益100%止盈：成交 ${T.exec} 笔｜浮盈 均${pt(avg(T.pp))}% 中${pt(med(T.pp))}%｜被拦 ${T.blocked}｜涉及 ${toksT.length} 票 Σ ${sgn(toksT.reduce((a, [, P]) => a + P.pnl, 0))} 胜 ${toksT.filter(([, P]) => P.pnl > 0).length}`);
      console.log(`      止盈之后的去向：${Object.entries(nexts).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([s, n]) => `${s}×${n}`).join(' ｜ ')}`);
      console.log(`      等待 均${(avg(T.wait) / 1000).toFixed(1)}s 中${(med(T.wait) / 1000).toFixed(1)}s`);
    }
    // 5e 断流
    for (const nm of ['断流止损', '断流55s', '断流90s']) {
      const A = legsByName[nm];
      if (!A) continue;
      const btok = new Set(); for (const [id, L] of Object.entries(r.legs)) if (r.legName(id) === nm) L.btok.forEach((t) => btok.add(t));
      const later = r.toks.filter(([t, P]) => btok.has(t));
      const filled = later.filter(([, P]) => P.seqRaw.includes(nm));
      console.log(`  5e ${nm}：成交 ${A.exec} 笔（${A.tok.size} 票）｜被拦 ${A.blocked}（${btok.size} 票：之后仍由本腿卖出 ${filled.length} 票、由其它腿收尾 ${later.length - filled.length} 票）｜浮盈 均${pt(avg(A.pp))}% 中${pt(med(A.pp))}%`);
    }
    // 5h T265 续二：第七门「低活跃度断流过滤」影响面——被拦过的票在本臂的去向与盈亏
    if (r.sqToks && r.sqToks.size) {
      const sq = r.toks.filter(([t]) => r.sqToks.has(t));
      const unsold = sq.filter(([, P]) => P.sells.length === 0);
      const byStall = sq.filter(([, P]) => P.seqRaw.includes('断流止损'));
      const force = sq.filter(([, P]) => P.seqRaw[P.seqRaw.length - 1] === '收尾强平');
      console.log(`  5h ★ 第七门影响面：被拦过断流信号的 ${sq.length} 票（拦截事件 ${[...r.sqToks.values()].reduce((a, b) => a + b, 0)}）｜Σ ${sgn(sq.reduce((a, [, P]) => a + P.pnl, 0))} 胜 ${sq.filter(([, P]) => P.pnl > 0).length}`
        + `｜之后仍由断流止损卖出 ${byStall.length} 票 Σ ${sgn(byStall.reduce((a, [, P]) => a + P.pnl, 0))}`
        + `｜收尾强平 ${force.length} 票 Σ ${sgn(force.reduce((a, [, P]) => a + P.pnl, 0))}`
        + `｜无卖出成交 ${unsold.length} 票`);
    }
    // 5i T265 续二：确认窗按卖出点位类型的实际等待（按类型覆盖：低/地板 1000ms·1tick·3s；中等 8000ms·5tick·60s）
    if (r.winByType && Object.keys(r.winByType).length) {
      const parts = Object.entries(r.winByType).sort((a, b) => b[1].n - a[1].n).map(([spt, W]) =>
        `${SPT_LABEL[spt] || spt}:${W.n}笔${W.forced ? `(强制${W.forced})` : ''} 等待中${W.wait.length ? (med(W.wait) / 1000).toFixed(1) : '—'}s`);
      console.log(`  5i 确认窗按卖出点位类型：${parts.join(' ｜ ')}`);
      const lb = Object.entries(r.legBySpt).map(([nm, m]) => `${nm}[${Object.entries(m).map(([k, n]) => `${SPT_LABEL[k] || k}×${n}`).join(' ')}]`);
      if (lb.length) console.log(`      下跌止损腿成交按类型：${lb.join(' ')}`);
    }
    // 5f 收尾强平
    const F = legsByName['收尾强平'];
    if (F) console.log(`  5f 收尾强平：${F.exec} 笔｜所得 ${f(F.bnb, 3)} B｜浮盈 均${pt(avg(F.pp))}% 中${pt(med(F.pp))}%`);
    // 5g 硬止损
    const H = legsByName['硬止损'];
    if (H) console.log(`  5g 硬止损：成交 ${H.exec} 笔｜浮盈 均${pt(avg(H.pp))}% 中${pt(med(H.pp))}%｜等待 均${(avg(H.wait) / 1000).toFixed(1)}s 中${(med(H.wait) / 1000).toFixed(1)}s｜被拦 ${H.blocked}｜所得 ${f(H.bnb, 3)}`);
  }

  // ═══ 6. 两两票级对比 ═══
  console.log('\n═══ 6. 两两票级对比 ═══');
  for (const [ka, kb, title] of PAIRS) {
    const A = R[ka]; const B = R[kb]; if (!A || !B) continue;
    const toks = new Set([...Object.keys(A.perTok), ...Object.keys(B.perTok)].filter((t) => (A.perTok[t] && A.perTok[t].buyN) || (B.perTok[t] && B.perTok[t].buyN)));
    let better = 0; let worse = 0; let same = 0; let betterSum = 0; let worseSum = 0; const movers = [];
    for (const t of toks) {
      const pa = A.perTok[t] && A.perTok[t].buyN ? A.perTok[t].pnl : null; const pb = B.perTok[t] && B.perTok[t].buyN ? B.perTok[t].pnl : null;
      if (pa === null || pb === null) continue;
      const d = pa - pb;
      if (Math.abs(d) < 1e-9) same++; else if (d > 0) { better++; betterSum += d; } else { worse++; worseSum += d; }
      if (Math.abs(d) >= 0.01) movers.push({ t, d, pa, pb });
    }
    console.log(`\n── ${title}：${ka} − ${kb}`);
    console.log(`   ROI ${pct(B.roi)} → ${pct(A.roi)}（Δ ${pt(A.roi - B.roi, 2)}pt）｜PnL ${sgn(B.pnl)} → ${sgn(A.pnl)}（Δ ${sgn(A.pnl - B.pnl)} B）｜胜率 ${B.wins}/${B.tokens} → ${A.wins}/${A.tokens}`);
    console.log(`   票级（两臂都买入）：变好 ${better}（${sgn(betterSum)}） / 变差 ${worse}（${sgn(worseSum)}） / 不变 ${same}`);
    const onlyA = [...toks].filter((t) => (A.perTok[t] && A.perTok[t].buyN) && !(B.perTok[t] && B.perTok[t].buyN));
    const onlyB = [...toks].filter((t) => (B.perTok[t] && B.perTok[t].buyN) && !(A.perTok[t] && A.perTok[t].buyN));
    if (onlyA.length || onlyB.length) console.log(`   买入集不同：仅 ${ka} 买入 ${onlyA.length} 票 Σ ${sgn(onlyA.reduce((a, t) => a + A.perTok[t].pnl, 0))}｜仅 ${kb} 买入 ${onlyB.length} 票 Σ ${sgn(onlyB.reduce((a, t) => a + B.perTok[t].pnl, 0))}`);
    else console.log('   两臂买入票完全相同——Δ 全部来自卖出侧');
    movers.sort((x, y) => y.d - x.d);
    const line = (m) => { const PA = A.perTok[m.t]; const PB = B.perTok[m.t]; return `     ${sgn(m.d, 3).padStart(8)}  ${String((PA.symbol || PB.symbol || '')).padEnd(9)} ${short(m.t)} ${f(m.pb, 3).padStart(8)} → ${f(m.pa, 3).padStart(8)}｜${kb}: ${PB.seq}｜${ka}: ${PA.seq}`; };
    console.log(`   变好最多 ${Math.min(TOP, movers.filter((m) => m.d > 0).length)} 票：`);
    for (const m of movers.filter((m) => m.d > 0).slice(0, TOP)) console.log(line(m));
    console.log(`   变差最多 ${Math.min(TOP, movers.filter((m) => m.d < 0).length)} 票：`);
    for (const m of movers.filter((m) => m.d < 0).slice(-TOP).reverse()) console.log(line(m));
  }

  // ═══ 7. tick 级分析（--fwd）═══
  const cache = new Map();
  for (const k of FWD) {
    if (!R[k]) { console.log(`\n（--fwd ${k}: 臂未加载）`); continue; }
    const r = R[k];
    await fwdAnalyse(db, r, cache);
    const withTk = r.toks.filter(([, P]) => P.tk);
    console.log(`\n═══ 7. tick 级分析 · ${k} ${r.label}（${withTk.length}/${r.tokens} 票有 tick）═══`);
    // 7a 精确峰值 → 出场
    const pk = (lo, hi) => withTk.filter(([, P]) => P.tk.peakPP >= lo && P.tk.peakPP < hi);
    console.log('  7a 持仓期精确峰值 → 出场价（回吐=峰值%−出场%）');
    for (const [lo, hi] of [[20, 50], [50, 100], [100, 200], [200, 1e9]]) {
      const G = pk(lo, hi);
      if (!G.length) continue;
      const gb = G.map(([, P]) => P.tk.peakPP - P.tk.exitPP);
      const noStop = G.filter(([, P]) => !P.stopFired);
      console.log(`     峰值[${lo},${hi >= 1e9 ? '∞' : hi})%：${G.length} 票｜回吐 中位 ${pt(med(gb), 0)}pt 均值 ${pt(avg(gb), 0)}pt｜回吐≥40pt ${gb.filter((x) => x >= 40).length} 票（无止损腿成交 ${noStop.filter(([, P]) => P.tk.peakPP - P.tk.exitPP >= 40).length}）｜Σ ${sgn(G.reduce((a, [, P]) => a + P.pnl, 0))}`);
    }
    const bl = withTk.filter(([, P]) => P.tk.peakPP >= 50 && P.tk.peakPP - P.tk.exitPP >= 40 && !P.stopFired).sort((a, b) => (b[1].tk.peakPP - b[1].tk.exitPP) - (a[1].tk.peakPP - a[1].tk.exitPP));
    console.log(`     ★ 慢性失血（精确口径）：峰值≥50% ∧ 无止损腿成交 ∧ 回吐≥40pt = ${bl.length} 票 Σ ${sgn(bl.reduce((a, [, P]) => a + P.pnl, 0))}`);
    for (const [, P] of bl.slice(0, 12)) console.log(`       ${String(P.symbol || '').padEnd(10)} ${short(P.tok)} 峰 ${pt(P.tk.peakPP, 0)}% → 出场 ${pt(P.tk.exitPP, 0)}%（回吐 ${pt(P.tk.peakPP - P.tk.exitPP, 0)}pt）｜${P.seq}｜Σ ${sgn(P.pnl, 3)}`);
    // 7b 逐腿卖后走势
    console.log('  7b 逐腿卖后走势（卖出价 → +1min / +5min；5 分钟内最低/最高）');
    const byLeg = {};
    for (const [, P] of withTk) for (const s of P.sells) (byLeg[s.name] = byLeg[s.name] || []).push(s);
    for (const [name, arr] of Object.entries(byLeg).sort((a, b) => b[1].length - a[1].length)) {
      console.log(`     ${name.padEnd(11)} ${fwdRow('+1min', arr.map((s) => s.f1))}`);
      console.log(`     ${''.padEnd(11)} ${fwdRow('+5min', arr.map((s) => s.f5))}｜5min 内最低 中位 ${pt(med(arr.map((s) => s.min5).filter(Number.isFinite)), 0)}% 最高 中位 ${pt(med(arr.map((s) => s.max5).filter(Number.isFinite)), 0)}%`);
    }
    // 7c 全清腿之后：是否卖在局部底
    console.log('  7c 全清类卖出后的 5 分钟最大反弹（≥+20% = 卖后在 5 分钟内大幅反弹）');
    for (const name of ['下跌止损A', '下跌止损B', '下跌止损F', '下跌趋势确认', '硬止损', '断流止损', '断流55s', '断流90s', '-25全清', '-35全清', '高浮盈保护', '收尾强平']) {
      const arr = (byLeg[name] || []).filter((s) => Number.isFinite(s.max5));
      if (!arr.length) continue;
      console.log(`     ${name.padEnd(11)} ${String(arr.length).padStart(4)} 笔｜5min 最大反弹 中位 ${pt(med(arr.map((s) => s.max5)), 0)}%｜≥+10% ${arr.filter((s) => s.max5 >= 10).length}｜≥+20% ${arr.filter((s) => s.max5 >= 20).length}｜≥+50% ${arr.filter((s) => s.max5 >= 50).length}`);
    }
// 7d 断腿分盈利/亏损侧：卖后 5/30 分钟最高价（≥+20% = 卖在回撤坑里、之后继续涨）
    console.log('  7d 下跌止损分侧：卖出时浮盈>0（盈利中断腿）vs ≤0（真止损）——卖后 5/30 分钟最高价');
    for (const name of ['下跌止损A', '下跌止损B', '下跌止损F', '下跌趋势确认']) {
      const all = byLeg[name] || [];
      for (const [label, sel] of [['盈利侧 pp>0', (x) => Number.isFinite(x.pp) && x.pp > 0], ['亏损侧 pp≤0', (x) => Number.isFinite(x.pp) && x.pp <= 0]]) {
        const arr = all.filter(sel);
        if (!arr.length) continue;
        const m5 = arr.map((x) => x.max5).filter(Number.isFinite); const m30 = arr.map((x) => x.max30).filter(Number.isFinite);
        const f1 = arr.map((x) => x.f1).filter(Number.isFinite); const f5 = arr.map((x) => x.f5).filter(Number.isFinite);
        console.log(`     ${name.padEnd(9)} ${label.padEnd(10)} ${String(arr.length).padStart(4)} 笔｜+1min 中位 ${pt(med(f1), 0)}%｜+5min 中位 ${pt(med(f5), 0)}%｜5min 最高 中位 ${pt(med(m5), 0)}% ≥+20% ${m5.filter((v) => v >= 20).length}｜30min 最高 中位 ${pt(med(m30), 0)}% ≥+20% ${m30.filter((v) => v >= 20).length} ≥+50% ${m30.filter((v) => v >= 50).length}`);
      }
    }
  }

  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
