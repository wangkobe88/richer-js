//! Roster pure functions (M3-T13 daily tools):
//! - `build-clusters-from-pairs.js` → [`build_clusters_from_pairs`] (`scripts/build-sybil-clusters.cjs`)
//! - `sybil-roster-utils.cjs` → [`semantic_roster_key`], [`with_stable_generated_at`],
//!   [`diff_rosters`], [`check_sanity_gate`]
//! - `copy-roster-build.js` → [`build_roster`] (`scripts/scan-copy-trade-clusters.cjs`)
//! - sybil audit clusters builder [`build_sybil_out_clusters`]
//!
//! Zero DB / network / clock.

use std::collections::{HashMap, HashSet};

use richer_strategy::JsVal;

use crate::jsutil::{
    is_object_like, js_add, js_gte, js_gt, js_lt, js_lte, prop, spread_js_obj, strict_eq, to_num,
};

fn js_str_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

fn as_array(v: &JsVal) -> Vec<JsVal> {
    match v {
        JsVal::Array(a) => (**a).clone(),
        _ => Vec::new(),
    }
}

// ───────────────────────────── sybil clusters ─────────────────────────────

#[derive(Debug, Clone)]
pub struct SybilOpts {
    pub edge_mode: String,
    pub co_thr: f64,
    pub ratio: f64,
    pub and_ratio: f64,
    pub min_size: f64,
    pub tier2_co: f64,
    pub tier2_ratio: f64,
    pub tier2_and_ratio: f64,
    pub dist_tokens: f64,
}

impl Default for SybilOpts {
    fn default() -> Self {
        SybilOpts {
            edge_mode: "and".to_string(),
            co_thr: 50.0,
            ratio: 0.5,
            and_ratio: 0.7,
            min_size: 3.0,
            tier2_co: 20.0,
            tier2_ratio: 0.85,
            tier2_and_ratio: 0.85,
            dist_tokens: 50.0,
        }
    }
}

#[derive(Debug, Clone)]
pub struct SybilClusters {
    pub clusters: Vec<Vec<String>>,
    pub distributors: Vec<String>,
    pub tier1_edges: usize,
    pub tier2_edges: usize,
    pub union: Vec<String>,
}

impl SybilClusters {
    pub fn to_jsval(&self) -> JsVal {
        JsVal::object_pairs([
            (
                "clusters",
                JsVal::array(
                    self.clusters
                        .iter()
                        .map(|c| JsVal::array(c.iter().map(|w| JsVal::str(w.clone())).collect()))
                        .collect(),
                ),
            ),
            (
                "distributors",
                JsVal::array(self.distributors.iter().map(|w| JsVal::str(w.clone())).collect()),
            ),
            ("tier1Edges", JsVal::Number(self.tier1_edges as f64)),
            ("tier2Edges", JsVal::Number(self.tier2_edges as f64)),
            (
                "union",
                JsVal::array(self.union.iter().map(|w| JsVal::str(w.clone())).collect()),
            ),
        ])
    }
}

fn num_or_zero(v: &JsVal) -> f64 {
    let x = to_num(v);
    if x.is_nan() {
        0.0
    } else {
        x
    }
}

