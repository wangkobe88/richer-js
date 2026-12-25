#!/usr/bin/env node
// M0 盘点：从 JS 现役注册表提取全量 pointType / 判据 / 臂 / 因子键 / 测试映射 / 路由清单。
// 只读、零 DB 零网络；输出到 docs/rust-migration/*.json。
// 用法：node scripts/rust-parity/extract-matrix.cjs
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, 'docs', 'rust-migration');
fs.mkdirSync(OUT, { recursive: true });

function gitHead() {
    try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT }).toString().trim(); } catch { return null; }
}

async function main() {
    const p = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
    const s = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
    const fp = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
    const fr = require(path.join(ROOT, 'src/market-analysis/factor-responders.js'));
    const mm = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));
    const mr = require(path.join(ROOT, 'src/market-analysis/module-registry.js'));
    const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
    const fa = new FA({});
    const factorKeys = [...fa.getFactorKeys()].sort();

    const pointTypes = p.POINT_TYPES.map((x) => ({
        id: x.id, active: !!x.active, label: x.label || null,
        condition: x.condition || null, policy: x.policy || null,
    }));
    const sellPointTypes = s.SELL_POINT_TYPES.map((x) => ({
        id: x.id, active: !!x.active, label: x.label || null, note: x.note || null, policy: x.policy || null,
    }));
    const armCodes = Object.keys(fp.GATE_ARM_CODES || {}).sort();
    const policyArms = new Set();
    for (const x of p.POINT_TYPES) {
        const pol = x.policy || {};
        for (const k of ['factorCheckArmActivate', 'factorCheckArmExempt']) {
            const v = pol[k];
            if (Array.isArray(v)) for (const a of v) policyArms.add(String(a));
            else if (v && typeof v === 'object') for (const a of Object.keys(v)) policyArms.add(a);
        }
    }
    const missingPolicyArms = [...policyArms].filter((a) => !armCodes.includes(a)).sort();
    const matrix = {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        baselineCommit: gitHead(),
        policy: '用户裁定：全部 pointType / 判据 / 臂（含 active:false、试验中、留档）完整迁移，不因当前停用裁剪代码；激活只能是注册表/实验 config 数据切换',
        versions: {
            POINT_TYPE_VERSION: p.POINT_TYPE_VERSION,
            SELL_POINT_TYPE_VERSION: s.SELL_POINT_TYPE_VERSION,
            FACTOR_PREBUY_VERSION: fp.FACTOR_PREBUY_VERSION,
            CHEAT_FACTOR_VERSION: fr.CHEAT_FACTOR_VERSION,
            ACT_FRONT_FACTOR_VERSION: fr.ACT_FRONT_FACTOR_VERSION,
            BUY_POINT_FACTOR_VERSION: fr.BUY_POINT_FACTOR_VERSION,
            moduleVersions: mr.listModuleVersions(),
        },
        pointTypes,
        sellPointTypes,
        sellPolicyValueDomain: s.SELL_POLICY_VALUE_DOMAIN,
        sellCapLines: s.SELL_CAP_LINES,
        stallQuietHoldDefaults: s.STALL_QUIET_HOLD_DEFAULTS,
        activityHoldDefaults: s.ACTIVITY_HOLD_DEFAULTS,
        marketMakerBuyTypes: [...mm.MARKET_MAKER_BUY_TYPES],
        gateArms: {
            count: armCodes.length,
            codes: armCodes,
            policyReferencedCount: policyArms.size,
            policyMissingFromGateArms: missingPolicyArms,
        },
        factorKeys: { count: factorKeys.length, keys: factorKeys },
        activeCounts: {
            pointTypesTotal: pointTypes.length,
            pointTypesActive: pointTypes.filter((x) => x.active).length,
            pointTypesInactive: pointTypes.filter((x) => !x.active).length,
            sellPointTypesTotal: sellPointTypes.length,
            sellPointTypesActive: sellPointTypes.filter((x) => x.active).length,
        },
    };
    fs.writeFileSync(path.join(OUT, 'pointtype-arm-matrix.json'), JSON.stringify(matrix, null, 1) + '\n');

    // 路由清单（Express web-server + routes）
    const routeItems = [];
    const parseRoutes = (file, prefix) => {
        const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
        const re = /(?:app|router)\.(get|post|put|delete|patch|use)\(\s*'([^']+)'/g;
        let m;
        while ((m = re.exec(src))) {
            routeItems.push({ file, prefix, method: m[1].toUpperCase(), path: m[2] });
        }
    };
    parseRoutes('src/web-server.js', '/');
    for (const f of fs.readdirSync(path.join(ROOT, 'src/web/routes')).sort()) {
        if (!f.endsWith('.js')) continue;
        const mount = {
            'narrative.routes.js': '/api/narrative', 'strategy-library.routes.js': '/api/strategy-library',
            'case-collections.routes.js': '/api/case-collections', 'news.routes.js': '/api/news',
            'executors.routes.js': '/api/executors', 'api-status.routes.js': '/api/api-status',
            'manual-trades.routes.js': '/api', 'experiment-hourly-stats.routes.js': '/api',
        }[f] || '/api';
        parseRoutes(path.join('src/web/routes', f), mount);
    }
    const routeMatrix = {
        schemaVersion: 1, generatedAt: new Date().toISOString(), baselineCommit: gitHead(),
        note: 'M0 提取全量路由；Gate 0 active-surface 审定哪些路由随停用服务不迁（如叙事/新闻）',
        routes: routeItems,
    };
    fs.writeFileSync(path.join(OUT, 'route-matrix.json'), JSON.stringify(routeMatrix, null, 1) + '\n');

    // 测试映射（cleanup phase 2 后：test/ 保留少数 + legacy/js/test/ 归档旧 JS 单测；两份都扫保持全量映射）
    const testDirs = [
      { dir: path.join(ROOT, 'test'), rel: 'test' },
      { dir: path.join(ROOT, 'legacy', 'js', 'test'), rel: 'legacy/js/test' },
    ];
    const testEntries = [];
    for (const { dir, rel } of testDirs) {
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir).filter((x) => /^_test_.*\.cjs$/.test(x))) {
        testEntries.push({ f, file: `${rel}/${f}` });
      }
    }
    testEntries.sort((a, b) => a.f.localeCompare(b.f));
    const tests = testEntries.map((e) => e.f);
    const fileOfTest = new Map(testEntries.map((e) => [e.f, e.file]));
    const EXCLUDED_RE = /^(?:account_corpus_invalidation|account_recheck_engine|account_route_tweet_corpus|angle_timing_override|ave_social_fetcher|background_insufficient_gate|bluechip_dedup_gate|borrowed_bluechip_corpus_gate|brand_hijack_pun_exemption|cashtag_w_route|china_politics_gate|community_name_exemption|corpus_gate|corpus_lag_factor|corpus_ready_prefetch|data_fetch_failed_rating|emotional_impact_carrier|empty_content_img_exempt|entity_event_mismatch|event_trivial_gate|image_carrier_nature|image_depicts_exempt|image_name_text_gate|instagram_pipeline|ipfs_race|isproject_coin_aggregator_urls|isproject_coin_url_not_ca_hit|issuer_ca_detection|issuer_ca_expired_exempt|issuer_selflaunch_account_route|jev_|knowledge_|gang_|gmgn_prebuy|gmgn_entry_check|gmgn_wallet_stats|account_health_monitor|online_profile|narrative|twitter|tweet|news_)/;
    const CRATE_HINTS = [
        ['richer-backtest', /backtest|replay_yield|block_clock|tick_cache|write_buffer|experiment_stats|round_pnl|exp_cleanup/],
        ['richer-collector', /collector|wss_|sender_resolver|router_events|flap_|fourmeme_(quote|actual_received|fa_factors)|external_market|external_trailing|token_create_backfill|quote_conversion|tax_guard|minout/],
        ['richer-strategy', /condition|strategy|leg_|gate_layer|sell_gate|factor_sell|sell_debounce|sell_point|point_type|point_types|clone_experiment|buy_phase|entry_premise|corrective|reentry|first_block_exit|premise/],
        ['richer-analysis', /factor_prebuy|factor_responders|cheat_|buy_point|fp_arm|fp_retry|tpa_|act_|market_maker|mm_|high_hold|hhr_|hmct_|epr_|quiet_hold|famous_|crash_form|dev_unwound|dust_padded|tiny_buy|bundle_|launch_bundle|stall|burst_cooldown|profit_lock|profit_lock|entry_small|holder_concentration|holders|holder_|tick_?anchor|slam|premise_fail|activity|opening|launch_price|current_vs|circ_denominator|creator_reserve|early_|trades|signal_gate|card_position|max10s|bought_by|gate_/],
        ['richer-fa', /fa_|fourmeme_fa|famous_share|famous_behavior|famous_group|holder_series|anchor_tick|first_block_buy|flex_fall|uptrend|bundle_cluster|activity_window|famous_behavior|famous_copy|copy_wallet|famous_pit|hmct|hhr_price|epr_absorption/],
        ['richer-engine', /engine|live_|buy_circuit|gas_dynamic|fast_nonce|approve_max|card_position|max_position|manual|sell_|position|execution|latency|tx_seen|receipt|external_cache|finalize|restart|balance|holdings_replay/],
        ['richer-web', /routes|service|api_status|case_collections|case_routes|experiment_hourly|signals_window|famous_group_tooltip|signals_leg/],
        ['richer-collector', /embedded_collector|sender_resolver|wss_event_writer|token_create/],
    ];
    const testMatrix = {
        schemaVersion: 1, generatedAt: new Date().toISOString(), baselineCommit: gitHead(),
        note: 'M0 初分类（status=excluded-candidate 仅按停用服务名启发式标出，须 Gate 0 审定；其余 pending-triage）。M1+ 每条须落到：rust-unit / parity-fixture / web-static-only / excluded-approved',
        counts: { total: tests.length },
        tests: tests.map((f) => {
            const name = f.replace(/^_test_/, '').replace(/\.cjs$/, '');
            if (name === 'rust_parity_compare') {
                return { file: fileOfTest.get(f) || `test/${f}`, name, status: 'parity-tool', suggestedCrate: 'scripts/rust-parity', rustEquivalent: 'richer-core compare tests', parityFixture: null, owner: null };
            }
            const excluded = EXCLUDED_RE.test(name);
            let hint = null;
            if (!excluded) for (const [crate, re] of CRATE_HINTS) if (re.test(name)) { hint = crate; break; }
            return {
                file: fileOfTest.get(f) || `test/${f}`, name,
                status: excluded ? 'excluded-candidate' : 'pending-triage',
                suggestedCrate: excluded ? null : (hint || 'richer-analysis'),
                rustEquivalent: null, parityFixture: null, owner: null,
            };
        }),
    };
    testMatrix.counts.excludedCandidate = testMatrix.tests.filter((t) => t.status === 'excluded-candidate').length;
    testMatrix.counts.pendingTriage = testMatrix.tests.filter((t) => t.status === 'pending-triage').length;
    testMatrix.counts.parityTool = testMatrix.tests.filter((t) => t.status === 'parity-tool').length;
    fs.writeFileSync(path.join(OUT, 'test-matrix.json'), JSON.stringify(testMatrix, null, 1) + '\n');

    console.log(`pointtype-arm-matrix: pointTypes ${matrix.activeCounts.pointTypesTotal} (active ${matrix.activeCounts.pointTypesActive}/inactive ${matrix.activeCounts.pointTypesInactive}), sellPointTypes ${matrix.activeCounts.sellPointTypesTotal}, gateArms ${armCodes.length}, factorKeys ${factorKeys.length}, policyMissingFromGateArms ${missingPolicyArms.length}`);
    console.log(`routes: ${routeItems.length}; tests: ${tests.length} (excluded-candidate ${testMatrix.counts.excludedCandidate}, pending ${testMatrix.counts.pendingTriage})`);
    console.log(`written to ${path.relative(ROOT, OUT)}/`);
}

main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
