#!/usr/bin/env node
/**
 * T294 最后一分钟买入多为超小额·靠尘埃单凑够臂单测（FP65 dust_padded_crowd；2026-12-02 用户看完 T293 小集合对拍后裁定
 * 「「只靠尘买单凑笔数」那这个情况我觉得再通过一个机制识别并挡住吧」+「挡住尘埃单本来的期望是摒除这种特别小的干扰，
 * 但是如果全部都是尘埃单，那就是另一回事了」）——零 DB 零网络。
 *
 * 本臂=T293（tiny_buy_crowd）的含尘口径互补臂：同一条判据（买前 60s 买入 ≥5 笔 ∧ 单笔 <0.049B 占比 ≥75%）在**含尘埃单**的
 * 口径上命中、而不计尘埃单的口径（FA buyCount60s / tinyBuySharePct60s）未命中 → 拦。含尘统计取自**门层快照近窗**
 * （实时=collector 行环〔尘 tick 照常入环只是不喂 FA〕/ 回测=tick 索引）——FA 两端都不数 <0.0029 的买单。
 *
 * 覆盖：
 *   A. lastMinBuyStatsAll 纯函数：快照近窗口径（tEnd 取全部 tick 含卖 / 下界 exclusive / 整数秒）/ 含尘 / 小额线与尘线边界 /
 *      坏行不计 / dt 缺失 / 占比两位小数 / null 语义 / 读点禁 Date.now
 *   B. 臂判据真值表：互补关系（上一臂命中 → 本臂不命中）/ 门槛与占比边界 / ★heyi 案源帧（T293 够不着）/ ★8 张增量票计数转写 /
 *      ★T293 的 12 张命中票归 T293 / ★★事故现场反证（拿掉快照里的尘 tick=本臂瞎掉）/ 「尘埃单占比过半」的赢家不拦 /
 *      FA 键缺席时本臂独自判（并集不留缝）
 *   C. 激活范围（T293 同款显式激活臂）：无 allow 恒算展示不拦；armClass=cheat 不激活；allow 激活拒；allow 仅 T293 不拦；
 *      ★注册表全类型防线（仅 steady / 弱庄）；policy 映射；门行值与类别；叠加式 unfired 不拦；★两臂互斥且并集=含尘口径；
 *      注册表真 policy 经真门层分派（事故现场反证：撤掉激活=放行）
 *   D. 版本 / 常量对锁（镜像三线 ↔ FA TINY_BUY_CROWD_LINES）/ 源码口径 / 门行文案对锁 / 信号页镜像 / 引擎接线源码锁 /
 *      实时数据源依赖（collector 尘 tick 入环——_test_cheat_mem_pull_ticks A8 已锁，此处跨文件对锁）
 *   E. 端到端两端口径：真快照构建器（buildBuyPointSnapshot 保留尘 tick）+ 真 FA（回放喂全部行 / 实时只喂 ≥0.001）→
 *      FA 两键两端相同、快照含尘统计两端同源 → 本臂结论两端相同
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FourMemeFactorAggregator = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}

const LINES = FourMemeFactorAggregator.TINY_BUY_CROWD_LINES;
const W = FP.TINY_BUY_CROWD_WIN_SEC;
const round2 = (x) => parseFloat((x).toFixed(2));
const buy = (dt, bnb) => ({ dt, side: 'BUY', bnb });
const sell = (dt, bnb) => ({ dt, side: 'SELL', bnb });
/** 计数级夹具：allN 笔买入，其中 dustN 笔尘埃单（0.00099，也算超小额）、(tinyAllN−dustN) 笔非尘超小额（0.02）、其余像样买入（0.1） */
function snapCounts(allN, tinyAllN, dustN, tEnd = 400) {
    const ticks = [sell(tEnd, 0.05)];
    for (let i = 0; i < allN; i++) {
        const bnb = i < dustN ? 0.00099 : (i < tinyAllN ? 0.02 : 0.1);
        ticks.push(buy(tEnd - 1 - i, bnb));
    }
    return { ticks, wallets: [{}], buyDerived: {}, cheatDerived: {} };
}
/** 计数级夹具对应的 FA 两键（不计尘埃单：单笔 ≥0.0029 才计） */
const faOfCounts = (allN, tinyAllN, dustN) => ({ buyCount60s: allN - dustN, tinyBuySharePct60s: allN - dustN > 0 ? round2((tinyAllN - dustN) / (allN - dustN) * 100) : null });