/// `buildClustersFromPairs(pairsArr, walletsStat, opts)`.
pub fn build_clusters_from_pairs(
    pairs_arr: &[JsVal],
    wallets_stat: Option<&JsVal>,
    opts: &SybilOpts,
) -> SybilClusters {
    let use_and = opts.edge_mode != "or";
    // Ordered adjacency (Map<wallet, Set<neighbor>>): insertion order preserved.
    let mut adj_order: Vec<String> = Vec::new();
    let mut adj_idx: HashMap<String, usize> = HashMap::new();
    let mut adj_nbrs: Vec<Vec<String>> = Vec::new();
    let mut adj_sets: Vec<HashSet<String>> = Vec::new();
    let mut add_edge = |a: &str, b: &str| {
        let ia = match adj_idx.get(a) {
            Some(&i) => i,
            None => {
                let i = adj_order.len();
                adj_order.push(a.to_string());
                adj_idx.insert(a.to_string(), i);
                adj_nbrs.push(Vec::new());
                adj_sets.push(HashSet::new());
                i
            }
        };
        let ib = match adj_idx.get(b) {
            Some(&i) => i,
            None => {
                let i = adj_order.len();
                adj_order.push(b.to_string());
                adj_idx.insert(b.to_string(), i);
                adj_nbrs.push(Vec::new());
                adj_sets.push(HashSet::new());
                i
            }
        };
        if adj_sets[ia].insert(b.to_string()) {
            adj_nbrs[ia].push(b.to_string());
        }
        if adj_sets[ib].insert(a.to_string()) {
            adj_nbrs[ib].push(a.to_string());
        }
    };
    let mut tier1_edges = 0usize;
    let mut tier2_edges = 0usize;
    for p in pairs_arr {
        let co = num_or_zero(&prop(p, "co"));
        if co < opts.tier2_co {
            continue;
        }
        let ss_r = if co > 0.0 {
            num_or_zero(&prop(p, "sellSync")) / co
        } else {
            0.0
        };
        let ev_r = if co > 0.0 {
            num_or_zero(&prop(p, "even")) / co
        } else {
            0.0
        };
        let k_v = prop(p, "k");
        let k = if k_v.js_truthy() {
            k_v.js_to_string()
        } else {
            String::new()
        };
        let mut parts = k.split('|');
        let a = parts.next().unwrap_or("");
        let b = parts.next().unwrap_or("");
        if a.is_empty() || b.is_empty() {
            continue;
        }
        let tier1 = if co >= opts.co_thr {
            if use_and {
                ss_r >= opts.and_ratio && ev_r >= opts.and_ratio
            } else {
                ss_r >= opts.ratio || ev_r >= opts.ratio
            }
        } else {
            false
        };
        let tier2 = if use_and {
            ss_r >= opts.tier2_and_ratio && ev_r >= opts.tier2_and_ratio
        } else {
            ss_r >= opts.tier2_ratio || ev_r >= opts.tier2_ratio
        };
        if tier1 {
            add_edge(a, b);
            tier1_edges += 1;
        } else if tier2 {
            add_edge(a, b);
            tier2_edges += 1;
        }
    }
    // connected components (DFS with stack pop; adjacency insertion order)
    let mut seen: HashSet<String> = HashSet::new();
    let mut clusters: Vec<Vec<String>> = Vec::new();
    for start in adj_order.iter() {
        if seen.contains(start) {
            continue;
        }
        let mut stack = vec![start.clone()];
        seen.insert(start.clone());
        let mut comp: Vec<String> = Vec::new();
        while let Some(n) = stack.pop() {
            comp.push(n.clone());
            if let Some(&ni) = adj_idx.get(&n) {
                for m in adj_nbrs[ni].iter() {
                    if !seen.contains(m) {
                        seen.insert(m.clone());
                        stack.push(m.clone());
                    }
                }
            }
        }
        if (comp.len() as f64) >= opts.min_size {
            comp.sort_by(|a, b| js_str_cmp(a, b));
            clusters.push(comp);
        }
    }
    clusters.sort_by(|a, b| {
        let c = b.len().cmp(&a.len());
        if c != std::cmp::Ordering::Equal {
            return c;
        }
        let af = a.first().map(String::as_str).unwrap_or("");
        let bf = b.first().map(String::as_str).unwrap_or("");
        if js_str_cmp(af, bf) == std::cmp::Ordering::Less {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        }
    });
    let mut distributors: Vec<String> = Vec::new();
    if let Some(ws) = wallets_stat {
        if let JsVal::Object(entries) = ws {
            for (w, st) in entries.iter() {
                if !matches!(st, JsVal::Object(_)) {
                    continue;
                }
                let buys = num_or_zero(&prop(st, "buys"));
                let sells = num_or_zero(&prop(st, "sells"));
                let tokens = num_or_zero(&prop(st, "tokens"));
                if buys == 0.0 && sells > 0.0 && tokens >= opts.dist_tokens {
                    distributors.push(w.to_lowercase());
                }
            }
            distributors.sort_by(|a, b| js_str_cmp(a, b));
        }
    }
    let mut union_vec: Vec<String> = Vec::new();
    let mut union_seen: HashSet<String> = HashSet::new();
    for c in &clusters {
        for w in c {
            if union_seen.insert(w.clone()) {
                union_vec.push(w.clone());
            }
        }
    }
    for w in &distributors {
        if union_seen.insert(w.clone()) {
            union_vec.push(w.clone());
        }
    }
    union_vec.sort_by(|a, b| js_str_cmp(a, b));
    SybilClusters {
        clusters,
        distributors,
        tier1_edges,
        tier2_edges,
        union: union_vec,
    }
}

