//! 代币生命周期分类（纯函数域，不依赖 DB/网络/交易引擎）。
//!
//! 一个 token 在进入区块 N 时确定区块 N 的主类别：
//! - 用截至 N-1 已确认的因子快照推进一次（调用方保证输入链上真序、as-of 口径）；
//! - 同一区块重复 observe 返回同一结果，迟到旧块不回写；
//! - 类别互斥，状态机按 enter/stay/exit/minDwellBlocks 迁移，兜底类别不粘滞。
//!
//! 分类条件只使用 ConditionEvaluator 因子表达式（不得引用 tokenType）；
//! 所有 now 由调用方随因子表提供，模块内不读墙钟。

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::condition_evaluator::{ConditionEvaluator, ConditionInput};
use crate::js_value::FactorResults;

pub const LIFECYCLE_CONFIG_VERSION: u64 = 1;

fn is_plain_object(v: &Value) -> bool {
    v.is_object()
}

fn valid_id(s: &str) -> bool {
    let mut cs = s.chars();
    match cs.next() {
        Some(c) if c.is_ascii_lowercase() => {}
        _ => return false,
    }
    s.chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in bytes {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

#[derive(Debug, Clone, PartialEq)]
pub struct LifecycleClass {
    pub id: String,
    pub label: String,
    pub family: String,
    pub enter: String,
    pub stay: Option<String>,
    pub exit: Option<String>,
    pub min_dwell_blocks: u64,
    /// 分类条件引用的因子键并集（不含 tokenType）。
    pub refs: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TokenLifecycleConfig {
    pub version: String,
    pub fallback: String,
    pub fallback_label: String,
    pub classes: Vec<LifecycleClass>,
}

impl TokenLifecycleConfig {
    pub fn class_by_id(&self, id: &str) -> Option<&LifecycleClass> {
        self.classes.iter().find(|c| c.id == id)
    }

    pub fn known_type_ids(&self) -> HashSet<String> {
        self.classes
            .iter()
            .map(|c| c.id.clone())
            .chain(std::iter::once(self.fallback.clone()))
            .collect()
    }

    /// 持久化 run.definitions 用（不含表达式）。
    pub fn definitions_json(&self) -> Value {
        let classes: Vec<Value> = self
            .classes
            .iter()
            .map(|c| {
                serde_json::json!({
                    "id": c.id,
                    "label": c.label,
                    "family": c.family,
                })
            })
            .collect();
        serde_json::json!({
            "fallback": self.fallback,
            "fallbackLabel": self.fallback_label,
            "classes": classes,
        })
    }
}

fn parse_expr(
    evaluator: &ConditionEvaluator,
    text: &str,
    id: &str,
    field: &str,
    known: Option<&HashSet<String>>,
) -> Result<Vec<String>, String> {
    let ast = evaluator
        .parse_condition(text)
        .map_err(|e| format!("类别 {id}.{field} 表达式解析失败: {}", e.message()))?;
    let refs = ConditionEvaluator::collect_factor_keys(ConditionInput::Ast(&ast))
        .map_err(|e| format!("类别 {id}.{field} 收键失败: {}", e.message()))?;
    for k in &refs {
        if k == "tokenType" {
            return Err(format!(
                "类别 {id}.{field} 不允许引用 tokenType（分类条件只写因子表达式）"
            ));
        }
        if let Some(known) = known {
            if !known.contains(k) {
                return Err(format!("类别 {id} 引用未知因子: {k}"));
            }
        }
    }
    Ok(refs.into_iter().collect())
}

/// 解析并校验 `config.tokenLifecycle`；`enabled:false` / null 返回 `Ok(None)`。
/// 非法形状 / 未知因子启动即拒（fail-fast）。
pub fn compile_token_lifecycle_config(
    raw: &Value,
    known_factor_keys: Option<&HashSet<String>>,
) -> Result<Option<TokenLifecycleConfig>, String> {
    if raw.is_null() {
        return Ok(None);
    }
    if raw.get("enabled").and_then(|v| v.as_bool()) == Some(false) {
        return Ok(None);
    }
    if !is_plain_object(raw) {
        return Err("tokenLifecycle 配置必须是对象".into());
    }
    if let Some(version) = raw.get("version").and_then(|v| v.as_u64()) {
        if version != LIFECYCLE_CONFIG_VERSION {
            return Err(format!("tokenLifecycle.version 不支持: {version}"));
        }
    }
    let classes_raw = raw
        .get("classes")
        .and_then(|v| v.as_array())
        .ok_or("tokenLifecycle.classes 必须是非空数组")?;
    if classes_raw.is_empty() {
        return Err("tokenLifecycle.classes 必须是非空数组".into());
    }
    let fallback = raw
        .get("fallback")
        .and_then(|v| v.as_str())
        .filter(|s| valid_id(s))
        .ok_or("tokenLifecycle.fallback 必须是合法类别 id")?
        .to_string();
    let fallback_label = raw
        .get("fallbackLabel")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("未分类")
        .to_string();

    let evaluator = ConditionEvaluator::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut classes = Vec::with_capacity(classes_raw.len());
    for (i, c) in classes_raw.iter().enumerate() {
        if !is_plain_object(c) {
            return Err(format!("tokenLifecycle.classes[{i}] 必须是对象"));
        }
        let id = c
            .get("id")
            .and_then(|v| v.as_str())
            .filter(|s| valid_id(s))
            .ok_or_else(|| format!("tokenLifecycle.classes[{i}].id 非法"))?
            .to_string();
        if id == fallback {
            return Err(format!("类别 id 不能与 fallback 相同: {id}"));
        }
        if !seen.insert(id.clone()) {
            return Err(format!("类别 id 重复: {id}"));
        }
        let label = c
            .get("label")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("类别 {id} 缺少 label"))?
            .to_string();
        let family = c
            .get("family")
            .and_then(|v| v.as_str())
            .unwrap_or("other")
            .to_string();
        if !valid_id(&family) {
            return Err(format!("类别 {id} 的 family 非法: {family}"));
        }
        let enter = c
            .get("enter")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("类别 {id} 缺少 enter 表达式"))?
            .to_string();
        let stay = match c.get("stay") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) if !s.trim().is_empty() => Some(s.clone()),
            _ => return Err(format!("类别 {id} 的 stay 表达式非法")),
        };
        let exit = match c.get("exit") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) if !s.trim().is_empty() => Some(s.clone()),
            _ => return Err(format!("类别 {id} 的 exit 表达式非法")),
        };
        let min_dwell_blocks = match c.get("minDwellBlocks") {
            None | Some(Value::Null) => 1,
            Some(v) => v
                .as_u64()
                .filter(|n| *n >= 1)
                .ok_or_else(|| format!("类别 {id} 的 minDwellBlocks 必须是 >=1 的整数"))?,
        };
        let mut refs: Vec<String> = Vec::new();
        let mut push = |mut r: Vec<String>| {
            for k in r.drain(..) {
                if !refs.contains(&k) {
                    refs.push(k);
                }
            }
        };
        push(parse_expr(&evaluator, &enter, &id, "enter", known_factor_keys)?);
        if let Some(s) = &stay {
            push(parse_expr(&evaluator, s, &id, "stay", known_factor_keys)?);
        }
        if let Some(s) = &exit {
            push(parse_expr(&evaluator, s, &id, "exit", known_factor_keys)?);
        }
        refs.sort();
        classes.push(LifecycleClass {
            id,
            label,
            family,
            enter,
            stay,
            exit,
            min_dwell_blocks,
            refs,
        });
    }

    // 版本号 = 归一化定义（含优先级顺序）的稳定内容哈希；配置改一个字即新版本。
    let mut canonical = String::new();
    canonical.push_str("v1|fallback=");
    canonical.push_str(&fallback);
    for c in &classes {
        canonical.push_str("\x1f");
        canonical.push_str(&c.id);
        canonical.push('\x1e');
        canonical.push_str(&c.label);
        canonical.push('\x1e');
        canonical.push_str(&c.family);
        canonical.push('\x1e');
        canonical.push_str(&c.enter);
        canonical.push('\x1e');
        canonical.push_str(c.stay.as_deref().unwrap_or(""));
        canonical.push('\x1e');
        canonical.push_str(c.exit.as_deref().unwrap_or(""));
        canonical.push('\x1e');
        canonical.push_str(&c.min_dwell_blocks.to_string());
    }
    let version = format!("TL-{:012x}", fnv1a64(canonical.as_bytes()) & 0xffff_ffff_ffff);

    Ok(Some(TokenLifecycleConfig {
        version,
        fallback,
        fallback_label,
        classes,
    }))
}