console.log('A. lastMinBuyStatsAll（门层快照近窗·含尘埃单）');
{
    const f = FP.lastMinBuyStatsAll;
    check('A1 ★窗口=(tEnd−60, tEnd]：tEnd 取**全部** tick（含卖出）的最大 dt；下界 exclusive（恰 tEnd−60 不计）；卖出不计入笔数',
        () => {
            const r = f({ ticks: [buy(300, 0.1), buy(340, 0.1), buy(341, 0.02), buy(399, 0.02), sell(400, 0.3)] });
            assert.deepStrictEqual(r, { n: 2, tinyN: 2, tinySharePct: 100, dustN: 0 });
        });
    check('A2 ★含尘：5 笔 0.00099（< collector 尘线 0.001，实时不喂 FA）照常计入——FA 键同帧是 0 笔 / null',
        () => {
            const r = f({ ticks: [0, 1, 2, 3, 4].map((i) => buy(396 + i, 0.00099)) });
            assert.deepStrictEqual(r, { n: 5, tinyN: 5, tinySharePct: 100, dustN: 5 });
        });
    check('A3 小额线与尘线边界：恰 0.049 不算超小额 / 略低算；恰 0.0029 不算尘埃单 / 略低算',
        () => {
            const r = f({ ticks: [buy(390, 0.049), buy(391, 0.04899), buy(392, 0.0029), buy(393, 0.00289), buy(394, 0.3)] });
            // 超小额三笔=0.04899 / 0.0029 / 0.00289（0.0029 <0.049 也是超小额）；尘埃单只有 0.00289（0.0029 恰线不算）
            assert.deepStrictEqual(r, { n: 5, tinyN: 3, tinySharePct: 60, dustN: 1 });
        });
    check('A4 坏行不计：0 / 负 / NaN / undefined / null / Infinity 金额（缺证据不冒充尘埃单）',
        () => {
            const r = f({ ticks: [buy(390, 0), buy(391, -0.01), buy(392, NaN), buy(393, undefined), buy(394, null), buy(395, Infinity), buy(396, 0.02), buy(397, 0.1)] });
            assert.deepStrictEqual(r, { n: 2, tinyN: 1, tinySharePct: 50, dustN: 0 });
        });
    check('A5 缺证据：dt 缺失的行不进窗也不定 tEnd；全部 dt 缺失 / 空 ticks / 入参 null → null',
        () => {
            assert.deepStrictEqual(f({ ticks: [{ dt: null, side: 'BUY', bnb: 0.02 }, buy(390, 0.02), { side: 'BUY', bnb: 0.00099 }] }), { n: 1, tinyN: 1, tinySharePct: 100, dustN: 0 });
            for (const s of [{ ticks: [{ dt: null, side: 'BUY', bnb: 0.02 }] }, { ticks: [] }, { ticks: [{ side: 'BUY' }] }, {}, null, undefined]) assert.strictEqual(f(s), null);
            assert.strictEqual(f({ ticks: 'x' }), null);
        });
    check('A6 占比两位小数（2/3 → 66.67）；窗内 0 笔 → 占比 null（笔数 0 有证据零值）',
        () => {
            assert.strictEqual(f({ ticks: [buy(390, 0.02), buy(391, 0.02), buy(392, 0.1)] }).tinySharePct, 66.67);
            assert.deepStrictEqual(f({ ticks: [sell(400, 0.3)] }), { n: 0, tinyN: 0, tinySharePct: null, dustN: 0 });
            assert.deepStrictEqual(f({ ticks: [buy(300, 0.02), sell(400, 0.3)] }), { n: 0, tinyN: 0, tinySharePct: null, dustN: 0 }, '窗外买入=窗内 0 笔');
        });
    check('A7 窗外（≤tEnd−60）的买入不计——heyi 买点 65 秒前的五笔大额（0.0983~0.215）不在窗内',
        () => {
            const r = f({ ticks: [buy(45, 0.2150), buy(45, 0.2029), buy(45, 0.1973), buy(45, 0.1547), buy(45, 0.0983), buy(50, 0.3), ...[51, 52, 53, 54, 55].map((d) => buy(d, 0.00099)), sell(110, 0.02)] });
            assert.deepStrictEqual(r, { n: 5, tinyN: 5, tinySharePct: 100, dustN: 5 });
        });
    const src = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
    const body = src.slice(src.indexOf('function lastMinBuyStatsAll(snapshot) {'), src.indexOf('function armDustPaddedCrowd(tf, snapshot) {'));
    check('A8 源码口径：读点禁 Date.now（时间全走快照 dt 域）；窗下界 exclusive 写法 (tEnd−窗, tEnd] 与买点快照 bpInWin 同款',
        () => {
            assert.ok(body.length > 200, '函数体切片失败');
            assert.ok(!/Date\.now/.test(body), '读点代码出现 Date.now');
            assert.ok(body.includes('t.dt > tEnd - TINY_BUY_CROWD_WIN_SEC && t.dt <= tEnd'), '窗成员判定须为 (tEnd−W, tEnd]');
            assert.ok(body.includes("if (t.side !== 'BUY') continue;"), '只数买入');
        });
}