/// Audit clusters (`outClusters` in build-sybil-clusters.cjs main):
/// `[{id,size,maxCo,pairs,wallets}]` (maxCo/pairs over pairIndex co>=tier2Co).
pub fn build_sybil_out_clusters(
    pairs: &[JsVal],
    clusters: &[Vec<String>],
    tier2_co: f64,
) -> Vec<JsVal> {
    let mut pair_index: HashMap<String, (f64, f64)> = HashMap::new();
    for p in pairs {
        let co = num_or_zero(&prop(p, "co"));
        if co < tier2_co {
            continue;
        }
        let k_v = prop(p, "k");
        let k = if k_v.js_truthy() {
            k_v.js_to_string()
        } else {
            String::new()
        };
        pair_index.insert(k, (co, num_or_zero(&prop(p, "sellSync"))));
    }
    let mut out: Vec<JsVal> = Vec::new();
    for (idx, wallets) in clusters.iter().enumerate() {
        let mut max_co = 0.0_f64;
        let mut pair_n = 0usize;
        for i in 0..wallets.len() {
            for j in (i + 1)..wallets.len() {
                let key1 = format!("{}|{}", wallets[i], wallets[j]);
                let key2 = format!("{}|{}", wallets[j], wallets[i]);
                let hit = pair_index.get(&key1).or_else(|| pair_index.get(&key2));
                if let Some((co, _ss)) = hit {
                    pair_n += 1;
                    if *co > max_co {
                        max_co = *co;
                    }
                }
            }
        }
        out.push(JsVal::object_pairs([
            ("id", JsVal::Number(idx as f64)),
            ("size", JsVal::Number(wallets.len() as f64)),
            ("maxCo", JsVal::Number(max_co)),
            ("pairs", JsVal::Number(pair_n as f64)),
            (
                "wallets",
                JsVal::array(wallets.iter().map(|w| JsVal::str(w.clone())).collect()),
            ),
        ]));
    }
    out
}

// ───────────────────────────── sybil roster utils ─────────────────────────────

pub fn semantic_roster_key(obj: &JsVal) -> String {
    if !is_object_like(obj) {
        return String::new();
    }
    let get = |k: &str| {
        let v = prop(obj, k);
        if v.js_truthy() {
            v
        } else {
            JsVal::Null
        }
    };
    let inner = JsVal::object_pairs([
        ("params", get("params")),
        ("clusters", get("clusters")),
        ("distributors", get("distributors")),
        ("wallets", get("wallets")),
    ]);
    richer_cli_compact(&inner)
}

fn richer_cli_compact(v: &JsVal) -> String {
    // Own compact JSON stringifier (no CLI dependency from analysis crate).
    match v {
        JsVal::Undefined => "undefined".to_string(),
        JsVal::Null => "null".to_string(),
        JsVal::Bool(true) => "true".to_string(),
        JsVal::Bool(false) => "false".to_string(),
        JsVal::Number(n) => richer_core::jsnum::json_stringify_number(*n),
        JsVal::String(s) => jackson_quote(s),
        JsVal::Array(items) => {
            let parts: Vec<String> = items
                .iter()
                .map(|x| {
                    if matches!(x, JsVal::Undefined) {
                        "null".to_string()
                    } else {
                        richer_cli_compact(x)
                    }
                })
                .collect();
            format!("[{}]", parts.join(","))
        }
        JsVal::Object(entries) => {
            let parts: Vec<String> = entries
                .iter()
                .filter(|(_, val)| !matches!(val, JsVal::Undefined))
                .map(|(k, val)| format!("{}:{}", jackson_quote(k), richer_cli_compact(val)))
                .collect();
            format!("{{{}}}", parts.join(","))
        }
    }
}

