#!/usr/bin/env node
// 策略库清理工具（2026-12-17）：审计 / 留档 / 干跑 / 执行 / 独立回读
// 用法：
//   node scripts/tmp-sl-cleanup.cjs --audit
//   node scripts/tmp-sl-cleanup.cjs --archive logs/sl-cleanup-20261217 [--except name1,name2]
//   node scripts/tmp-sl-cleanup.cjs --dry-run --archive-dir logs/sl-cleanup-20261217
//   node scripts/tmp-sl-cleanup.cjs --commit --archive-dir logs/sl-cleanup-20261217 --expect N
//   node scripts/tmp-sl-cleanup.cjs --verify --archive-dir logs/sl-cleanup-20261217
//
// 口径（沿用 12-01 / 12-07 用户裁定）：当前 experiments 表无任何 config.strategyId 引用 = 零引用；
// 主包 trading-standard-v1 永不删；--except 可额外保留若干包名（连带其引用零确认）。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');

const MAIN_PACK_NAME = 'trading-standard-v1';

function arg(name, def) {
    const i = process.argv.indexOf(`--${name}`);
    if (i < 0) return def;
    const v = process.argv[i + 1];
    return (v === undefined || v.startsWith('--')) ? true : v;
}
function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }

async function fetchAll(table, select, orderCol) {
    const db = dbManager.getClient();
    const out = [];
    const PAGE = 200;
    for (let from = 0; ; from += PAGE) {
        let q = db.from(table).select(select).range(from, from + PAGE - 1);
        if (orderCol) q = q.order(orderCol, { ascending: true });
        const { data, error } = await q;
        if (error) throw new Error(`${table} 查询失败: ${error.message}`);
        out.push(...(data || []));
        if (!data || data.length < PAGE) break;
    }
    return out;
}

async function snapshot() {
    const packs = await fetchAll('strategy_library', 'id, name, description, definition, version, created_at, updated_at', 'created_at');
    const exps = await fetchAll('experiments', 'id, experiment_name, status, trading_mode, config', 'created_at');
    const byPack = new Map();
    for (const e of exps) {
        const sid = e.config?.strategyId;
        if (typeof sid === 'string' && sid) {
            if (!byPack.has(sid)) byPack.set(sid, []);
            byPack.get(sid).push(e);
        }
    }
    return { packs, exps, byPack };
}

function parseExcept() {
    const ex = arg('except', '');
    return typeof ex === 'string' && ex ? ex.split(',').map(s => s.trim()).filter(Boolean) : [];
}

