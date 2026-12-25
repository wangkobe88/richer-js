//! Unique FA `FactorMap` → strategy `FactorResults` adapter
//! (abstract-engine-mechanisms.md §10.1 / §15.1, point-type-routing §7.4).
//!
//! Every buy fire frame, FP-retry frame and premise confirm/scan frame converts
//! exactly once; 29 point-type classification, snapshot, unified gate layer,
//! FP/AF/cheat/BP and `trendFactors` all share the same `FactorResults`.
//!
//! Mapping semantics:
//! - `Number(f64)` → `JsValue::Number` (NaN / ±Inf preserved, `-0` preserved)
//! - `Str` / `StrOwned` → `JsValue::String`
//! - `Bool` → `JsValue::Bool`
//! - `Null` → `JsValue::Null`
//! - `Undefined` → `JsValue::Undefined`
//! - missing keys are NOT inserted
//! - key order = `FactorMap` insertion order (`FactorObject::from_entries`)
//!
//! No `FactorMap` / JSON reconstruction inside consumers; zero DB/clock.

use std::borrow::Cow;

use richer_fa::types::{FactorMap, FactorValue};
use richer_strategy::{FactorObject, FactorResults, JsValue};

/// Stable adapter entrypoint: convert a FA `FactorMap` into the strategy
/// `FactorResults` object (insertion order preserved, no key reordering).
pub fn adapter_for_frame(map: &FactorMap) -> FactorResults {
    let mut entries: Vec<(Cow<'static, str>, JsValue)> = Vec::with_capacity(map.fields.len());
    for (key, value) in map.fields.iter() {
        let converted = match value {
            FactorValue::Number(n) => JsValue::Number(*n),
            FactorValue::Bool(b) => JsValue::Bool(*b),
            FactorValue::Str(s) => JsValue::String((*s).to_string()),
            FactorValue::StrOwned(s) => JsValue::String(s.clone()),
            FactorValue::Null => JsValue::Null,
            FactorValue::Undefined => JsValue::Undefined,
        };
        // FactorMap keys are static `Cow::Borrowed` literals for every literal
        // factor key: reuse them without allocating a String per key.
        let k: Cow<'static, str> = match key {
            Cow::Borrowed(s) => Cow::Borrowed(*s),
            Cow::Owned(s) => Cow::Owned(s.clone()),
        };
        entries.push((k, converted));
    }
    FactorResults::Object(FactorObject::from_cow_entries(entries))
}

/// Counter proving "exactly one conversion per evaluation frame".
///
/// `begin_frame` starts a frame; `adapter_for_frame_counted` records one
/// conversion in the current frame (or in an implicit frame when none was
/// opened). `assert_one_per_frame` / `frame_conversion_counts` let callers
/// check the invariant per frame.
#[derive(Debug, Default, Clone)]
pub struct ConversionCounter {
    current_frame: Option<Vec<u64>>,
    completed_frames: Vec<Vec<u64>>,
    total_conversions: u64,
    frames_started: u64,
}