fn jackson_quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{0008}' => out.push_str("\\b"),
            '\u{000c}' => out.push_str("\\f"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// `withStableGeneratedAt(prev, next, nowIso)`.
pub fn with_stable_generated_at(prev: Option<&JsVal>, next: &JsVal, now_iso: &str) -> JsVal {
    let prev_ok = prev.map(is_object_like).unwrap_or(false);
    let same = if let Some(p) = prev {
        prev_ok
            && semantic_roster_key(p) == semantic_roster_key(next)
            && prop(p, "generatedAt").js_truthy()
    } else {
        false
    };
    let gen = if same {
        prev.map(|p| prop(p, "generatedAt")).unwrap_or(JsVal::Null)
    } else {
        JsVal::str(now_iso)
    };
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    // `{ ...next, generatedAt: gen }` (arrays/strings spread own enumerable keys)
    spread_js_obj(&mut entries, next);
    if let Some(pos) = entries.iter().position(|(k, _)| k == "generatedAt") {
        entries[pos].1 = gen;
    } else {
        entries.push(("generatedAt".to_string(), gen));
    }
    JsVal::object_from(entries)
}

fn wallet_set(obj: Option<&JsVal>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if let Some(o) = obj {
        let w = prop(o, "wallets");
        if let JsVal::Array(items) = w {
            for it in items.iter() {
                let s = it.js_to_string().to_lowercase();
                if !out.contains(&s) {
                    out.push(s);
                }
            }
        }
    }
    out
}

fn array_len_or_null(v: Option<&JsVal>, key: &str) -> Option<f64> {
    let o = v?;
    match prop(o, key) {
        JsVal::Array(a) => Some(a.len() as f64),
        _ => None,
    }
}

fn round1(x: f64) -> f64 {
    richer_core::jsnum::round(x * 1000.0) / 10.0
}

/// `diffRosters(prev, next)`.
pub fn diff_rosters(prev: Option<&JsVal>, next: &JsVal) -> JsVal {
    let pw = wallet_set(prev);
    let nw = wallet_set(Some(next));
    let added: Vec<String> = nw.iter().filter(|w| !pw.contains(w)).cloned().collect();
    let removed: Vec<String> = pw.iter().filter(|w| !nw.contains(w)).cloned().collect();
    let prev_wallets = pw.len() as f64;
    let wallet_churn_pct = if pw.is_empty() {
        JsVal::Null
    } else {
        JsVal::Number(round1((added.len() + removed.len()) as f64 / prev_wallets))
    };
    let pc = array_len_or_null(prev, "clusters");
    let nc = array_len_or_null(Some(next), "clusters");
    let pd = array_len_or_null(prev, "distributors");
    let nd = array_len_or_null(Some(next), "distributors");
    let cluster_delta = match (pc, nc) {
        (Some(a), Some(b)) => Some(b - a),
        _ => None,
    };
    let distributor_delta = match (pd, nd) {
        (Some(a), Some(b)) => Some(b - a),
        _ => None,
    };
    let cluster_churn_pct = match (pc, nc, cluster_delta) {
        (Some(a), Some(_), Some(d)) if a > 0.0 => Some(round1(d.abs() / a)),
        _ => None,
    };
    let changed = match prev {
        Some(p) if p.js_truthy() => semantic_roster_key(p) != semantic_roster_key(next),
        _ => true,
    };
    let opt_num = |v: Option<f64>| match v {
        Some(x) => JsVal::Number(x),
        None => JsVal::Null,
    };
    JsVal::object_pairs([
        ("semantic_changed", JsVal::Bool(changed)),
        ("added_wallets", JsVal::Number(added.len() as f64)),
        ("removed_wallets", JsVal::Number(removed.len() as f64)),
        ("wallet_churn_pct", wallet_churn_pct),
        ("prev_wallets", JsVal::Number(prev_wallets)),
        ("next_wallets", JsVal::Number(nw.len() as f64)),
        ("cluster_delta", opt_num(cluster_delta)),
        ("cluster_churn_pct", opt_num(cluster_churn_pct)),
        ("distributor_delta", opt_num(distributor_delta)),
        (
            "added_wallet_sample",
            JsVal::array(added.iter().take(10).map(|w| JsVal::str(w.clone())).collect()),
        ),
        (
            "removed_wallet_sample",
            JsVal::array(removed.iter().take(10).map(|w| JsVal::str(w.clone())).collect()),
        ),
    ])
}

/// `DEFAULT_SANITY_LIMITS`.
pub const SANITY_MIN_CLUSTERS: f64 = 20.0;
pub const SANITY_MIN_WALLETS: f64 = 200.0;
pub const SANITY_MIN_TIER1_EDGES: f64 = 50.0;
pub const SANITY_MAX_WALLET_CHURN_PCT: f64 = 50.0;
pub const SANITY_MAX_CLUSTER_CHURN_PCT: f64 = 50.0;

pub struct SanityInputs<'a> {
    pub prev: Option<&'a JsVal>,
    pub next: &'a JsVal,
    pub scan: Option<&'a JsVal>,
    pub build: Option<&'a JsVal>,
    pub limits: Option<&'a JsVal>,
}