(async () => {
    const mode = ['audit', 'archive', 'dry-run', 'commit', 'verify'].find(m => arg(m, false));
    if (!mode) { console.error('usage: --audit | --archive <dir> | --dry-run --archive-dir <dir> | --commit --archive-dir <dir> --expect N | --verify --archive-dir <dir>'); process.exit(1); }

    if (mode === 'audit') {
        const { packs, exps, byPack } = await snapshot();
        console.log(`策略库条目 ${packs.length} 个；实验总行数 ${exps.length}；引用了策略包的实验 ${exps.filter(e => e.config?.strategyId).length} 个`);
        const used = packs.filter(p => (byPack.get(p.id) || []).length > 0);
        const unused = packs.filter(p => !(byPack.get(p.id) || []).length);
        console.log(`\n== 在用（${used.length}）==`);
        for (const p of used) console.log(`${p.id.slice(0, 8)} v${p.version} 引用 ${byPack.get(p.id).length} ${p.name}`);
        console.log(`\n== 零引用（${unused.length}）==`);
        for (const p of unused) console.log(`${p.id.slice(0, 8)} v${p.version} 建于 ${p.created_at?.slice(0, 16)} ${p.name}`);
        return;
    }

    if (mode === 'archive') {
        const dir = arg('archive', '');
        if (typeof dir !== 'string' || !dir) { console.error('--archive <dir> 必填'); process.exit(1); }
        const except = new Set(parseExcept());
        const { packs, exps, byPack } = await snapshot();
        const candidates = packs.filter(p => p.name !== MAIN_PACK_NAME && !except.has(p.name) && !(byPack.get(p.id) || []).length);
        const kept = packs.filter(p => !candidates.includes(p));
        // 安全断言：候选全部零引用、不含主包、不含 --except
        for (const c of candidates) {
            if (c.name === MAIN_PACK_NAME) throw new Error(`安全断言失败：候选含主包 ${c.name}`);
            if (except.has(c.name)) throw new Error(`安全断言失败：候选含保留包 ${c.name}`);
            if ((byPack.get(c.id) || []).length) throw new Error(`安全断言失败：候选被引用 ${c.name}`);
        }
        fs.mkdirSync(dir, { recursive: true });
        const payload = {
            archivedAt: new Date().toISOString(),
            mainPack: MAIN_PACK_NAME,
            kept: kept.map(p => ({ id: p.id, name: p.name, version: p.version })),
            packs: candidates,
        };
        const text = JSON.stringify(payload, null, 2);
        const file = path.join(dir, 'packs-archive.json');
        fs.writeFileSync(file, text);
        const digest = sha256(text);
        fs.writeFileSync(path.join(dir, 'packs-archive.sha256'), `${digest}  packs-archive.json\n`);
        console.log(`已留档 ${candidates.length} 条 → ${file}（sha256 ${digest.slice(0, 16)}…，${text.length} 字节）`);
        console.log(`保留 ${kept.length} 条：${kept.map(k => k.name).join(', ')}`);
        console.log('\n将删除：');
        for (const c of candidates) console.log(`  ${c.id}  v${c.version}  ${c.name}`);
        return;
    }

    const dir = arg('archive-dir', '');
    if (typeof dir !== 'string' || !dir) { console.error('--archive-dir <dir> 必填'); process.exit(1); }
    const arcFile = path.join(dir, 'packs-archive.json');
    const arcText = fs.readFileSync(arcFile, 'utf8');
    const arc = JSON.parse(arcText);
    const arcIds = arc.packs.map(p => p.id);
    const arcIdSet = new Set(arcIds);

    if (mode === 'dry-run') {
        const { packs, exps, byPack } = await snapshot();
        const packById = new Map(packs.map(p => [p.id, p]));
        const cand = arcIds.filter(id => packById.has(id));
        console.log(`留档 ${arcIds.length} 条，当前库中仍存在 ${cand.length} 条；当前库共 ${packs.length} 条`);
        console.log(`主包 ${MAIN_PACK_NAME} 在库:`, packs.some(p => p.name === MAIN_PACK_NAME));
        let conflict = 0;
        for (const id of cand) {
            const p = packById.get(id);
            const refs = byPack.get(id) || [];
            if (refs.length) { console.log(`  ⚠仍被引用 ${p.name} ← ${refs.map(e => e.experiment_name).join(', ')}`); conflict++; }
        }
        const notInArc = packs.filter(p => !arcIdSet.has(p.id)).map(p => p.name);
        console.log(`不在留档集（保留）: ${notInArc.join(', ')}`);
        console.log(`干跑结论: 将删 ${cand.length} 条，冲突 ${conflict} 条，库内残留 ${packs.length - cand.length} 条`);
        if (conflict) process.exit(2);
        return;
    }

    if (mode === 'commit') {
        const expect = Number(arg('expect', NaN));
        if (!Number.isInteger(expect) || expect <= 0) { console.error('--expect N 必填'); process.exit(1); }
        const { packs, exps, byPack } = await snapshot();
        const packById = new Map(packs.map(p => [p.id, p]));
        // 动手前重新核对引用：候选必须仍零引用且不含主包
        const cand = arcIds.filter(id => packById.has(id));
        if (cand.length !== expect) { console.error(`❌ 候选数 ${cand.length} ≠ --expect ${expect}（留档 ${arcIds.length}，库中缺失 ${arcIds.length - cand.length}）`); process.exit(1); }
        for (const id of cand) {
            const p = packById.get(id);
            if (p.name === MAIN_PACK_NAME) { console.error(`❌ 候选含主包`); process.exit(1); }
            const refs = byPack.get(id) || [];
            if (refs.length) { console.error(`❌ ${p.name} 仍被 ${refs.length} 个实验引用`); process.exit(1); }
        }
        const db = dbManager.getClient();
        for (const id of cand) {
            const { error } = await db.from('strategy_library').delete().eq('id', id);
            if (error) { console.error(`❌ 删除失败 ${id}: ${error.message}`); process.exit(1); }
        }
        // 回读
        const after = await fetchAll('strategy_library', 'id, name, version', 'created_at');
        const leftCand = after.filter(p => arcIdSet.has(p.id));
        console.log(`已删除 ${cand.length} 条；残留候选 ${leftCand.length}；库内剩 ${after.length} 条：`);
        for (const p of after) console.log(`  ${p.id.slice(0, 8)} v${p.version} ${p.name}`);
        if (leftCand.length) process.exit(1);
        return;
    }

    if (mode === 'verify') {
        const { packs, exps, byPack } = await snapshot();
        const remainingIds = packs.map(p => p.id);
        const dangling = exps.filter(e => e.config?.strategyId && !remainingIds.includes(e.config.strategyId));
        const leftCand = packs.filter(p => arcIdSet.has(p.id));
        const main = packs.find(p => p.name === MAIN_PACK_NAME);
        const arcMain = arc.kept.find(k => k.name === MAIN_PACK_NAME);
        console.log(`当前库 ${packs.length} 条；残留候选 ${leftCand.length}；悬空引用实验 ${dangling.length}`);
        console.log(`主包: ${main ? `v${main.version} id=${main.id}` : '缺失'}${arcMain ? `（留档时 v${arcMain.version}）` : ''}`);
        // 保留项逐条对账（id / name / version）
        let diff = 0;
        for (const k of arc.kept) {
            const cur = packs.find(p => p.id === k.id);
            if (!cur) { console.log(`  ⚠保留项缺失: ${k.name}`); diff++; continue; }
            if (cur.name !== k.name || cur.version !== k.version) { console.log(`  ⚠保留项漂移: ${k.name} v${k.version}→v${cur.version}`); diff++; }
        }
        // 留档 md5 校验
        const digest = sha256(arcText);
        const recorded = fs.readFileSync(path.join(dir, 'packs-archive.sha256'), 'utf8').split(/\s+/)[0];
        console.log(`留档 sha256 自洽: ${digest === recorded}（${digest.slice(0, 16)}…）`);
        console.log(dangling.length === 0 && leftCand.length === 0 && main && digest === recorded ? '✅ 核对通过' : `❌ 核对未过（diff=${diff}）`);
        if (dangling.length || leftCand.length || !main || digest !== recorded) process.exit(1);
    }
})().catch(e => { console.error('❌', e.message); process.exit(1); });