#[derive(Debug, Clone, PartialEq)]
pub struct LifecycleState {
    pub token_type: String,
    pub label: String,
    pub family: String,
    pub since_block: i64,
    pub dwell_blocks: u64,
    pub last_block: i64,
    pub rule: String,
    /// 命中类别的因子证据（只含该类 refs 里的键）。
    pub evidence: Vec<(String, Value)>,
    pub version: String,
}

impl LifecycleState {
    pub fn to_metadata(&self) -> Value {
        serde_json::json!({
            "tokenType": self.token_type,
            "label": self.label,
            "family": self.family,
            "sinceBlock": self.since_block,
            "dwellBlocks": self.dwell_blocks,
            "rule": self.rule,
            "version": self.version,
        })
    }
}

fn evidence_for(refs: &[String], factors: &FactorResults) -> Vec<(String, Value)> {
    let mut out = Vec::new();
    for k in refs {
        if k == "tokenType" {
            continue;
        }
        let v = match factors {
            FactorResults::Object(obj) => obj.get_str(k),
            FactorResults::Map(_) => None,
            _ => None,
        };
        if let Some(v) = v {
            out.push((k.clone(), v.to_fixture_json()));
        }
    }
    out
}

fn make_state(
    cfg: &TokenLifecycleConfig,
    class: Option<&LifecycleClass>,
    block: i64,
    rule: String,
    evidence: Vec<(String, Value)>,
) -> LifecycleState {
    match class {
        Some(c) => LifecycleState {
            token_type: c.id.clone(),
            label: c.label.clone(),
            family: c.family.clone(),
            since_block: block,
            dwell_blocks: 1,
            last_block: block,
            rule,
            evidence,
            version: cfg.version.clone(),
        },
        None => LifecycleState {
            token_type: cfg.fallback.clone(),
            label: cfg.fallback_label.clone(),
            family: "other".into(),
            since_block: block,
            dwell_blocks: 1,
            last_block: block,
            rule,
            evidence: Vec::new(),
            version: cfg.version.clone(),
        },
    }
}