fn build_limits(limits: Option<&JsVal>) -> Vec<(String, JsVal)> {
    let mut entries: Vec<(String, JsVal)> = vec![
        ("minClusters".to_string(), JsVal::Number(SANITY_MIN_CLUSTERS)),
        ("minWallets".to_string(), JsVal::Number(SANITY_MIN_WALLETS)),
        ("minTier1Edges".to_string(), JsVal::Number(SANITY_MIN_TIER1_EDGES)),
        (
            "maxWalletChurnPct".to_string(),
            JsVal::Number(SANITY_MAX_WALLET_CHURN_PCT),
        ),
        (
            "maxClusterChurnPct".to_string(),
            JsVal::Number(SANITY_MAX_CLUSTER_CHURN_PCT),
        ),
    ];
    if let Some(l) = limits {
        if l.js_truthy() {
            // JS `{ ...DEFAULT_SANITY_LIMITS, ...(limits || {}) }`
            spread_js_obj(&mut entries, l);
        }
    }
    entries
}

fn limits_get(entries: &[(String, JsVal)], key: &str) -> JsVal {
    entries
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.clone())
        .unwrap_or(JsVal::Undefined)
}

/// `checkSanityGate({prev,next,scan,build,limits})`.
pub fn check_sanity_gate(inputs: &SanityInputs<'_>) -> JsVal {
    let limit_entries = build_limits(inputs.limits);
    let min_clusters_v = limits_get(&limit_entries, "minClusters");
    let min_wallets_v = limits_get(&limit_entries, "minWallets");
    let min_tier1_v = limits_get(&limit_entries, "minTier1Edges");
    let max_wallet_churn_v = limits_get(&limit_entries, "maxWalletChurnPct");
    let max_cluster_churn_v = limits_get(&limit_entries, "maxClusterChurnPct");
    let next = inputs.next;
    let wallets_arr = prop(next, "wallets");
    let clusters_arr = prop(next, "clusters");
    if !next.js_truthy()
        || !matches!(wallets_arr, JsVal::Array(_))
        || !matches!(clusters_arr, JsVal::Array(_))
    {
        return JsVal::object_pairs([
            ("ok", JsVal::Bool(false)),
            (
                "reasons",
                JsVal::array(vec![JsVal::str(
                    "roster 文件 schema 不符（缺 wallets/clusters 数组）",
                )]),
            ),
            ("diff", JsVal::Null),
        ]);
    }
    let wallet_n = as_array(&wallets_arr).len() as f64;
    let cluster_n = as_array(&clusters_arr).len() as f64;
    let dist_v = prop(next, "distributors");
    let dist_n = as_array(&dist_v).len() as f64;
    let mut reasons: Vec<String> = Vec::new();
    if js_lt(&JsVal::Number(cluster_n), &min_clusters_v) {
        reasons.push(format!(
            "簇数 {} < 下限 {}",
            richer_core::jsnum::number_to_string(cluster_n),
            min_clusters_v.js_to_string()
        ));
    }
    if js_lt(&JsVal::Number(wallet_n), &min_wallets_v) {
        reasons.push(format!(
            "钱包数 {} < 下限 {}",
            richer_core::jsnum::number_to_string(wallet_n),
            min_wallets_v.js_to_string()
        ));
    }
    if let Some(build) = inputs.build {
        if build.js_truthy() {
            let ww = prop(build, "written_wallets");
            if !ww.is_nullish() && !strict_eq(&ww, &JsVal::Number(wallet_n)) {
                reasons.push(format!(
                    "build 写出钱包数 {} ≠ 文件 {}",
                    ww.js_to_string(),
                    richer_core::jsnum::number_to_string(wallet_n)
                ));
            }
            let wc = prop(build, "written_clusters");
            if !wc.is_nullish() && !strict_eq(&wc, &JsVal::Number(cluster_n)) {
                reasons.push(format!(
                    "build 写出簇数 {} ≠ 文件 {}",
                    wc.js_to_string(),
                    richer_core::jsnum::number_to_string(cluster_n)
                ));
            }
            let t1 = prop(build, "tier1_edges");
            if !t1.is_nullish() && js_lt(&t1, &min_tier1_v) {
                reasons.push(format!(
                    "一档强边 {} < 下限 {}",
                    t1.js_to_string(),
                    min_tier1_v.js_to_string()
                ));
            }
            let sd = prop(build, "source_days");
            if !sd.is_nullish() && !strict_eq(&sd, &JsVal::Number(14.0)) {
                reasons.push(format!(
                    "sourceDays {} ≠ 14（仅允许过去 14 天窗）",
                    sd.js_to_string()
                ));
            }
        }
    }
    if let Some(scan) = inputs.scan {
        if scan.js_truthy() {
            let pairs = prop(scan, "pairs");
            if !pairs.is_nullish() && js_lte(&pairs, &JsVal::Number(0.0)) {
                reasons.push("scan pairs <= 0".to_string());
            }
            let rm = prop(scan, "rows_memory");
            if !rm.is_nullish() && js_lte(&rm, &JsVal::Number(0.0)) {
                reasons.push("scan rows_memory <= 0".to_string());
            }
        }
    }
    let diff = diff_rosters(inputs.prev, next);
    if let Some(prev) = inputs.prev {
        if prev.js_truthy() {
            let wc = prop(&diff, "wallet_churn_pct");
            if !wc.is_nullish() && js_gt(&wc, &max_wallet_churn_v) {
                reasons.push(format!(
                    "钱包变动 {}% > 上限 {}%",
                    wc.js_to_string(),
                    max_wallet_churn_v.js_to_string()
                ));
            }
            let cc = prop(&diff, "cluster_churn_pct");
            if !cc.is_nullish() && js_gt(&cc, &max_cluster_churn_v) {
                reasons.push(format!(
                    "簇数变动 {}% > 上限 {}%",
                    cc.js_to_string(),
                    max_cluster_churn_v.js_to_string()
                ));
            }
        }
    }
    let ok = reasons.is_empty();
    JsVal::object_pairs([
        ("ok", JsVal::Bool(ok)),
        (
            "reasons",
            JsVal::array(reasons.into_iter().map(JsVal::String).collect()),
        ),
        ("diff", diff),
        ("limits", JsVal::object_from(limit_entries)),
        (
            "counts",
            JsVal::object_pairs([
                ("clusters", JsVal::Number(cluster_n)),
                ("distributors", JsVal::Number(dist_n)),
                ("wallets", JsVal::Number(wallet_n)),
            ]),
        ),
    ])
}

