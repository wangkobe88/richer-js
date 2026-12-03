/**
 * four.meme ERC20 quote 盘存量 tick 回填（2026-12-03 44 BNCB→44 BNB 案）。
 *
 * 只动 wss_price_ticks 里 platform='fourmeme' 且 quote≠0 的行：原落库把 quote 币金额
 * 当 BNB 存（虚标值在数值上=quote 币单位），乘 quote→BNB 汇率即得正确 BNB 值。
 *
 * 用法（182 跑，缺省 dry-run）：
 *   node scripts/backfill-fourmeme-quote-ticks.cjs            # dry-run 打表
 *   node scripts/backfill-fourmeme-quote-ticks.cjs --commit   # 备份 + 落库
 *
 * 回滚：UPDATE wss_price_ticks SET price_bnb=price_bnb/rate, bnb_amount=bnb_amount/rate,
 *       price_usd=price_bnb*rate*bnbUsd, quote_token=null WHERE token_address=<token>。
 * 备份文件 logs/fourmeme-quote-backfill-<ts>.json 存 (token, quote, rate, bnbUsd, tickCount)。
 *
 * 汇率近似精度：USDT 盘（0x55d3…）精确（稳定币）；BNCB 等用链上当前汇率近似（历史
 * quote→BNB 汇率无存档）。rate 不可得（三级源+多跳全 miss）的 token 完全跳过并记录。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ZERO = '0x0000000000000000000000000000000000000000';

function makeLogger() {
    return {
        info: (_, __, m) => console.log(m),
        warn: (_, __, m) => console.warn(m),
        error: (_, __, m) => console.error(m),
        debug: () => {},
    };
}

async function fetchDistinctTokens(db) {
    const tokens = new Set();
    let lastId = 0;
    let scanned = 0;
    while (true) {
        // 锚定无序形状（红线 11）：platform 等值 + id > 锚 + 无序 limit，不 ORDER BY id
        // （低选择性 platform + ORDER BY id = planner 全段 sort 超时；无序走 id 主键索引天然升序）
        const { data, error } = await db.from('wss_price_ticks')
            .select('id, token_address')
            .eq('platform', 'fourmeme')
            .gt('id', lastId)
            .limit(5000);
        if (error) throw new Error(`拉取 fourmeme token 失败: ${error.message}`);
        if (!data || data.length === 0) break;
        for (const r of data) {
            tokens.add(String(r.token_address).toLowerCase());
            lastId = r.id;
        }
        scanned += data.length;
        process.stdout.write(`\r已扫 ${scanned} 行，distinct token=${tokens.size}      `);
    }
    process.stdout.write('\n');
    return tokens;
}

async function countTicks(db, token) {
    const { count, error } = await db.from('wss_price_ticks')
        .select('id', { count: 'exact', head: true })
        .eq('platform', 'fourmeme')
        .eq('token_address', token);
    if (error) throw new Error(`count 失败 token=${token}: ${error.message}`);
    return count ?? 0;
}

async function backfillToken(db, token, quote, rate, bnbUsd) {
    // 分页拉取该 token 的 ticks，JS 算新值，按 (tx_hash, log_index) 唯一键批量 upsert
    let lastId = 0;
    let updated = 0;
    while (true) {
        const { data, error } = await db.from('wss_price_ticks')
            .select('id, tx_hash, log_index, price_bnb, bnb_amount, price_usd')
            .eq('platform', 'fourmeme')
            .eq('token_address', token)
            .gt('id', lastId)
            .order('id', { ascending: true })
            .limit(1000);
        if (error) throw new Error(`拉取 tick 失败 token=${token}: ${error.message}`);
        if (!data || data.length === 0) break;
        const rows = [];
        for (const r of data) {
            lastId = r.id;
            const oldPriceBnb = r.price_bnb;
            const oldBnbAmount = r.bnb_amount;
            if (oldPriceBnb == null && oldBnbAmount == null) continue; // 无金额行跳过
            // 不传 id（identity 列，upsert 显式 id 报 non-DEFAULT）；用 (tx_hash, log_index) 唯一键定位
            const row = { tx_hash: r.tx_hash, log_index: r.log_index, quote_token: quote };
            if (oldPriceBnb != null) {
                row.price_bnb = oldPriceBnb * rate;
                row.price_usd = oldPriceBnb * rate * bnbUsd;
            }
            if (oldBnbAmount != null) row.bnb_amount = oldBnbAmount * rate;
            rows.push(row);
        }
        if (rows.length > 0) {
            const { error: upErr } = await db.from('wss_price_ticks').upsert(rows, { onConflict: 'tx_hash,log_index' });
            if (upErr) throw new Error(`upsert 失败 token=${token}: ${upErr.message}`);
            updated += rows.length;
        }
        if (data.length < 1000) break;
    }
    return updated;
}

(async () => {
    const commit = process.argv.includes('--commit');
    const resumeIdx = process.argv.indexOf('--resume');
    const resumePath = resumeIdx !== -1 ? process.argv[resumeIdx + 1] : null;

    const { dbManager } = require('../src/services/dbManager');
    const db = dbManager.getClient();

    let bnbUsd;
    let plan;   // { token, quote, rate, tickCount }
    let skipped; // { token, quote, reason }

    if (resumePath) {
        // --resume：从备份读 plan（跳过扫描 distinct + 逐 token 查 quote/rate 的 20 分钟）
        const backup = JSON.parse(fs.readFileSync(resumePath, 'utf8'));
        bnbUsd = backup.bnbUsd;
        plan = backup.plan;
        skipped = backup.skipped || [];
        console.log(`--resume ${resumePath}: plan=${plan.length} skipped=${skipped.length} bnbUsd=${bnbUsd}`);
    } else {
        const { FourMemeAnkrWsCollector } = require('../src/collectors/fourmeme-ankr-ws-collector.js');
        const collector = new FourMemeAnkrWsCollector({ fourmemeWs: {} }, makeLogger(), null, null, {}, null);
        await collector._fetchBnbUsd();
        bnbUsd = collector._bnbUsd;
        console.log(`bnbUsd = ${bnbUsd}${bnbUsd <= 0 ? '（未就绪，price_usd 回填将跳过）' : ''}`);

        const tokens = await fetchDistinctTokens(db);
        console.log(`fourmeme distinct token 共 ${tokens.size} 个`);

        plan = [];
        skipped = [];
        for (const token of tokens) {
            const quote = await collector._getTokenQuote(token);
            if (quote == null) { skipped.push({ token, quote: null, reason: '盘型查询失败' }); continue; }
            if (quote === ZERO) continue; // BNB 盘
            const conv = await collector._getQuoteConversion(quote);
            if (!conv) { skipped.push({ token, quote, reason: '汇率不可得（三级源+多跳全 miss）' }); continue; }
            const tickCount = await countTicks(db, token);
            plan.push({ token, quote, rate: conv.rate, tickCount });
        }

        console.log(`\n回填计划：quote 盘 token ${plan.length} 个 / 跳过 ${skipped.length} 个`);
        let totalTicks = 0;
        for (const p of plan) {
            totalTicks += p.tickCount;
            console.log(`  ${p.token}  quote=${p.quote}  rate=${p.rate}  ticks=${p.tickCount}`);
        }
        for (const s of skipped) {
            console.log(`  [跳过] ${s.token}  quote=${s.quote}  原因=${s.reason}`);
        }
        console.log(`\n合计回填 tick ${totalTicks} 行`);
    }

    if (!commit) {
        console.log('[dry-run] 未落库；加 --commit 执行');
        return;
    }

    if (!resumePath) {
        // 备份回填计划（回滚按 rate 反向）
        const backupPath = path.join('logs', `fourmeme-quote-backfill-${Date.now()}.json`);
        fs.mkdirSync('logs', { recursive: true });
        fs.writeFileSync(backupPath, JSON.stringify({ bnbUsd, plan, skipped, at: new Date().toISOString() }, null, 2));
        console.log(`备份写入 ${backupPath}`);
    }

    let grand = 0;
    for (const p of plan) {
        const n = await backfillToken(db, p.token, p.quote, p.rate, bnbUsd);
        grand += n;
        console.log(`  ✅ ${p.token} 回填 ${n} 行`);
    }
    console.log(`\n完成：共回填 ${grand} 行`);
})().catch((e) => {
    console.error(e);
    process.exit(1);
});