fn eval_cond(eval: &ConditionEvaluator, text: Option<&str>, factors: &FactorResults) -> bool {
    let Some(text) = text else { return false };
    matches!(eval.evaluate_str(text, factors), Ok(true))
}

fn pick_enter<'a>(
    cfg: &'a TokenLifecycleConfig,
    eval: &ConditionEvaluator,
    factors: &FactorResults,
    exclude: Option<&str>,
) -> Option<&'a LifecycleClass> {
    cfg.classes
        .iter()
        .find(|c| Some(c.id.as_str()) != exclude && eval_cond(eval, Some(&c.enter), factors))
}

/// 推进单 token 分类状态（纯函数；同块/迟到旧块返回原状态）。
pub fn advance_token_lifecycle(
    cfg: &TokenLifecycleConfig,
    prev: Option<&LifecycleState>,
    block_number: i64,
    factors: &FactorResults,
) -> LifecycleState {
    if let Some(p) = prev {
        if block_number == p.last_block || block_number < p.last_block {
            return p.clone();
        }
    }
    let eval = ConditionEvaluator::new();
    let Some(prev) = prev else {
        return match pick_enter(cfg, &eval, factors, None) {
            Some(c) => make_state(
                cfg,
                Some(c),
                block_number,
                format!("init:{}", c.id),
                evidence_for(&c.refs, factors),
            ),
            None => make_state(cfg, None, block_number, "init:fallback".into(), Vec::new()),
        };
    };
    let dwell = prev.dwell_blocks + 1;
    if prev.token_type == cfg.fallback {
        return match pick_enter(cfg, &eval, factors, None) {
            Some(c) => make_state(
                cfg,
                Some(c),
                block_number,
                format!("enter:{}", c.id),
                evidence_for(&c.refs, factors),
            ),
            None => {
                let mut s = prev.clone();
                s.dwell_blocks = dwell;
                s.last_block = block_number;
                s
            }
        };
    }
    let Some(cur) = cfg.class_by_id(&prev.token_type) else {
        // 配置版本变更后旧 state 的类别已不存在：按新配置重新进入。
        return match pick_enter(cfg, &eval, factors, None) {
            Some(c) => make_state(
                cfg,
                Some(c),
                block_number,
                format!("enter:{}", c.id),
                evidence_for(&c.refs, factors),
            ),
            None => make_state(cfg, None, block_number, "init:fallback".into(), Vec::new()),
        };
    };
    if prev.dwell_blocks < cur.min_dwell_blocks {
        let mut s = prev.clone();
        s.dwell_blocks = dwell;
        s.last_block = block_number;
        return s;
    }
    let exited = eval_cond(&eval, cur.exit.as_deref(), factors);
    let stayed = match cur.stay.as_deref() {
        Some(s) => eval_cond(&eval, Some(s), factors),
        None => eval_cond(&eval, Some(&cur.enter), factors),
    };
    if !exited && stayed {
        let mut s = prev.clone();
        s.dwell_blocks = dwell;
        s.last_block = block_number;
        return s;
    }
    if let Some(c) = pick_enter(cfg, &eval, factors, Some(&cur.id)) {
        return make_state(
            cfg,
            Some(c),
            block_number,
            format!("enter:{}", c.id),
            evidence_for(&c.refs, factors),
        );
    }
    make_state(
        cfg,
        None,
        block_number,
        if exited {
            format!("exit:{}", cur.id)
        } else {
            format!("lost:{}", cur.id)
        },
        Vec::new(),
    )
}