console.log('B. 臂判据真值表（含尘口径命中 ∧ 不计尘埃单口径未命中）');
{
    const arm = FP.armDustPaddedCrowd;
    // heyi 0x4dd170e3…7777（w1019，−22.7%）买前最后 60 秒：两笔大额（0.198 / 0.395）之外同一钱包连刷 0.00099 尘买单——
    // 快照近窗 18 笔 / 超小额 16 / 尘埃单 14；FA 两键（不计尘埃单）4 笔 / 50%
    const HEYI_SNAP = snapCounts(18, 16, 14);
    const HEYI_FA = { buyCount60s: 4, tinyBuySharePct60s: 50 };
    check('B1 ★★案源本尊 heyi 帧：T293 不命中（4 笔 <5）→ 本臂命中；读数 18 笔 / 超小额 16 / 88.89% / 尘埃单 14',
        () => {
            assert.strictEqual(FP.armTinyBuyCrowd(HEYI_FA).hit, false, '前置：T293 口径够不着');
            const r = arm(HEYI_FA, HEYI_SNAP);
            assert.deepStrictEqual(r, { hit: true, baseHit: false, allN: 18, tinyAllN: 16, tinyShareAllPct: 88.89, dustN: 14, baseBuyCount: 4, baseTinySharePct: 50 });
        });
    check('B2 ★互补：上一臂（T293）命中的帧本臂不命中——归 T293（同一信号两门行不同时 blocked）；baseHit=true 留痕',
        () => {
            const T293_FA = { buyCount60s: 13, tinyBuySharePct60s: 84.62 }; // 案源 链上领头羊
            const r = arm(T293_FA, snapCounts(20, 17, 7));
            assert.deepStrictEqual([r.hit, r.baseHit, r.allN, r.tinyShareAllPct, r.dustN], [false, true, 20, 85, 7], '含尘口径命中但上一臂已命中');
            const r0 = arm(T293_FA, snapCounts(13, 11, 0));
            assert.deepStrictEqual([r0.hit, r0.baseHit, r0.allN], [false, true, 13]);
        });
    check('B3 含尘口径不命中 → 本臂不命中：笔数 4（恰线下一笔）/ 占比 74.99；读数如实',
        () => {
            const r4 = arm({ buyCount60s: 2, tinyBuySharePct60s: 100 }, snapCounts(4, 4, 2));
            assert.deepStrictEqual([r4.hit, r4.baseHit, r4.allN, r4.tinyShareAllPct, r4.dustN], [false, false, 4, 100, 2]);
            // 20 笔 15 小=75 恰线命中；21 笔 15 小=71.43 不命中
            assert.strictEqual(arm({ buyCount60s: 16, tinyBuySharePct60s: 68.75 }, snapCounts(20, 15, 4)).hit, true, 'FLAP股票 恰线 75%');
            assert.strictEqual(arm({ buyCount60s: 17, tinyBuySharePct60s: 71.43 }, snapCounts(21, 15, 4)).hit, false, '71.43%');
        });
    check('B4 ★FA 键缺席（旧 FA / 快照缺键 / 因子表 null）时本臂独自判含尘口径——并集不留缝；快照无时间 → 不命中且读数 null',
        () => {
            assert.strictEqual(arm(null, HEYI_SNAP).hit, true, '因子表缺席');
            assert.strictEqual(arm({}, HEYI_SNAP).hit, true, '两键缺席');
            assert.strictEqual(arm({ buyCount60s: 13, tinyBuySharePct60s: null }, snapCounts(13, 11, 0)).hit, true, '占比键 null（上一臂无法判）→ 含尘口径 13 笔 84.62% 独自命中');
            assert.deepStrictEqual(arm(HEYI_FA, { ticks: [{ dt: null, side: 'BUY', bnb: 0.02 }] }), { hit: false, baseHit: false, allN: null, tinyAllN: null, tinyShareAllPct: null, dustN: null, baseBuyCount: 4, baseTinySharePct: 50 });
            assert.strictEqual(arm(HEYI_FA, null).hit, false, '快照缺席 fail-open');
            assert.strictEqual(arm(null, null).hit, false);
        });
    check('B5 ★T293 之外 8 张增量票计数转写（三窗 v88 现行仍买 360 张；快照近窗口径复算）：全部命中；其中 7 张亏、FLAP股票 +4.4% 为已知代价',
        () => {
            for (const [sym, allN, tiny, dust] of [['FLAP股票 +4.4%', 20, 15, 4], ['🍆 0.0%', 5, 4, 3], ['相信币安 0.0%', 12, 9, 2], ['王者归来 −1.3%', 12, 9, 6],
                ['豆介 −16.0%', 12, 9, 4], ['C泡泡 −17.2%', 21, 16, 4], ['햄 볶는거야 −18.5%', 8, 6, 2], ['heyi −22.7%', 18, 16, 14]]) {
                const tf = faOfCounts(allN, tiny, dust);
                assert.strictEqual(FP.armTinyBuyCrowd(tf).hit, false, `${sym}：T293 口径不应命中`);
                assert.strictEqual(arm(tf, snapCounts(allN, tiny, dust)).hit, true, `${sym} ${allN}笔/${tiny}小/${dust}尘 应命中`);
            }
        });
    check('B6 ★T293 的 12 张命中票逐键转写：全部归 T293（本臂不命中、baseHit=true）',
        () => {
            for (const [n, tiny] of [[11, 9], [24, 22], [8, 6], [8, 6], [7, 6], [9, 8], [9, 7], [9, 7], [50, 46], [13, 11], [27, 21], [6, 5]]) {
                const share = round2(tiny / n * 100);
                const r = arm({ buyCount60s: n, tinyBuySharePct60s: share }, snapCounts(n, tiny, 0));
                assert.deepStrictEqual([r.hit, r.baseHit], [false, true], `${n}笔/${tiny}小`);
            }
        });
    check('B7 ★★事故现场反证：把快照里的尘 tick（<0.0029）拿掉——快照只剩 FA 看得见的行——heyi 帧本臂不再命中（=回到 T293 的盲区：靠尘买单凑笔数的票全部放行）；8 张增量票同款',
        () => {
            const noDust = (s) => ({ ...s, ticks: s.ticks.filter((t) => t.side !== 'BUY' || t.bnb >= LINES.dustBnb) });
            const r = arm(HEYI_FA, noDust(HEYI_SNAP));
            assert.deepStrictEqual([r.hit, r.allN, r.tinyShareAllPct, r.dustN, r.baseBuyCount], [false, 4, 50, 0, 4]);
            let blocked = 0;
            for (const [allN, tiny, dust] of [[20, 15, 4], [5, 4, 3], [12, 9, 2], [12, 9, 6], [12, 9, 4], [21, 16, 4], [8, 6, 2], [18, 16, 14]]) if (arm(faOfCounts(allN, tiny, dust), noDust(snapCounts(allN, tiny, dust))).hit) blocked++;
            assert.strictEqual(blocked, 0, '拿掉尘 tick 后不应有任何一张命中');
        });
    check('B8 ★「尘埃单占比过半」的赢家不拦（字面「全部 / 大半是尘埃单」在成交票里是赢家形状——尘埃单占比 ≥50% ∧ ≥5 笔：13 张 8 胜 Σ +0.19 B）：含尘超小额占比不到 75% 或不足 5 笔 → 不命中',
        () => {
            for (const [sym, allN, tiny, dust] of [['躺赢人生 +142.6%', 12, 5, 4], ['蝴蝶喊单 +41.6%', 12, 6, 4], ['比特币银行 +35.3%', 14, 8, 5], ['蝴蝶AI +26.3%', 17, 11, 11],
                ['Web3人生 +29.1%', 6, 4, 4], ['ID heyi +28.8%', 10, 6, 6], ['ギュウライ +22.2%', 6, 3, 3], ['蝴蝶躺赢 +16.3%', 14, 10, 7], ['羊帆起航 +48.6%', 6, 4, 2], ['너드 캣 +28.7%', 4, 3, 3]]) {
                const tf = faOfCounts(allN, tiny, dust);
                assert.strictEqual(arm(tf, snapCounts(allN, tiny, dust)).hit, false, `${sym} ${allN}笔/${tiny}小/${dust}尘 不应拦`);
            }
        });
    check('B9 ★★随机暴力对拍：任意（笔数, 小额, 尘埃）组合——两臂互补（不同时命中）且并集恒等于含尘口径判定（不留缝、不重复）',
        () => {
            let both = 0, gap = 0, n = 0;
            for (let allN = 0; allN <= 24; allN++) for (let dust = 0; dust <= allN; dust++) for (let tiny = dust; tiny <= allN; tiny++) {
                const snap = snapCounts(allN, tiny, dust); const tf = faOfCounts(allN, tiny, dust);
                const a = FP.armTinyBuyCrowd(tf).hit, b = arm(tf, snap).hit;
                const all = allN >= FP.TINY_BUY_CROWD_MIN_BUYS && (allN ? tiny / allN * 100 : 0) >= FP.TINY_BUY_CROWD_MIN_SHARE_PCT;
                if (a && b) both++;
                if ((a || b) !== all) gap++;
                n++;
            }
            assert.deepStrictEqual([both, gap, n], [0, 0, 2925], '组合数 Σ(allN+1)(allN+2)/2');
        });
}

