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

use crate::jsutil::{prop, to_num};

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
    let mut adj: Vec<(String, Vec<String>)> = Vec::new();
    let mut tier1_edges = 0usize;
    let mut tier2_edges = 0usize;
    let add_edge = |adj: &mut Vec<(String, Vec<String>)>, a: &str, b: &str| {
        for (key, nbrs) in adj.iter_mut() {
            if key == a {
                if !nbrs.iter().any(|x| x == b) {
                    nbrs.push(b.to_string());
                }
                break;
            }
        }
        if !adj.iter().any(|(k, _)| k == a) {
            adj.push((a.to_string(), vec![b.to_string()]));
        }
        for (key, nbrs) in adj.iter_mut() {
            if key == b {
                if !nbrs.iter().any(|x| x == a) {
                    nbrs.push(a.to_string());
                }
                break;
            }
        }
        if !adj.iter().any(|(k, _)| k == b) {
            adj.push((b.to_string(), vec![a.to_string()]));
        }
    };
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
            add_edge(&mut adj, a, b);
            tier1_edges += 1;
        } else if tier2 {
            add_edge(&mut adj, a, b);
            tier2_edges += 1;
        }
    }
    // connected components (DFS with stack pop; adjacency insertion order)
    let mut seen: HashSet<String> = HashSet::new();
    let mut clusters: Vec<Vec<String>> = Vec::new();
    for (start, _) in &adj {
        if seen.contains(start) {
            continue;
        }
        let mut stack = vec![start.clone()];
        seen.insert(start.clone());
        let mut comp: Vec<String> = Vec::new();
        while let Some(n) = stack.pop() {
            comp.push(n.clone());
            let nbrs = adj
                .iter()
                .find(|(k, _)| k == &n)
                .map(|(_, v)| v.clone())
                .unwrap_or_default();
            for m in nbrs {
                if !seen.contains(&m) {
                    seen.insert(m.clone());
                    stack.push(m);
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
        if a.first() < b.first() {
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
    for c in &clusters {
        for w in c {
            if !union_vec.contains(w) {
                union_vec.push(w.clone());
            }
        }
    }
    for w in &distributors {
        if !union_vec.contains(w) {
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
    if !matches!(obj, JsVal::Object(_)) {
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
    let prev_ok = prev.map(|p| matches!(p, JsVal::Object(_))).unwrap_or(false);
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
    let mut entries: Vec<(String, JsVal)> = match next {
        JsVal::Object(es) => (**es).clone(),
        _ => Vec::new(),
    };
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
        Some(p) => semantic_roster_key(p) != semantic_roster_key(next),
        None => true,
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

fn lim_num(limits: Option<&JsVal>, key: &str, default: f64) -> f64 {
    match limits {
        Some(l) => {
            let v = prop(l, key);
            if matches!(v, JsVal::Undefined) {
                default
            } else {
                v.js_to_number()
            }
        }
        None => default,
    }
}

/// `checkSanityGate({prev,next,scan,build,limits})`.
pub fn check_sanity_gate(inputs: &SanityInputs<'_>) -> JsVal {
    let lim = inputs.limits;
    let min_clusters = lim_num(lim, "minClusters", SANITY_MIN_CLUSTERS);
    let min_wallets = lim_num(lim, "minWallets", SANITY_MIN_WALLETS);
    let min_tier1 = lim_num(lim, "minTier1Edges", SANITY_MIN_TIER1_EDGES);
    let max_wallet_churn = lim_num(lim, "maxWalletChurnPct", SANITY_MAX_WALLET_CHURN_PCT);
    let max_cluster_churn = lim_num(lim, "maxClusterChurnPct", SANITY_MAX_CLUSTER_CHURN_PCT);
    let next = inputs.next;
    let wallets_arr = prop(next, "wallets");
    let clusters_arr = prop(next, "clusters");
    if !matches!(next, JsVal::Object(_))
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
    if cluster_n < min_clusters {
        reasons.push(format!(
            "簇数 {} < 下限 {}",
            richer_core::jsnum::number_to_string(cluster_n),
            richer_core::jsnum::number_to_string(min_clusters)
        ));
    }
    if wallet_n < min_wallets {
        reasons.push(format!(
            "钱包数 {} < 下限 {}",
            richer_core::jsnum::number_to_string(wallet_n),
            richer_core::jsnum::number_to_string(min_wallets)
        ));
    }
    if let Some(build) = inputs.build {
        let ww = prop(build, "written_wallets");
        if !matches!(ww, JsVal::Null | JsVal::Undefined) {
            if ww.js_to_number() != wallet_n {
                reasons.push(format!(
                    "build 写出钱包数 {} ≠ 文件 {}",
                    ww.js_to_string(),
                    richer_core::jsnum::number_to_string(wallet_n)
                ));
            }
        }
        let wc = prop(build, "written_clusters");
        if !matches!(wc, JsVal::Null | JsVal::Undefined) {
            if wc.js_to_number() != cluster_n {
                reasons.push(format!(
                    "build 写出簇数 {} ≠ 文件 {}",
                    wc.js_to_string(),
                    richer_core::jsnum::number_to_string(cluster_n)
                ));
            }
        }
        let t1 = prop(build, "tier1_edges");
        if !matches!(t1, JsVal::Null | JsVal::Undefined) {
            if t1.js_to_number() < min_tier1 {
                reasons.push(format!(
                    "一档强边 {} < 下限 {}",
                    t1.js_to_string(),
                    richer_core::jsnum::number_to_string(min_tier1)
                ));
            }
        }
        let sd = prop(build, "source_days");
        if !matches!(sd, JsVal::Null | JsVal::Undefined) {
            if sd.js_to_number() != 14.0 {
                reasons.push(format!(
                    "sourceDays {} ≠ 14（仅允许过去 14 天窗）",
                    sd.js_to_string()
                ));
            }
        }
    }
    if let Some(scan) = inputs.scan {
        let pairs = prop(scan, "pairs");
        if !matches!(pairs, JsVal::Null | JsVal::Undefined) && pairs.js_to_number() <= 0.0 {
            reasons.push("scan pairs <= 0".to_string());
        }
        let rm = prop(scan, "rows_memory");
        if !matches!(rm, JsVal::Null | JsVal::Undefined) && rm.js_to_number() <= 0.0 {
            reasons.push("scan rows_memory <= 0".to_string());
        }
    }
    let diff = diff_rosters(inputs.prev, next);
    if let Some(prev) = inputs.prev {
        let _ = prev;
        let wc = prop(&diff, "wallet_churn_pct");
        if !matches!(wc, JsVal::Null | JsVal::Undefined) && wc.js_to_number() > max_wallet_churn {
            reasons.push(format!(
                "钱包变动 {}% > 上限 {}%",
                wc.js_to_string(),
                richer_core::jsnum::number_to_string(max_wallet_churn)
            ));
        }
        let cc = prop(&diff, "cluster_churn_pct");
        if !matches!(cc, JsVal::Null | JsVal::Undefined) && cc.js_to_number() > max_cluster_churn {
            reasons.push(format!(
                "簇数变动 {}% > 上限 {}%",
                cc.js_to_string(),
                richer_core::jsnum::number_to_string(max_cluster_churn)
            ));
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
        (
            "limits",
            JsVal::object_pairs([
                ("minClusters", JsVal::Number(min_clusters)),
                ("minWallets", JsVal::Number(min_wallets)),
                ("minTier1Edges", JsVal::Number(min_tier1)),
                ("maxWalletChurnPct", JsVal::Number(max_wallet_churn)),
                ("maxClusterChurnPct", JsVal::Number(max_cluster_churn)),
            ]),
        ),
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

struct EdgeStat {
    co: f64,
    sell_sync: f64,
    even: f64,
}

struct Neighbor {
    other: String,
    st: EdgeStat,
    my_later: f64,
}

fn num_field(v: &JsVal, key: &str) -> f64 {
    to_num(&prop(v, key))
}

/// `buildRoster(pairs, opts)` — `pairs` is an ordered list of `(key 'w1|w2', stats)`.
pub fn build_roster(pairs: &[(String, JsVal)], opts: &RosterOpts) -> BuildRosterResult {
    let mut edges: Vec<(String, Vec<Neighbor>)> = Vec::new();
    let pass_edge = |st: &EdgeStat| -> bool {
        if st.co < opts.co_thr {
            return false;
        }
        if opts.sell_sync_thr > 0.0 && opts.even_thr > 0.0 {
            return !(st.sell_sync < opts.sell_sync_thr && st.even < opts.even_thr);
        }
        if opts.sell_sync_thr > 0.0 {
            return st.sell_sync >= opts.sell_sync_thr;
        }
        if opts.even_thr > 0.0 {
            return st.even >= opts.even_thr;
        }
        true
    };
    for (k, st_v) in pairs {
        let co = num_field(st_v, "co");
        let sell_sync = num_field(st_v, "sellSync");
        let even = num_field(st_v, "even");
        let st = EdgeStat { co, sell_sync, even };
        if !pass_edge(&st) {
            continue;
        }
        let mut parts = k.split('|');
        let w1 = parts.next().unwrap_or("").to_string();
        let w2 = parts.next().unwrap_or("").to_string();
        let later_a = num_field(st_v, "laterA");
        let later_b = num_field(st_v, "laterB");
        let triples = [
            (w1.clone(), later_a, w2.clone()),
            (w2.clone(), later_b, w1.clone()),
        ];
        for (me, my_later, other) in triples {
            let idx = edges
                .iter()
                .position(|(key, _)| key == &me)
                .unwrap_or_else(|| {
                    edges.push((me.clone(), Vec::new()));
                    edges.len() - 1
                });
            let list = &mut edges[idx].1;
            let nbr = Neighbor {
                other: other.clone(),
                st: EdgeStat { co, sell_sync, even },
                my_later,
            };
            if let Some(pos) = list.iter().position(|n| n.other == other) {
                list[pos] = nbr;
            } else {
                list.push(nbr);
            }
        }
    }
    let mut leaders: HashSet<String> = HashSet::new();
    if opts.member_needs_leader {
        for (w, e) in &edges {
            if (e.len() as f64) >= opts.min_followers {
                leaders.insert(w.clone());
            }
        }
    }
    let mut rescued: Vec<String> = Vec::new();
    let add_rescued = |rescued: &mut Vec<String>, w: &str| {
        if !rescued.iter().any(|x| x == w) {
            rescued.push(w.to_string());
        }
    };
    if opts.orphan_rescue && opts.member_needs_leader {
        let is_extreme = |st: &EdgeStat| -> bool {
            st.co >= opts.extreme_co
                && (st.even >= st.co * opts.extreme_ratio
                    || st.sell_sync >= st.co * opts.extreme_ratio)
        };
        for (w, e) in &edges {
            for n in e.iter() {
                if !is_extreme(&n.st) {
                    continue;
                }
                add_rescued(&mut rescued, w);
                if opts.rescue_hops >= 1.0 {
                    for nb in e.iter() {
                        add_rescued(&mut rescued, &nb.other);
                    }
                }
                break;
            }
        }
    }
    let mut wallets: Vec<JsVal> = Vec::new();
    for (w, e) in &edges {
        let is_leader = (e.len() as f64) >= opts.min_followers;
        if opts.member_needs_leader && !is_leader {
            let mut linked = false;
            for n in e.iter() {
                if leaders.contains(&n.other) {
                    linked = true;
                    break;
                }
            }
            if !linked && !rescued.iter().any(|x| x == w) {
                continue;
            }
        }
        let mut co_max = 0.0_f64;
        let mut sell_sync_sum = 0.0_f64;
        let mut even_sum = 0.0_f64;
        let mut later_sum = 0.0_f64;
        for n in e.iter() {
            if n.st.co > co_max {
                co_max = n.st.co;
            }
            sell_sync_sum += n.st.sell_sync;
            even_sum += n.st.even;
            later_sum += n.my_later;
        }
        let mut entries: Vec<(String, JsVal)> = vec![
            ("address".to_string(), JsVal::str(w.clone())),
            (
                "role".to_string(),
                JsVal::str(if is_leader { "leader" } else { "member" }),
            ),
            ("followers".to_string(), JsVal::Number(e.len() as f64)),
            ("coTokens".to_string(), JsVal::Number(co_max)),
            ("syncedSells".to_string(), JsVal::Number(sell_sync_sum)),
            ("evenBuys".to_string(), JsVal::Number(even_sum)),
            ("laterBuys".to_string(), JsVal::Number(later_sum)),
        ];
        if rescued.iter().any(|x| x == w) && !is_leader {
            entries.push(("rescued".to_string(), JsVal::Bool(true)));
        }
        wallets.push(JsVal::object_from(entries));
    }
    wallets.sort_by(|a, b| {
        let fa = num_field(a, "followers");
        let fb = num_field(b, "followers");
        if fb != fa {
            return fb.partial_cmp(&fa).unwrap_or(std::cmp::Ordering::Equal);
        }
        let ca = num_field(a, "coTokens");
        let cb = num_field(b, "coTokens");
        cb.partial_cmp(&ca).unwrap_or(std::cmp::Ordering::Equal)
    });
    BuildRosterResult { wallets, rescued }
}