/// 多 token 状态容器；状态本身仍由 `advance_token_lifecycle` 纯推进。
#[derive(Debug, Clone, Default)]
pub struct TokenLifecycleTracker {
    pub states: HashMap<String, LifecycleState>,
}

impl TokenLifecycleTracker {
    pub fn observe(
        &mut self,
        token: &str,
        cfg: &TokenLifecycleConfig,
        block_number: i64,
        factors: &FactorResults,
    ) -> LifecycleState {
        let prev = self.states.get(token).cloned();
        let next = advance_token_lifecycle(cfg, prev.as_ref(), block_number, factors);
        self.states.insert(token.to_string(), next.clone());
        next
    }

    pub fn get(&self, token: &str) -> Option<&LifecycleState> {
        self.states.get(token)
    }

    pub fn metadata_for(&self, token: &str) -> Option<Value> {
        self.states.get(token).map(|s| s.to_metadata())
    }

    pub fn clear(&mut self, token: &str) {
        self.states.remove(token);
    }
}

/// 连续类别段（按区块推进，只在切换处开新段）。
#[derive(Debug, Clone, PartialEq)]
pub struct LifecycleSegment {
    pub token_address: String,
    pub token_type: String,
    pub label: String,
    pub family: String,
    pub start_block: i64,
    /// epoch ms
    pub start_time: i64,
    pub end_block: i64,
    /// epoch ms
    pub end_time: i64,
    pub since_block: i64,
    pub rule: String,
    pub evidence: Vec<(String, Value)>,
}

/// 段构建：把逐区块状态收敛成连续类别段。
#[derive(Debug, Clone, Default)]
pub struct LifecycleSegmentBuilder {
    open: HashMap<String, LifecycleSegment>,
    completed: Vec<LifecycleSegment>,
    last: HashMap<String, (i64, i64)>,
}