console.log('C. 激活范围（T293 同款显式激活臂：policy factorCheckArmActivate 列出才拦）');
{
    const HEYI_SNAP = snapCounts(18, 16, 14);
    const HEYI_FA = { buyCount60s: 4, tinyBuySharePct60s: 50 };
    const row = (r, id) => r.gates.find((g) => g.id === id);
    // 常规臂链（pvp / 作弊类 / 活跃度 / famous / 尾段）整体关掉：计数夹具的 tick 形状会让 pvp_no_big_participation 等常规臂先命中，
    // 与本节考的「显式激活臂的激活语义」无关（全臂链路径下那些臂照常参与——见 C9 的 viaReg(unfired)）；显式激活臂不受这些开关影响恒算
    const OFF = { enablePvp: false, enableCheatArms: false, enableActivity: false, enableFamous: false, enableTail: false };
    const r1 = FP.evaluateFactorPreBuy(HEYI_SNAP, { ...OFF, trendFactors: HEYI_FA });
    const s1 = row(r1, 'dust_padded_crowd');
    check('C1 无 allow：命中照算展示（hit 真）但恒不激活不拦、pass=true、参与结构类、上一臂门行未命中',
        () => assert.deepStrictEqual([r1.pass, s1.hit, s1.activated, s1.blocked, s1.category, s1.label, row(r1, 'tiny_buy_crowd').hit, r1.rawHits.includes('dust_padded_crowd')],
            [true, true, false, false, 'participation', '参与结构·最后一分钟买入多为超小额·靠尘埃单凑够', false, true]));
    const r2 = FP.evaluateFactorPreBuy(HEYI_SNAP, { ...OFF, armClass: 'cheat', trendFactors: HEYI_FA });
    check('C2 armClass=cheat：不激活（\'all\'/\'cheatOnly\' 拦截集零变化）', () => assert.deepStrictEqual([r2.pass, row(r2, 'dust_padded_crowd').activated, row(r2, 'dust_padded_crowd').blocked], [true, false, false]));
    const STEADY_ALLOW = ['tiny_buy_crowd', 'dust_padded_crowd'];
    const r3 = FP.evaluateFactorPreBuy(HEYI_SNAP, { armAllow: STEADY_ALLOW, trendFactors: HEYI_FA });
    const s3 = row(r3, 'dust_padded_crowd');
    check('C3 ★★allow 激活：拒 dust_padded_crowd、门行三元组全真、arms 只含本臂；上一臂门行已激活未命中',
        () => assert.deepStrictEqual([r3.pass, r3.reason, r3.arms, s3.hit, s3.activated, s3.blocked, row(r3, 'tiny_buy_crowd').hit, row(r3, 'tiny_buy_crowd').activated, row(r3, 'tiny_buy_crowd').blocked],
            [false, 'dust_padded_crowd', ['dust_padded_crowd'], true, true, true, false, true, false]));
    const r4 = FP.evaluateFactorPreBuy(HEYI_SNAP, { armAllow: ['tiny_buy_crowd'], trendFactors: HEYI_FA });
    check('C4 ★事故现场反证（T293 单臂）：allow 只列 tiny_buy_crowd → heyi 帧放行（T293 的已知盲区）；本臂门行命中·未激活',
        () => assert.deepStrictEqual([r4.pass, row(r4, 'tiny_buy_crowd').blocked, row(r4, 'dust_padded_crowd').hit, row(r4, 'dust_padded_crowd').activated, row(r4, 'dust_padded_crowd').blocked], [true, false, true, false, false]));

    const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
    const pts = R.POINT_TYPES;
    check('C5a ★用户裁定防线：dust_padded_crowd 仅 steady 家族（steady_trend_climb / suspected_weak_zhuang / smart_money_trend_climb〔T305 起 steady 子集类型〕）激活，其它类型（含 unfired）激活集零命中；激活方恰为这三个',
        () => {
            const act = pts.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes('dust_padded_crowd')).map((t) => t.id).sort();
            assert.deepStrictEqual(act, ['smart_money_trend_climb', 'steady_trend_climb', 'suspected_weak_zhuang']);
            for (const pt of pts) {
                if (!pt || !pt.policy) continue;
                const a = pt.policy.factorCheckArmActivate || [];
                if (pt.id === 'smart_money_trend_climb' || pt.id === 'steady_trend_climb' || pt.id === 'suspected_weak_zhuang') assert.ok(a.includes('dust_padded_crowd'), `${pt.id} 必须激活`);
                else assert.ok(!a.includes('dust_padded_crowd'), `类型 ${pt.id} 激活了 dust_padded_crowd`);
            }
        });
    const steady = pts.find((t) => t.id === 'steady_trend_climb').policy;
    const weak = pts.find((t) => t.id === 'suspected_weak_zhuang').policy;
    check('C5b 弱庄 policy = 持续上涨去掉仅持续上涨激活的臂（PT188 T339 market_newborn_hot 仅持续上涨；弱庄 15 条）；policy 映射 fp=skip（替换式）且 fpActiveArms 含本臂',
        () => {
            assert.deepStrictEqual(weak, { ...steady, factorCheckArmActivate: steady.factorCheckArmActivate.filter((c) => c !== 'market_newborn_hot') }, '弱庄 = 持续上涨去掉仅持续上涨激活的臂（market_newborn_hot）');
            const act = GL.resolveGateActivation(steady);
            assert.strictEqual(act.fp, 'skip');
            assert.strictEqual(act.fpActiveArms[act.fpActiveArms.length - 1], 'market_newborn_hot');
            assert.strictEqual(act.fpActiveArms[act.fpActiveArms.length - 2], 'mm_holder_stall');
            assert.strictEqual(act.fpActiveArms[act.fpActiveArms.length - 3], 'dev_unwound');
            assert.strictEqual(act.fpActiveArms[act.fpActiveArms.length - 4], 'launch_bundle_dom');
        });
    check('C6 门行展示值：含尘笔数 / 尘埃单笔数 / 超小额占比 + 不计尘埃单口径读数；判据文案带线值',
        () => {
            assert.strictEqual(s3.value, '含尘买入18笔（尘埃单14笔）超小额占比88.89%｜不计尘埃单4笔/50%');
            assert.strictEqual(row(r1, 'dust_padded_crowd').value, s3.value, '展示与是否激活无关');
            assert.ok(s3.line.includes(`买前${W}s买入>=${FP.TINY_BUY_CROWD_MIN_BUYS}笔`) && s3.line.includes(`单笔<${FP.TINY_BUY_CROWD_TINY_BNB}B占比>=${FP.TINY_BUY_CROWD_MIN_SHARE_PCT}%`)
                && s3.line.includes(`连尘埃单〔单笔<${FP.TINY_BUY_CROWD_DUST_BNB}B〕一起数`) && s3.line.includes('不计尘埃单的口径未命中'));
        });
    const unfired = pts.find((t) => t.id === 'unfired_low_activity').policy;
    const actU = GL.resolveGateActivation(unfired);
    const r6 = FP.evaluateFactorPreBuy(HEYI_SNAP, { ...OFF, armAdd: actU.fpActiveArms, armExempt: unfired.factorCheckArmExempt, trendFactors: HEYI_FA });
    check('C7 ★叠加式（unfired 现行 policy 全臂链 + 激活清单）：本臂命中·未激活·不拦 → 放行',
        () => assert.deepStrictEqual([r6.pass, row(r6, 'dust_padded_crowd').hit, row(r6, 'dust_padded_crowd').activated, row(r6, 'dust_padded_crowd').blocked], [true, true, false, false]));
    const viaReg = (policy, tf, snap) => {
        const a = GL.resolveGateActivation(policy);
        const o = { ...OFF, trendFactors: tf, ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
        if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
        return FP.evaluateFactorPreBuy(snap, o);
    };
    const rs = viaReg(steady, HEYI_FA, HEYI_SNAP); const rw = viaReg(weak, HEYI_FA, HEYI_SNAP); const ru = viaReg(unfired, HEYI_FA, HEYI_SNAP);
    check('C8 ★注册表真 policy 经真门层分派：steady 拒 / 弱庄拒 reason=dust_padded_crowd；unfired（叠加式、清单不含本臂）放行（事故现场反证：把注册表里的激活撤掉=steady 改判放行，本条失败）',
        () => {
            assert.deepStrictEqual([rs.reason, rw.reason, ru.gates.find((g) => g.id === 'dust_padded_crowd').blocked, ru.reason === 'dust_padded_crowd'], ['dust_padded_crowd', 'dust_padded_crowd', false, false]);
            const noAct = { ...steady, factorCheckArmActivate: steady.factorCheckArmActivate.filter((c) => c !== 'dust_padded_crowd') };
            assert.strictEqual(viaReg(noAct, HEYI_FA, HEYI_SNAP).pass, true);
        });
    check('C9 ★两臂互斥经真门层（注册表 steady policy）：任意帧下 tiny_buy_crowd 与 dust_padded_crowd 不同时 blocked；被拦的票必含 T293 ∪ 本臂',
        () => {
            let both = 0, missed = 0;
            for (let allN = 0; allN <= 16; allN++) for (let dust = 0; dust <= allN; dust++) for (let tiny = dust; tiny <= allN; tiny++) {
                const tf = faOfCounts(allN, tiny, dust);
                const r = viaReg(steady, tf, snapCounts(allN, tiny, dust));
                const a = row(r, 'tiny_buy_crowd').blocked, b = row(r, 'dust_padded_crowd').blocked;
                if (a && b) both++;
                const all = allN >= FP.TINY_BUY_CROWD_MIN_BUYS && tiny / Math.max(1, allN) * 100 >= FP.TINY_BUY_CROWD_MIN_SHARE_PCT;
                if (all && !(a || b)) missed++;
                if (!all && (a || b)) missed++;
                assert.ok(r.pass === !r.gates.some((g) => g.blocked), `不变式 ${allN}/${tiny}/${dust}`);
            }
            assert.deepStrictEqual([both, missed], [0, 0]);
        });
    check('C10 差集可撤：armExempt 列出本臂 → 命中也只展示（替换式与叠加式皆然）；gateActivated 直调',
        () => {
            const a = FP.evaluateFactorPreBuy(HEYI_SNAP, { ...OFF, armAllow: STEADY_ALLOW, armExempt: ['dust_padded_crowd'], trendFactors: HEYI_FA });
            assert.deepStrictEqual([a.pass, row(a, 'dust_padded_crowd').hit, row(a, 'dust_padded_crowd').activated, row(a, 'dust_padded_crowd').blocked], [true, true, false, false]);
            const b = FP.evaluateFactorPreBuy(HEYI_SNAP, { ...OFF, armExempt: ['act_low', 'dust_padded_crowd'], armAdd: ['crowd_buy_in', 'dust_padded_crowd'], trendFactors: HEYI_FA });
            assert.deepStrictEqual([b.pass, row(b, 'dust_padded_crowd').activated], [true, false]);
            const c = FP.evaluateFactorPreBuy(HEYI_SNAP, { ...OFF, armExempt: ['act_low'], armAdd: ['crowd_buy_in', 'dust_padded_crowd'], trendFactors: HEYI_FA });
            assert.deepStrictEqual([c.pass, c.reason, row(c, 'dust_padded_crowd').blocked], [false, 'dust_padded_crowd', true]);
            const ex = new Set(['act_low']);
            assert.strictEqual(FP.gateActivated('dust_padded_crowd', null, ex, null), false, '无 allow/add=不激活');
            assert.strictEqual(FP.gateActivated('dust_padded_crowd', null, ex, ['tiny_buy_crowd']), false, '替换式清单未列=不激活（各臂独立）');
            assert.strictEqual(FP.gateActivated('dust_padded_crowd', null, ex, ['tiny_buy_crowd', 'dust_padded_crowd']), true, '替换式激活');
            assert.strictEqual(FP.gateActivated('dust_padded_crowd', null, new Set(['dust_padded_crowd']), ['dust_padded_crowd']), false, '差集撤掉激活臂');
        });
}