// ───────────────────────────── copy roster build ─────────────────────────────

#[derive(Debug, Clone)]
pub struct RosterOpts {
    pub co_thr: f64,
    pub sell_sync_thr: f64,
    pub even_thr: f64,
    pub min_followers: f64,
    pub member_needs_leader: bool,
    pub orphan_rescue: bool,
    pub extreme_co: f64,
    pub extreme_ratio: f64,
    pub rescue_hops: f64,
}

impl Default for RosterOpts {
    fn default() -> Self {
        RosterOpts {
            co_thr: 50.0,
            sell_sync_thr: 0.0,
            even_thr: 0.0,
            min_followers: 20.0,
            member_needs_leader: true,
            orphan_rescue: true,
            extreme_co: 200.0,
            extreme_ratio: 0.8,
            rescue_hops: 1.0,
        }
    }
}

pub struct BuildRosterResult {
    pub wallets: Vec<JsVal>,
    pub rescued: Vec<String>,
}

/// Pair entry as consumed by `buildRoster` (raw JS values preserved so the
/// Value-domain coercions match `scripts/shared/copy-roster-build.js`).
#[derive(Debug, Clone)]
pub struct RosterPair {
    pub key: String,
    pub co: JsVal,
    pub sell_sync: JsVal,
    pub even: JsVal,
    pub later_a: JsVal,
    pub later_b: JsVal,
}