impl LifecycleSegmentBuilder {
    pub fn observe(
        &mut self,
        token: &str,
        block_number: i64,
        block_time_ms: i64,
        state: &LifecycleState,
    ) {
        if let Some(last) = self.last.get(token) {
            if block_number <= last.0 {
                return; // 同块/迟到旧块不改显示
            }
        }
        self.last.insert(token.to_string(), (block_number, block_time_ms));
        if let Some(seg) = self.open.get_mut(token) {
            if seg.token_type == state.token_type {
                seg.end_block = block_number;
                seg.end_time = block_time_ms;
                return;
            }
            let old = self.open.remove(token).unwrap();
            self.completed.push(old);
        }
        self.open.insert(
            token.to_string(),
            LifecycleSegment {
                token_address: token.to_string(),
                token_type: state.token_type.clone(),
                label: state.label.clone(),
                family: state.family.clone(),
                start_block: block_number,
                start_time: block_time_ms,
                end_block: block_number,
                end_time: block_time_ms,
                since_block: state.since_block,
                rule: state.rule.clone(),
                evidence: state.evidence.clone(),
            },
        );
    }

    /// 取走已闭合的段（类别切换时产生），供持久化队列消费。
    pub fn take_completed(&mut self) -> Vec<LifecycleSegment> {
        std::mem::take(&mut self.completed)
    }

    /// 当前未闭合段（end 取最后观察点）。
    pub fn open_segment(&self, token: &str) -> Option<LifecycleSegment> {
        let mut s = self.open.get(token)?.clone();
        if let Some((b, t)) = self.last.get(token) {
            s.end_block = *b;
            s.end_time = *t;
        }
        Some(s)
    }

    /// 返回所有段（含未闭合的当前段，end 取最后观察点）。
    pub fn snapshot(&self) -> Vec<LifecycleSegment> {
        let mut out = self.completed.clone();
        for (token, seg) in &self.open {
            let mut s = seg.clone();
            if let Some((b, t)) = self.last.get(token) {
                s.end_block = *b;
                s.end_time = *t;
            }
            out.push(s);
        }
        out.sort_by(|a, b| {
            a.start_block
                .cmp(&b.start_block)
                .then_with(|| a.token_address.cmp(&b.token_address))
        });
        out
    }

    /// 收尾：取走全部段（已完成 + 未闭合终段），清空内部缓冲。
    pub fn close_all(&mut self) -> Vec<LifecycleSegment> {
        let mut out = std::mem::take(&mut self.completed);
        for (token, seg) in &self.open {
            let mut s = seg.clone();
            if let Some((b, t)) = self.last.get(token) {
                s.end_block = *b;
                s.end_time = *t;
            }
            out.push(s);
        }
        self.open.clear();
        out
    }
}

/// 从点位判据文本里提取 `tokenType == 'x'` / `tokenType == "x"` 引用的类别 id。
pub fn extract_token_type_ids(expr: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let bytes = expr.as_bytes();
    let needle = b"tokenType";
    let mut i = 0;
    while i + needle.len() <= bytes.len() {
        if &bytes[i..i + needle.len()] == needle {
            // 必须是独立标识符
            let before_ok = i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_');
            let after = i + needle.len();
            let after_ok = after >= bytes.len() || !(bytes[after].is_ascii_alphanumeric() || bytes[after] == b'_');
            if before_ok && after_ok {
                let rest = &expr[after..];
                let trimmed = rest.trim_start();
                if let Some(after_op) = trimmed.strip_prefix("==").or_else(|| trimmed.strip_prefix("===")) {
                    let a = after_op.trim_start();
                    let mut cs = a.chars();
                    if let Some(q) = cs.next().filter(|c| *c == '\'' || *c == '"') {
                        let body = &a[q.len_utf8()..];
                        if let Some(end) = body.find(q) {
                            let id = &body[..end];
                            if valid_id(id) && !out.iter().any(|x| x == id) {
                                out.push(id.to_string());
                            }
                        }
                    }
                }
            }
            i += needle.len();
        } else {
            i += 1;
        }
    }
    out
}