console.log('D. 版本 / 常量对锁 / 源码口径 / 镜像 / 接线');
{
    check('D1 FP 版本=FP65（T294 最后一分钟买入多为超小额·靠尘埃单凑够现行）', () => assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176'));
    check('D2 ★对锁：镜像三线 ↔ FA TINY_BUY_CROWD_LINES（窗 60s=60000ms / 小额线 0.049 / 尘线 0.0029）；笔数 5 / 占比 75 与 T293 共用同一常量（改 FA 线忘改镜像=本条失败）',
        () => {
            assert.deepStrictEqual({ winMs: FP.TINY_BUY_CROWD_WIN_SEC * 1000, tiny: FP.TINY_BUY_CROWD_TINY_BNB, dust: FP.TINY_BUY_CROWD_DUST_BNB }, { winMs: LINES.windowMs, tiny: LINES.tinyBnb, dust: LINES.dustBnb });
            assert.deepStrictEqual([FP.TINY_BUY_CROWD_MIN_BUYS, FP.TINY_BUY_CROWD_MIN_SHARE_PCT], [5, 75]);
            assert.deepStrictEqual({ ...LINES }, { windowMs: 60000, dustBnb: 0.0029, tinyBnb: 0.049 });
        });
    const src = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
    check('D3 源码口径：两个函数 + 镜像常量 + onlyHits 与 buildFactorGates 接线（本臂在 tiny_buy_crowd 之后）+ 门键 / 类别 / 显式激活集 + 版本注记 + 导出',
        () => {
            assert.ok(src.includes('function lastMinBuyStatsAll(snapshot) {') && src.includes('function armDustPaddedCrowd(tf, snapshot) {'));
            assert.ok(src.includes('const TINY_BUY_CROWD_WIN_SEC = 60;') && src.includes('const TINY_BUY_CROWD_TINY_BNB = 0.049;') && src.includes('const TINY_BUY_CROWD_DUST_BNB = 0.0029;'));
            assert.ok(src.includes('...tinyBuyCrowdCode, ...dustPaddedCrowdCode, ...launchBundleDomCode, ...devUnwoundCode, ...mmHeavySellPressureCode, ...mmNotoriousHolderCode, ...mmGiantBuyBlockCode, ...mmDoubleGiantBlockCode, ...mmBigBuyerDumpingCode, ...priorBuyersGoneCode, ...mmPurePairShareCode, ...mmFastBlockPullCode, ...mmPulseLegCode, ...mmBurstThenDryCode, ...mmHolderStallCode, ...highHoldPeakDryCode, ...highHoldLongGapCode, ...mmMultiWalletBundleCode, ...highHoldChg60BandCode, ...mmExactRoundtripCode, ...mmBigBlockBuyCode, ...highHoldMean180PremiumCode, ...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'), 'onlyHits 接线');
            assert.ok(src.includes("const dustPaddedCrowd = evalArm('dust_padded_crowd', () => armDustPaddedCrowd(opts.trendFactors || null, snapshot));"), '臂调用须同时传因子表与快照');
            assert.ok(src.includes('tinyBuyCrowd, dustPaddedCrowd, launchBundleDom, devUnwound') && src.includes('mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'), 'buildFactorGates 接线');
            assert.deepStrictEqual(FP.GATE_ARM_CODES.dust_padded_crowd, ['dust_padded_crowd']);
            assert.strictEqual(FP.factorGateCategory('dust_padded_crowd'), 'participation');
            assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has('dust_padded_crowd'));
            assert.ok(FP.CHEAT_CLASS_ARM_CODES && !FP.CHEAT_CLASS_ARM_CODES.has('dust_padded_crowd'), '不进作弊类臂清单');
            assert.ok(src.includes('// FP65=T294'));
            assert.strictEqual(typeof FP.lastMinBuyStatsAll, 'function');
        });
    check('D3b 门行顺序与全集：dust_padded_crowd 紧随 tiny_buy_crowd（显式激活臂末位前）；GATE_ARM_CODES 57 门每门都有类别',
        () => {
            const r = FP.evaluateFactorPreBuy({ ticks: [{ dt: 400 }], wallets: [{}], buyDerived: {}, cheatDerived: {} }, {});
            const ids = r.gates.map((g) => g.id);
            assert.strictEqual(ids[ids.indexOf('tiny_buy_crowd') + 1], 'dust_padded_crowd');
            assert.strictEqual(ids[ids.length - (89)], 'launch_bundle_dom');
            assert.strictEqual(ids[ids.length - (88)], 'dev_unwound');
            assert.strictEqual(ids[ids.length - (87)], 'mm_heavy_sell_pressure');
            assert.strictEqual(ids[ids.length - (86)], 'mm_notorious_holder');
            assert.strictEqual(ids[ids.length - (85)], 'mm_giant_buy_block');
            assert.strictEqual(ids[ids.length - (84)], 'mm_double_giant_block');
            assert.strictEqual(ids[ids.length - (83)], 'mm_big_buyer_dumping');
            assert.strictEqual(ids[ids.length - (82)], 'prior_buyers_gone');
            assert.strictEqual(ids[ids.length - (81)], 'mm_pure_pair_share');
            assert.strictEqual(ids[ids.length - (80)], 'mm_fast_block_pull');
            assert.strictEqual(ids[ids.length - (79)], 'mm_pulse_leg');
            assert.strictEqual(ids[ids.length - (78)], 'mm_burst_then_dry');
            assert.strictEqual(ids[ids.length - (77)], 'mm_holder_stall');
            assert.strictEqual(ids[ids.length - (74)], 'mm_multi_wallet_bundle');
            assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 108);
            for (const id of Object.keys(FP.GATE_ARM_CODES)) assert.ok(FP.factorGateCategory(id), `门 ${id} 无类别`);
        });
    const srcRouter = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
    check('D4 注册表版本（T305 起钉 PT138〔T304 PT137〕；本臂落地时 PT115）+ 版本注记含 T294 + 本臂码恰出现 2 次（steady + 弱庄）',
        () => {
            assert.strictEqual(require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js')).POINT_TYPE_VERSION, 'PT323');
            assert.ok(srcRouter.includes('// PT115=T294'));
            assert.strictEqual((srcRouter.match(/'dust_padded_crowd'/g) || []).length, 2);
        });
    const srcWeb = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
    check('D5 信号页镜像：FACTOR_GATE_CATEGORY_BY_ID 含 dust_padded_crowd → participation（镜像对锁）；模板脚本版本已 bump（≥442）',
        () => {
            assert.ok(/\n\s*dust_padded_crowd:\s*'participation',/.test(srcWeb));
            const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
            const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
            assert.ok(v >= 442, `模板 ?v=${v}`);
        });
    const srcEng = fs.readFileSync(path.join(ROOT, 'src', 'trading-engine', 'core', 'AbstractTradingEngine.js'), 'utf8');
    const i0 = srcEng.indexOf('async _gateLayerEvaluate(');
    const body = srcEng.slice(i0, srcEng.indexOf('\n  }', i0));
    check('D6 ★引擎接线源码锁：统一门层把同一份快照（prebuilt: prep）与 fire 因子表（trendFactors: ctx.fireFactors）一起交给因子门——缺任一本臂即静默失效（快照缺=恒不命中、因子表缺=上一臂恒不命中）',
        () => {
            assert.ok(i0 > 0 && body.includes('prebuilt: prep,'), '缺 prebuilt: prep');
            assert.ok(body.includes('trendFactors: ctx.fireFactors,'), '缺 trendFactors: ctx.fireFactors');
        });
    check('D7 ★实时数据源依赖跨文件对锁：三 collector 对尘 tick「不喂 FA、仍入行环」由 _test_cheat_mem_pull_ticks A8（行为）+ D 段（源码）锁定；三 collector 源码里 _feedFa 的尘门早退与 _pushTickRow 咽喉入环在场',
        () => {
            const t = fs.readFileSync(path.join(ROOT, 'test', '_test_cheat_mem_pull_ticks.cjs'), 'utf8');
            assert.ok(t.includes('A8 尘 tick（< minTickBnb）不喂 FA 仍进环'), '_test_cheat_mem_pull_ticks 的 A8 尘 tick 入环行为锁被改动——本臂实时数据源依赖它');
            for (const name of ['fourmeme', 'flap', 'gang']) {
                const c = fs.readFileSync(path.join(ROOT, 'src', 'collectors', `${name}-ankr-ws-collector.js`), 'utf8');
                assert.ok(c.includes('if (!this._factorAggregator || decoded.bnbAmount < this._minTickBnb) return null;'), `${name}：_feedFa 尘门`);
                assert.ok(/this\.stats\.ticksBuffered\+\+;\s*this\._ringPush\(tickRow\);/.test(c), `${name}：_pushTickRow 咽喉入环`);
                assert.ok(c.includes('this._feedFa(decoded, tickRow, priceUsd);\n            this._pushTickRow(tickRow);'), `${name}：直推路径先喂 FA 再无条件入环`);
            }
        });
}