impl RosterPair {
    pub fn from_entry(key: String, st: &JsVal) -> Self {
        RosterPair {
            key,
            co: prop(st, "co"),
            sell_sync: prop(st, "sellSync"),
            even: prop(st, "even"),
            later_a: prop(st, "laterA"),
            later_b: prop(st, "laterB"),
        }
    }
}

struct NeighborRef {
    other: String,
    pair_idx: usize,
    my_later: JsVal,
}

fn pass_edge(p: &RosterPair, opts: &RosterOpts) -> bool {
    let co_thr = JsVal::Number(opts.co_thr);
    if js_lt(&p.co, &co_thr) {
        return false;
    }
    if opts.sell_sync_thr > 0.0 && opts.even_thr > 0.0 {
        let ss_fail = js_lt(&p.sell_sync, &JsVal::Number(opts.sell_sync_thr));
        let ev_fail = js_lt(&p.even, &JsVal::Number(opts.even_thr));
        return !(ss_fail && ev_fail);
    }
    if opts.sell_sync_thr > 0.0 {
        return js_gte(&p.sell_sync, &JsVal::Number(opts.sell_sync_thr));
    }
    if opts.even_thr > 0.0 {
        return js_gte(&p.even, &JsVal::Number(opts.even_thr));
    }
    true
}

fn is_extreme(p: &RosterPair, opts: &RosterOpts) -> bool {
    if !js_gte(&p.co, &JsVal::Number(opts.extreme_co)) {
        return false;
    }
    let thr = to_num(&p.co) * opts.extreme_ratio;
    let thr_v = JsVal::Number(thr);
    js_gte(&p.even, &thr_v) || js_gte(&p.sell_sync, &thr_v)
}

fn js_math_max_pair(cur: f64, arg: f64) -> f64 {
    // Math.max(cur, arg): NaN is infectious, -0 loses to +0.
    if cur.is_nan() || arg.is_nan() {
        return f64::NAN;
    }
    if arg > cur {
        arg
    } else {
        cur
    }
}