/// 校验点位判据里 `tokenType == "X"` 引用的类别都在分类配置里（缺类启动 fail-fast）。
pub fn validate_token_type_refs_against(
    cfg: &TokenLifecycleConfig,
    point_type_id: &str,
    expr: &str,
) -> Result<(), String> {
    let known = cfg.known_type_ids();
    for id in extract_token_type_ids(expr) {
        if !known.contains(&id) {
            return Err(format!(
                "pointType {point_type_id} 引用未定义的 tokenType: {id}（实验 tokenLifecycle 配置缺少该类别）"
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn cfg() -> TokenLifecycleConfig {
        compile_token_lifecycle_config(
            &json!({
                "fallback": "other",
                "classes": [
                    {"id":"hot","label":"高热","family":"heat","enter":"x >= 10","stay":"x >= 5","exit":"x <= 1","minDwellBlocks":2},
                    {"id":"cold","label":"冷门","family":"cold","enter":"x <= 2","minDwellBlocks":1}
                ]
            }),
            None,
        )
        .unwrap()
        .unwrap()
    }

    fn factors(x: f64) -> FactorResults {
        FactorResults::from_js_value(
            &crate::js_value::JsValue::from_fixture_json(&json!({"x": x})).unwrap(),
        )
    }

    #[test]
    fn state_machine_respects_dwell_and_exit() {
        let c = cfg();
        let s1 = advance_token_lifecycle(&c, None, 1, &factors(10.0));
        assert_eq!(s1.token_type, "hot");
        let s2 = advance_token_lifecycle(&c, Some(&s1), 2, &factors(0.0));
        assert_eq!(s2.token_type, "hot"); // minDwellBlocks=2：第二块仍保持
        let s3 = advance_token_lifecycle(&c, Some(&s2), 3, &factors(0.0));
        assert_eq!(s3.token_type, "cold"); // x<=2 命中 cold
    }

    #[test]
    fn same_and_late_blocks_do_not_change() {
        let c = cfg();
        let s1 = advance_token_lifecycle(&c, None, 5, &factors(10.0));
        assert_eq!(advance_token_lifecycle(&c, Some(&s1), 5, &factors(0.0)).token_type, "hot");
        assert_eq!(advance_token_lifecycle(&c, Some(&s1), 4, &factors(0.0)).last_block, 5);
    }

    #[test]
    fn fallback_not_sticky() {
        let c = cfg();
        let s1 = advance_token_lifecycle(&c, None, 1, &factors(6.0));
        assert_eq!(s1.token_type, "other");
        let s2 = advance_token_lifecycle(&c, Some(&s1), 2, &factors(10.0));
        assert_eq!(s2.token_type, "hot");
    }

    #[test]
    fn config_rejects_unknown_factor_and_token_type_ref() {
        let known: HashSet<String> = ["y".to_string()].into_iter().collect();
        let r = compile_token_lifecycle_config(
            &json!({"fallback":"other","classes":[{"id":"hot","label":"高热","enter":"x >= 10"}]}),
            Some(&known),
        );
        assert!(r.is_err());
        let r2 = compile_token_lifecycle_config(
            &json!({"fallback":"other","classes":[{"id":"hot","label":"高热","enter":"tokenType == 'a'"}]}),
            None,
        );
        assert!(r2.is_err());
    }

    #[test]
    fn extract_refs() {
        assert_eq!(
            extract_token_type_ids("tokenType == \"market_maker_regular\" AND x >= 5"),
            vec!["market_maker_regular".to_string()]
        );
        assert_eq!(extract_token_type_ids("tokenType == 'cold' AND x <= 1"), vec!["cold".to_string()]);
        assert_eq!(extract_token_type_ids("notTokenType == \"a\" AND tokenType >= 1"), Vec::<String>::new());
    }

    #[test]
    fn segments_merge_and_split() {
        let c = cfg();
        let mut b = LifecycleSegmentBuilder::default();
        let s1 = advance_token_lifecycle(&c, None, 1, &factors(10.0));
        b.observe("t", 1, 1000, &s1);
        let s2 = advance_token_lifecycle(&c, Some(&s1), 2, &factors(12.0));
        b.observe("t", 2, 2000, &s2);
        assert!(b.take_completed().is_empty());
        let s3 = advance_token_lifecycle(&c, Some(&s2), 3, &factors(0.0));
        assert_eq!(s3.token_type, "cold");
        b.observe("t", 3, 3000, &s3);
        let done = b.take_completed();
        assert_eq!(done.len(), 1);
        assert_eq!(done[0].token_type, "hot");
        assert_eq!(done[0].start_block, 1);
        assert_eq!(done[0].end_block, 2);
    }
}