console.log('E. 端到端两端口径（真快照构建器 + 真 FA）');
{
    const { buildBuyPointSnapshot } = require(path.join(ROOT, 'src', 'market-analysis', 'buy-point-snapshot.js'));
    const T0 = Date.parse('2026-11-20T10:00:00.000Z');
    const FIRE = T0 + 110 * 1000;
    // heyi 0x4dd170e3…7777 买前最后 60 秒逐笔（距买点秒, 单笔 BNB，钱包序号）——取自 wss_price_ticks 全精度
    const HEYI = [
        [58, 0.0187173, 6], [54, 0.0000766764, 4], [46, 0.00759096, 2], [42.6, 0.000989971, 5], [42.3, 0.000989971, 5], [42, 0.000989971, 5],
        [41, 0.000990158, 5], [40.4, 0.000990146, 5], [40, 0.000990046, 5], [39.3, 0.0000128770, 4], [39, 0.000990048, 5],
        [10.4, 0.000990044, 5], [10, 0.000990044, 5], [9, 0.000989971, 5], [8, 0.00000279498, 4], [4, 0.395084, 3], [1, 0.00155150, 2], [0, 0.198033, 1],
    ];
    const w = (n) => '0x' + String(n).padStart(4, '0') + 'aa'.repeat(18);
    let li = 0;
    const row = (secAgo, bnb, wl, side = 'buy') => ({
        block_time: new Date(FIRE - secAgo * 1000).toISOString(), block_number: 2000 + li, log_index: 0, trade_type: side,
        trader_address: w(wl), sender_address: w(wl), bnb_amount: bnb, token_amount: 1e9 * bnb / 1e-9, price_bnb: 1e-9, price_outlier: false, tx_hash: '0xtx' + (li++), quote_token: null,
    });
    const early = [0.2150, 0.2029, 0.1973, 0.1547, 0.0983].map((b, k) => row(65, b, 10 + k)); // 买点 65 秒前的五笔大额（窗外）
    const rows = early.concat(HEYI.map(([s, b, wl]) => row(s, b, wl)));
    const meta = { address: '0xtoken', symbol: 'HEYI', name: 'heyi', platform: 'fourmeme', createdAt: new Date(T0).toISOString(), creatorAddress: null, totalSupply: 1e9 };
    const snap = buildBuyPointSnapshot(rows, meta, { anchorTickCount: rows.length });
    const st = FP.lastMinBuyStatsAll(snap);
    check('E1 ★真快照构建器保留尘 tick（buildSnapshotFromRows 不滤行）：heyi 近窗 18 笔 / 超小额 16 / 88.89% / 尘埃单 14（65 秒前五笔大额窗外）；快照里 <0.001 的买入行在场',
        () => {
            assert.deepStrictEqual(st, { n: 18, tinyN: 16, tinySharePct: 88.89, dustN: 14 });
            assert.strictEqual(snap.ticks.filter((t) => t.side === 'BUY' && t.bnb > 0 && t.bnb < 0.001).length, 13, '小于 collector 尘线的买入行须在快照里（尘埃单 14 笔里 13 笔 <0.001、1 笔 0.00155）');
        });
    const mkFa = () => { const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} }); fa.registerToken('0xtoken', { createdAtMs: T0, totalSupply: 1e9, symbol: 'HEYI', creatorAddress: null }); return fa; };
    const feed = (fa, rs) => { for (const r of rs) fa.processTick({ token_address: '0xtoken', trade_type: r.trade_type, trader_address: r.trader_address, sender_address: r.sender_address, price_bnb: r.price_bnb, price_usd: 5, bnb_amount: r.bnb_amount, token_amount: r.token_amount, block_number: r.block_number, timestamp: Date.parse(r.block_time), tx_hash: r.tx_hash, log_index: r.log_index }, {}); };
    const faLive = mkFa(); feed(faLive, rows.filter((r) => r.bnb_amount >= 0.001));   // 实时：collector _feedFa 对 < minTickBnb 的尘 tick 直接返回
    const faBt = mkFa(); feed(faBt, rows);                                             // 回放：主循环对全部行调 processTick
    const fLive = faLive.buildFactorMap('0xtoken', FIRE); const fBt = faBt.buildFactorMap('0xtoken', FIRE);
    check('E2 ★FA 两键两端口径相同（键内尘线过滤=回放≡实时）：实时只喂 ≥0.001 / 回放喂全部行 → buyCount60s=4 / tinyBuySharePct60s=50 两端一致',
        () => assert.deepStrictEqual([fLive.buyCount60s, fLive.tinyBuySharePct60s, fBt.buyCount60s, fBt.tinyBuySharePct60s], [4, 50, 4, 50]));
    check('E3 ★本臂结论两端相同：heyi 帧两端都命中（T293 两端都不命中）；读数逐键相同',
        () => {
            const a = FP.armDustPaddedCrowd(fLive, snap); const b = FP.armDustPaddedCrowd(fBt, snap);
            assert.deepStrictEqual(a, b);
            assert.deepStrictEqual([a.hit, a.baseHit, a.allN, a.tinyShareAllPct, a.dustN, a.baseBuyCount, a.baseTinySharePct], [true, false, 18, 88.89, 14, 4, 50]);
        });
    check('E4 窗下界两端口径的已知差异（知情留档）：恰在买点 60 秒前的买入 FA 键计入（ts ≥ now−60000 闭区间）、快照近窗不计入（整数秒下界 exclusive）——差 1 秒的那笔不计时两端再一致',
        () => {
            const r60 = row(60, 0.00099, 20);
            const fa = mkFa(); feed(fa, rows.concat([r60]));
            const s2 = buildBuyPointSnapshot(rows.concat([r60]), meta, { anchorTickCount: rows.length + 1 });
            const f = fa.buildFactorMap('0xtoken', FIRE);
            assert.deepStrictEqual([f.buyCount60s, f.tinyBuySharePct60s], [4, 50], '尘埃单对 FA 键两端本来就不可见');
            assert.deepStrictEqual(FP.lastMinBuyStatsAll(s2), { n: 18, tinyN: 16, tinySharePct: 88.89, dustN: 14 }, '快照近窗不计恰 60 秒前的那笔');
            const r59 = row(59, 0.02, 21);
            const fa2 = mkFa(); feed(fa2, rows.concat([r59]));
            const s3 = buildBuyPointSnapshot(rows.concat([r59]), meta, { anchorTickCount: rows.length + 1 });
            assert.deepStrictEqual([fa2.buildFactorMap('0xtoken', FIRE).buyCount60s, FP.lastMinBuyStatsAll(s3).n], [5, 19]);
        });
}

console.log(`\n最后一分钟买入多为超小额·靠尘埃单凑够臂单测：${passed} 通过，${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