/// `buildRoster(pairs, opts)` over pre-extracted ordered pair records.
pub fn build_roster_pairs(pairs: &[RosterPair], opts: &RosterOpts) -> BuildRosterResult {
    let mut edges_order: Vec<String> = Vec::new();
    let mut edges_idx: HashMap<String, usize> = HashMap::new();
    let mut edges_nbrs: Vec<Vec<NeighborRef>> = Vec::new();
    let mut edges_nbr_idx: Vec<HashMap<String, usize>> = Vec::new();

    for (pair_idx, p) in pairs.iter().enumerate() {
        if !pass_edge(p, opts) {
            continue;
        }
        let mut parts = p.key.split('|');
        let w1 = parts.next().unwrap_or("").to_string();
        let w2 = parts.next().unwrap_or("").to_string();
        let triples = [
            (w1.clone(), p.later_a.clone(), w2.clone()),
            (w2.clone(), p.later_b.clone(), w1.clone()),
        ];
        for (me, my_later, other) in triples {
            let mi = match edges_idx.get(&me) {
                Some(&i) => i,
                None => {
                    let i = edges_order.len();
                    edges_order.push(me.clone());
                    edges_idx.insert(me.clone(), i);
                    edges_nbrs.push(Vec::new());
                    edges_nbr_idx.push(HashMap::new());
                    i
                }
            };
            match edges_nbr_idx[mi].get(&other).copied() {
                Some(ni) => {
                    edges_nbrs[mi][ni] = NeighborRef { other, pair_idx, my_later };
                }
                None => {
                    let ni = edges_nbrs[mi].len();
                    edges_nbrs[mi].push(NeighborRef {
                        other: other.clone(),
                        pair_idx,
                        my_later,
                    });
                    edges_nbr_idx[mi].insert(other, ni);
                }
            }
        }
    }

    let mut leaders: HashSet<String> = HashSet::new();
    if opts.member_needs_leader {
        for (i, w) in edges_order.iter().enumerate() {
            if (edges_nbrs[i].len() as f64) >= opts.min_followers {
                leaders.insert(w.clone());
            }
        }
    }

    let mut rescued: Vec<String> = Vec::new();
    let mut rescued_set: HashSet<String> = HashSet::new();
    let add_rescued = |rescued: &mut Vec<String>, set: &mut HashSet<String>, w: &str| {
        if set.insert(w.to_string()) {
            rescued.push(w.to_string());
        }
    };
    if opts.orphan_rescue && opts.member_needs_leader {
        for (i, w) in edges_order.iter().enumerate() {
            let mut matched = false;
            for nb in edges_nbrs[i].iter() {
                if !is_extreme(&pairs[nb.pair_idx], opts) {
                    continue;
                }
                matched = true;
                break;
            }
            if !matched {
                continue;
            }
            add_rescued(&mut rescued, &mut rescued_set, w);
            if opts.rescue_hops >= 1.0 {
                for nb in edges_nbrs[i].iter() {
                    add_rescued(&mut rescued, &mut rescued_set, &nb.other);
                }
            }
        }
    }

    let mut wallets: Vec<JsVal> = Vec::new();
    for (i, w) in edges_order.iter().enumerate() {
        let nbrs = &edges_nbrs[i];
        let is_leader = (nbrs.len() as f64) >= opts.min_followers;
        if opts.member_needs_leader && !is_leader {
            let mut linked = false;
            for nb in nbrs.iter() {
                if leaders.contains(&nb.other) {
                    linked = true;
                    break;
                }
            }
            if !linked && !rescued_set.contains(w) {
                continue;
            }
        }
        let mut co_max: f64 = 0.0;
        let mut sell_sync_sum = JsVal::Number(0.0);
        let mut even_sum = JsVal::Number(0.0);
        let mut later_sum = JsVal::Number(0.0);
        for nb in nbrs.iter() {
            let st = &pairs[nb.pair_idx];
            co_max = js_math_max_pair(co_max, to_num(&st.co));
            sell_sync_sum = js_add(&sell_sync_sum, &st.sell_sync);
            even_sum = js_add(&even_sum, &st.even);
            later_sum = js_add(&later_sum, &nb.my_later);
        }
        let mut entries: Vec<(String, JsVal)> = vec![
            ("address".to_string(), JsVal::str(w.clone())),
            (
                "role".to_string(),
                JsVal::str(if is_leader { "leader" } else { "member" }),
            ),
            ("followers".to_string(), JsVal::Number(nbrs.len() as f64)),
            ("coTokens".to_string(), JsVal::Number(co_max)),
            ("syncedSells".to_string(), sell_sync_sum),
            ("evenBuys".to_string(), even_sum),
            ("laterBuys".to_string(), later_sum),
        ];
        if rescued_set.contains(w) && !is_leader {
            entries.push(("rescued".to_string(), JsVal::Bool(true)));
        }
        wallets.push(JsVal::object_from(entries));
    }
    wallets.sort_by(|a, b| {
        let fa = to_num(&prop(a, "followers"));
        let fb = to_num(&prop(b, "followers"));
        let diff1 = fb - fa;
        let c = if diff1 == 0.0 || diff1.is_nan() {
            to_num(&prop(b, "coTokens")) - to_num(&prop(a, "coTokens"))
        } else {
            diff1
        };
        if c.is_nan() || c == 0.0 {
            std::cmp::Ordering::Equal
        } else if c < 0.0 {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        }
    });
    BuildRosterResult { wallets, rescued }
}

/// `buildRoster(pairs, opts)` — `pairs` is an ordered list of `(key 'w1|w2', stats)`.
pub fn build_roster(pairs: &[(String, JsVal)], opts: &RosterOpts) -> BuildRosterResult {
    let records: Vec<RosterPair> = pairs
        .iter()
        .map(|(k, st)| RosterPair::from_entry(k.clone(), st))
        .collect();
    build_roster_pairs(&records, opts)
}