impl ConversionCounter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Start a new evaluation frame (new conversion counter slot).
    pub fn begin_frame(&mut self) {
        if let Some(prev) = self.current_frame.take() {
            self.completed_frames.push(prev);
        }
        self.current_frame = Some(Vec::new());
        self.frames_started += 1;
    }

    /// Record a conversion in the current frame (starts an implicit frame if none).
    pub fn record_conversion(&mut self) -> usize {
        if self.current_frame.is_none() {
            self.begin_frame();
        }
        self.total_conversions += 1;
        match &mut self.current_frame {
            Some(slot) => {
                slot.push(1);
                slot.iter().sum::<u64>() as usize
            }
            None => 1,
        }
    }

    pub fn current_frame_conversions(&self) -> u64 {
        match &self.current_frame {
            Some(slots) => slots.iter().sum(),
            None => 0,
        }
    }

    /// Finish the current frame and return its per-conversion slots.
    pub fn end_frame(&mut self) -> Vec<u64> {
        match self.current_frame.take() {
            Some(slots) => {
                self.completed_frames.push(slots.clone());
                slots
            }
            None => Vec::new(),
        }
    }

    pub fn total_conversions(&self) -> u64 {
        self.total_conversions
    }

    /// Number of tracked frames (current + completed).
    pub fn frame_count(&self) -> usize {
        self.completed_frames.len() + usize::from(self.current_frame.is_some())
    }

    /// Completed frame conversion counts (in completion order).
    pub fn completed_frame_counts(&self) -> Vec<u64> {
        self.completed_frames
            .iter()
            .map(|slots| slots.iter().sum())
            .collect()
    }

    /// Invariant check: every completed frame converted exactly once.
    pub fn assert_one_per_frame(&self) -> Result<(), String> {
        for (idx, slots) in self.completed_frames.iter().enumerate() {
            let count: u64 = slots.iter().sum();
            if count != 1 {
                return Err(format!(
                    "frame #{idx} converted {count} times (expected exactly 1)"
                ));
            }
        }
        // Also validate the currently open frame (not yet `end_frame`d).
        if let Some(slots) = &self.current_frame {
            let count: u64 = slots.iter().sum();
            if count != 1 {
                return Err(format!(
                    "open frame converted {count} times (expected exactly 1)"
                ));
            }
        }
        Ok(())
    }
}

/// Conversion recorded against the counter.
pub fn adapter_for_frame_counted(
    map: &FactorMap,
    counter: &mut ConversionCounter,
) -> FactorResults {
    counter.record_conversion();
    adapter_for_frame(map)
}

/// One evaluation frame: the single shared `FactorResults` for a fire / retry /
/// premise-confirm tick. Consumers borrow `&FactorResults`; they never rebuild
/// from the FA map.
#[derive(Debug, Clone)]
pub struct EvalFrame {
    factors: FactorResults,
    token_address: Option<String>,
}

impl EvalFrame {
    /// Build a frame from the FA fire `FactorMap` (records one conversion).
    pub fn from_fa_fire_map(map: &FactorMap, counter: &mut ConversionCounter) -> Self {
        let factors = adapter_for_frame_counted(map, counter);
        Self {
            factors,
            token_address: None,
        }
    }

    /// Build a frame from a FA fire map attributed to a token.
    pub fn from_fa_fire_map_for_token(
        map: &FactorMap,
        token_address: impl Into<String>,
        counter: &mut ConversionCounter,
    ) -> Self {
        let mut frame = Self::from_fa_fire_map(map, counter);
        frame.token_address = Some(token_address.into());
        frame
    }

    pub fn factors(&self) -> &FactorResults {
        &self.factors
    }

    pub fn into_factors(self) -> FactorResults {
        self.factors
    }

    pub fn token_address(&self) -> Option<&str> {
        self.token_address.as_deref()
    }
}

/// Inspect a converted `FactorResults` entry by key (test / metadata helper).
pub fn factor_results_get<'a>(results: &'a FactorResults, key: &str) -> Option<&'a JsValue> {
    match results {
        FactorResults::Object(obj) => obj.get_str(key),
        FactorResults::Map(entries) => entries
            .iter()
            .find(|(k, _)| matches!(k, JsValue::String(s) if s == key))
            .map(|(_, v)| v),
        _ => None,
    }
}

/// Ordered key list of a converted object (for key-order parity assertions).
pub fn factor_results_keys(results: &FactorResults) -> Vec<String> {
    match results {
        FactorResults::Object(obj) => obj.iter().map(|(k, _)| k.to_string()).collect(),
        FactorResults::Map(entries) => entries
            .iter()
            .map(|(k, _)| match k {
                JsValue::String(s) => s.clone(),
                other => format!("{other:?}"),
            })
            .collect(),
        _ => Vec::new(),
    }
}
