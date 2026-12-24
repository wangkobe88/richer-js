//! `core/block-clock.js` — backtest sub-second block clock (T308 续).
//!
//! Same-block ticks share one timestamp, adjacent blocks advance by
//! `Δblock * blockIntervalMs` (default 450ms), clamped into the block_time second
//! bucket `[secMs, secMs + 1000)`. Faithful port including:
//! - JS coercion quirks (numeric strings accepted, `Number(blockNumber)`, etc.)
//! - consecutive same-second clamp-down (gap can be 0 — no anti-same-time guard!)
//! - time regression (`secMs < lastSecMs`) still advances relative to last second
//! - `noBlock` returns the raw blockTimeMs (no floor) and leaves state untouched

use crate::error::{RicherError, RicherResult};
use crate::js;
use crate::time::TimeMs;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const DEFAULT_BLOCK_INTERVAL_MS: f64 = 450.0;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockClockStats {
    #[serde(default)]
    pub blocks: u64,
    #[serde(default)]
    pub clamp_up: u64,
    #[serde(default)]
    pub clamp_down: u64,
    #[serde(default)]
    pub reanchored: u64,
    #[serde(default)]
    pub time_regress: u64,
    #[serde(default)]
    pub no_block: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CadenceReport {
    pub ok: bool,
    pub clamp_down_ratio: f64,
    pub blocks: u64,
    pub clamp_down: u64,
}

#[derive(Debug, Clone)]
pub struct BlockClock {
    block_interval_ms: f64,
    last_block: Option<f64>,
    last_vt: Option<TimeMs>,
    stats: BlockClockStats,
}

impl Default for BlockClock {
    fn default() -> Self {
        Self::new(None).expect("default block interval is valid")
    }
}

impl BlockClock {
    /// Typed constructor. `None` means the JS default `undefined` -> 450.
    /// Valid range is the open interval `(0, 1000)`; NaN/infinity/0/1000 -> Err.
    pub fn new(block_interval_ms: Option<f64>) -> RicherResult<Self> {
        let v = block_interval_ms.unwrap_or(DEFAULT_BLOCK_INTERVAL_MS);
        if !(v > 0.0) || v >= 1000.0 {
            return Err(RicherError::Js(format!(
                "BlockClock: blockIntervalMs 须在 (0, 1000) 内，实际 {}",
                js::js_number_to_string(v)
            )));
        }
        Ok(Self {
            block_interval_ms: v,
            last_block: None,
            last_vt: None,
            stats: BlockClockStats::default(),
        })
    }

    /// JS-shaped constructor: `new BlockClock({ blockIntervalMs = 450 } = {})`.
    ///
    /// Preserves JS `ToNumber` coercion for the comparison (Q5): numeric strings
    /// such as `"250"` are accepted; `"0"`/`"1000"`/`"x"`/`null`/`false` are
    /// rejected with the original value stringified in the message. Numeric
    /// results are stored as `f64` (bit-equivalent for arithmetic).
    pub fn from_value(opts: Option<&Value>) -> RicherResult<Self> {
        let val = match opts {
            None => return Self::new(None),
            Some(Value::Null) => {
                return Err(RicherError::JsTypeError(
                    "Cannot read properties of null (reading 'blockIntervalMs')"
                        .to_string(),
                ));
            }
            Some(Value::Object(m)) => m.get("blockIntervalMs"),
            Some(_) => {
                // Destructuring a non-null primitive yields undefined -> default.
                return Self::new(None);
            }
        };
        let raw = match val {
            None => return Self::new(None),
            Some(v) if js::is_js_undefined(v) => return Self::new(None),
            Some(v) => v,
        };
        let num = js::js_number_parse(raw);
        if !(num > 0.0) || num >= 1000.0 {
            return Err(RicherError::Js(format!(
                "BlockClock: blockIntervalMs 须在 (0, 1000) 内，实际 {}",
                js::js_to_string_value(raw)
            )));
        }
        Ok(Self {
            block_interval_ms: num,
            last_block: None,
            last_vt: None,
            stats: BlockClockStats::default(),
        })
    }

    pub fn block_interval_ms(&self) -> f64 {
        self.block_interval_ms
    }

    pub fn stats(&self) -> &BlockClockStats {
        &self.stats
    }

    fn no_block(&mut self, block_time_ms: TimeMs) -> TimeMs {
        self.stats.no_block += 1;
        block_time_ms
    }

    fn step(&mut self, blk: f64, block_time_ms: f64) -> f64 {
        let sec_ms = js::js_math_floor(block_time_ms / 1000.0) * 1000.0;
        let last_block = match self.last_block {
            None => {
                self.last_block = Some(blk);
                self.last_vt = Some(sec_ms);
                self.stats.blocks += 1;
                return sec_ms;
            }
            Some(lb) if blk < lb => {
                // Block number goes backwards: re-anchor at this block's second start.
                self.stats.reanchored += 1;
                self.last_block = Some(blk);
                self.last_vt = Some(sec_ms);
                self.stats.blocks += 1;
                return sec_ms;
            }
            Some(lb) => lb,
        };
        if blk == last_block {
            return self.last_vt.unwrap_or(f64::NAN);
        }
        let last_vt = self.last_vt.unwrap_or(f64::NAN);
        let last_sec_ms = js::js_math_floor(last_vt / 1000.0) * 1000.0;
        let last_phase = last_vt - last_sec_ms;
        let s = js::js_math_max(
            0.0,
            js::js_math_round((sec_ms - last_sec_ms) / 1000.0),
        );
        if sec_ms < last_sec_ms {
            self.stats.time_regress += 1;
        }
        let mut y = last_phase + (blk - last_block) * self.block_interval_ms;
        let lo = s * 1000.0;
        let hi = (s + 1.0) * 1000.0;
        if y < lo {
            y = lo;
            self.stats.clamp_up += 1;
        } else if y >= hi {
            y = hi - 1.0;
            self.stats.clamp_down += 1;
        }
        self.last_block = Some(blk);
        self.last_vt = Some(last_sec_ms + y);
        self.stats.blocks += 1;
        self.last_vt.unwrap_or(f64::NAN)
    }

    /// Typed `timeOf(blockNumber, blockTimeMs)`. `None` = null/undefined.
    pub fn time_of(&mut self, block_number: Option<f64>, block_time_ms: TimeMs) -> TimeMs {
        match block_number {
            Some(blk) if blk.is_finite() => self.step(blk, block_time_ms),
            _ => self.no_block(block_time_ms),
        }
    }

    /// JS-shape adapter for `timeOf`: `blockNumber` comes from JSON (numbers,
    /// numeric strings, booleans, null, `$jsNumber` NaN/Infinity, ...).
    pub fn time_of_value(&mut self, block_number: Option<&Value>, block_time_ms: TimeMs) -> TimeMs {
        let raw = match block_number {
            None => return self.no_block(block_time_ms),
            Some(v) if js::is_js_nullish(v) => return self.no_block(block_time_ms),
            Some(v) => v,
        };
        let blk = js::js_number_parse(raw);
        if !blk.is_finite() {
            return self.no_block(block_time_ms);
        }
        self.step(blk, block_time_ms)
    }

    pub fn check_cadence(&self) -> CadenceReport {
        let blocks = self.stats.blocks;
        let clamp_down_ratio = if blocks > 0 {
            self.stats.clamp_down as f64 / blocks as f64
        } else {
            0.0
        };
        CadenceReport {
            ok: clamp_down_ratio <= 0.01,
            clamp_down_ratio,
            blocks,
            clamp_down: self.stats.clamp_down,
        }
    }

    /// Annotate ticks in chain order with `vt`. Only rows with non-nullish
    /// `timestamp` are annotated (`timestamp: 0` is valid). Returns write count.
    pub fn annotate(&mut self, ticks: &mut [Value]) -> usize {
        let mut n = 0usize;
        for t in ticks.iter_mut() {
            if !js::js_is_truthy(t) {
                continue;
            }
            let obj = match t.as_object_mut() {
                Some(o) => o,
                None => continue,
            };
            let ts_val = match obj.get("timestamp") {
                None => continue,
                Some(Value::Null) => continue,
                Some(v) if js::is_js_undefined(v) => continue,
                Some(v) => v.clone(),
            };
            let block_val = obj.get("block_number").cloned();
            // noBlock path: JS `timeOf` returns blockTimeMs verbatim (string/bool/
            // object preserved in `vt`); still write vt and count noBlock once.
            let is_no_block = match block_val.as_ref() {
                None => true,
                Some(v) if js::is_js_nullish(v) => true,
                Some(v) => !js::js_number_parse(v).is_finite(),
            };
            if is_no_block {
                self.stats.no_block += 1;
                obj.insert("vt".to_string(), ts_val);
            } else {
                let ts_ms = js::JsNum::from_value(&ts_val).to_number();
                let vt = self.time_of_value(block_val.as_ref(), ts_ms);
                obj.insert("vt".to_string(), js::encode_number_value(vt));
            }
            n += 1;
        }
        n
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const S: f64 = 1_700_000_000_000.0;

    fn clock(interval: Option<f64>) -> BlockClock {
        BlockClock::new(interval).unwrap()
    }

    #[test]
    fn block_clock_default_constant() {
        assert_eq!(DEFAULT_BLOCK_INTERVAL_MS, 450.0);
        assert_eq!(clock(None).block_interval_ms(), 450.0);
    }

    #[test]
    fn block_clock_ctor_guard() {
        for bad in [0.0, -1.0, 1000.0, 1500.0, f64::NAN, f64::INFINITY] {
            let err = BlockClock::new(Some(bad)).unwrap_err();
            assert!(err.to_string().starts_with("BlockClock: blockIntervalMs 须在 (0, 1000) 内，实际 "));
        }
        assert_eq!(
            BlockClock::new(Some(0.0)).unwrap_err().to_string(),
            "BlockClock: blockIntervalMs 须在 (0, 1000) 内，实际 0"
        );
        assert_eq!(
            BlockClock::new(Some(f64::NAN)).unwrap_err().to_string(),
            "BlockClock: blockIntervalMs 须在 (0, 1000) 内，实际 NaN"
        );
        assert_eq!(clock(Some(250.0)).block_interval_ms(), 250.0);
        assert_eq!(clock(Some(440.0)).block_interval_ms(), 440.0);
        // Value adapter quirks (Q5): numeric strings accepted, rejected ones stringify original.
        assert_eq!(BlockClock::from_value(Some(&json!({"blockIntervalMs": "250"}))).unwrap().block_interval_ms(), 250.0);
        assert_eq!(BlockClock::from_value(Some(&json!({"blockIntervalMs": "450"}))).unwrap().block_interval_ms(), 450.0);
        assert_eq!(
            BlockClock::from_value(Some(&json!({"blockIntervalMs": "0"}))).unwrap_err().to_string(),
            "BlockClock: blockIntervalMs 须在 (0, 1000) 内，实际 0"
        );
        assert_eq!(
            BlockClock::from_value(Some(&json!({"blockIntervalMs": "1000"}))).unwrap_err().to_string(),
            "BlockClock: blockIntervalMs 须在 (0, 1000) 内，实际 1000"
        );
        assert_eq!(
            BlockClock::from_value(Some(&json!({"blockIntervalMs": "x"}))).unwrap_err().to_string(),
            "BlockClock: blockIntervalMs 须在 (0, 1000) 内，实际 x"
        );
        assert_eq!(
            BlockClock::from_value(Some(&json!({"blockIntervalMs": null}))).unwrap_err().to_string(),
            "BlockClock: blockIntervalMs 须在 (0, 1000) 内，实际 null"
        );
        // JS quirks: true -> 1 accepted; false -> 0 rejected; "" -> 0 rejected;
        // [] -> 0 rejected; [250] -> 250 accepted; {} -> NaN rejected.
        assert_eq!(BlockClock::from_value(Some(&json!({"blockIntervalMs": true}))).unwrap().block_interval_ms(), 1.0);
        assert_eq!(BlockClock::from_value(Some(&json!({"blockIntervalMs": [250]}))).unwrap().block_interval_ms(), 250.0);
        assert_eq!(BlockClock::from_value(Some(&json!({"blockIntervalMs": false}))).unwrap_err().to_string(),
                   "BlockClock: blockIntervalMs 须在 (0, 1000) 内，实际 false");
        assert_eq!(BlockClock::from_value(Some(&json!({"blockIntervalMs": []}))).unwrap_err().to_string(),
                   "BlockClock: blockIntervalMs 须在 (0, 1000) 内，实际 ");
        assert_eq!(BlockClock::from_value(Some(&json!({"blockIntervalMs": {}}))).unwrap_err().to_string(),
                   "BlockClock: blockIntervalMs 须在 (0, 1000) 内，实际 [object Object]");
        assert_eq!(BlockClock::from_value(Some(&json!({}))).unwrap().block_interval_ms(), 450.0);
        assert_eq!(BlockClock::from_value(None).unwrap().block_interval_ms(), 450.0);
    }

    #[test]
    fn block_clock_truth_table() {
        let mut c = clock(None);
        assert_eq!(c.time_of(Some(100.0), S), S);
        assert_eq!(c.time_of(Some(100.0), S), S);
        assert_eq!(c.stats().blocks, 1);
        assert_eq!(c.time_of(Some(101.0), S), S + 450.0);
        assert_eq!(c.time_of(Some(102.0), S), S + 900.0);
        assert_eq!(c.time_of(Some(103.0), S), S + 999.0);
        assert_eq!(c.stats().clamp_down, 1);
        assert_eq!(c.time_of(Some(104.0), S + 1000.0), S + 1449.0);
        assert_eq!(c.stats().blocks, 5);
    }

    #[test]
    fn block_clock_second_boundary_clamps() {
        let mut c = clock(None);
        assert_eq!(c.time_of(Some(200.0), S), S);
        assert_eq!(c.time_of(Some(201.0), S), S + 450.0);
        assert_eq!(c.time_of(Some(202.0), S + 1000.0), S + 1000.0);
        assert_eq!(c.stats().clamp_up, 1);
        assert_eq!(c.time_of(Some(203.0), S + 1000.0), S + 1450.0);
        assert_eq!(
            (c.time_of(Some(203.0), S + 1000.0) / 1000.0).floor() * 1000.0,
            S + 1000.0
        );
    }

    #[test]
    fn block_clock_consecutive_clamp_down_zero_gap() {
        let mut c = clock(None);
        let seq: Vec<f64> = (100..=105).map(|b| c.time_of(Some(b as f64), S)).collect();
        assert_eq!(
            seq,
            vec![S, S + 450.0, S + 900.0, S + 999.0, S + 999.0, S + 999.0]
        );
        assert_eq!(seq[4] - seq[3], 0.0);
        assert_eq!(seq[5] - seq[4], 0.0);
        assert_eq!(c.stats().blocks, 6);
        assert_eq!(c.stats().clamp_down, 3);
        assert_eq!(c.stats().clamp_up, 0);

        let mut c2 = clock(None);
        for b in 100..=104 {
            c2.time_of(Some(b as f64), S);
        }
        assert_eq!(c2.time_of(Some(105.0), S + 1000.0), S + 1449.0);
        assert_eq!(c2.stats().clamp_down, 2);
        assert_eq!(c2.stats().blocks, 6);
    }

    #[test]
    fn block_clock_reanchor_and_time_regress() {
        let mut c = clock(None);
        c.time_of(Some(300.0), S);
        c.time_of(Some(301.0), S);
        assert_eq!(c.time_of(Some(299.0), S + 5000.0), S + 5000.0);
        assert_eq!(c.stats().reanchored, 1);

        let mut c2 = clock(None);
        assert_eq!(c2.time_of(Some(400.0), S + 1000.0), S + 1000.0);
        let vt = c2.time_of(Some(401.0), S);
        assert_eq!(vt, S + 1450.0);
        assert_eq!(c2.stats().time_regress, 1);
        assert!(vt >= S + 1000.0);

        // First block anchored at second start -> same-second next block is +450 (no clamp).
        let mut c3 = clock(None);
        assert_eq!(c3.time_of(Some(500.0), S + 1000.0), S + 1000.0);
        assert_eq!(c3.time_of(Some(501.0), S + 1000.0), S + 1450.0);

        // timeRegress with lastPhase=999: regressed block lands at same lastVt (gap=0).
        let mut c4 = clock(None);
        c4.time_of(Some(10.0), S);
        c4.time_of(Some(11.0), S);
        c4.time_of(Some(12.0), S); // S+900 (lastPhase 900)
        assert_eq!(c4.time_of(Some(13.0), S), S + 999.0); // clampDown lastPhase 999
        let vt = c4.time_of(Some(14.0), S - 1000.0); // regress secMs, s=0, y=999+450 clampDown -> hi-1
        assert_eq!(vt, S + 999.0);
        assert_eq!(c4.stats().time_regress, 1);
        assert_eq!(c4.stats().clamp_down, 2);
    }

    #[test]
    fn block_clock_null_block_is_stateless() {
        let mut c = clock(None);
        let before = c.stats().clone();
        assert_eq!(c.time_of(None, S + 123.0), S + 123.0);
        assert_eq!(c.time_of_value(None, S + 456.0), S + 456.0);
        assert_eq!(c.time_of(Some(f64::NAN), S + 7.0), S + 7.0);
        assert_eq!(c.time_of_value(Some(&json!(null)), S + 123.0), S + 123.0);
        assert_eq!(c.time_of_value(Some(&json!({"$jsNumber": "NaN"})), S + 7.0), S + 7.0);
        assert_eq!(c.stats().no_block, 5);
        assert_eq!(c.stats().blocks, before.blocks);
        assert!(c.last_block.is_none());

        // "" and false coerce to 0 -> normal branch; first anchors at S.
        let mut c2 = clock(None);
        assert_eq!(c2.time_of_value(Some(&json!("")), S + 9.0), S);
        assert_eq!(c2.time_of_value(Some(&json!(false)), S + 10.0), S);
        assert_eq!(c2.stats().no_block, 0);
        assert_eq!(c2.stats().blocks, 1);
        assert_eq!(c2.time_of_value(Some(&json!("100")), S), S + 999.0); // block 100 on lastBlock 0, same second
        assert_eq!(c2.stats().clamp_down, 1);
        assert_eq!(c2.time_of_value(Some(&json!("abc")), S + 77.0), S + 77.0);
        assert_eq!(c2.stats().no_block, 1);
    }

    #[test]
    fn block_clock_check_cadence_boundaries() {
        let mut c = clock(None);
        assert_eq!(
            c.check_cadence(),
            CadenceReport { ok: true, clamp_down_ratio: 0.0, blocks: 0, clamp_down: 0 }
        );
        // Construct synthetic stats to test boundary (1% inclusive).
        for (blocks, clamp_down, ok) in [
            (100u64, 1u64, true),
            (100, 2, false),
            (200, 2, true),
            (200, 3, false),
        ] {
            c.stats = BlockClockStats { blocks, clamp_down, ..Default::default() };
            let r = c.check_cadence();
            assert_eq!(r.ok, ok, "blocks={blocks} clampDown={clamp_down}");
            assert_eq!(r.blocks, blocks);
            assert_eq!(r.clamp_down, clamp_down);
            assert_eq!(r.clamp_down_ratio, clamp_down as f64 / blocks as f64);
        }
    }

    #[test]
    fn block_clock_annotate_skips_bad_rows() {
        let mut c = clock(None);
        let mut ticks = vec![
            json!(null),
            json!({"timestamp": null, "block_number": 1}),
            json!({"block_number": 2}), // missing timestamp -> skip, no noBlock
            json!({"timestamp": 0, "block_number": 3}),
            json!({"timestamp": S, "block_number": 100}),
            json!({"timestamp": S, "block_number": 100}),
            json!({"timestamp": S + 123.0, "block_number": null}),
        ];
        let n = c.annotate(&mut ticks);
        assert_eq!(n, 4);
        assert!(ticks[0].is_null());
        assert!(ticks[1].get("vt").is_none());
        assert!(ticks[2].get("vt").is_none());
        // timestamp 0 valid -> first block at 0 second start -> 0
        assert_eq!(ticks[3]["vt"], json!(0));
        assert_eq!(ticks[4]["vt"].as_f64(), Some(S));
        assert_eq!(ticks[5]["vt"].as_f64(), Some(S));
        // noBlock row gets vt=timestamp and counts noBlock
        assert_eq!(ticks[6]["vt"].as_f64(), Some(S + 123.0));
        assert_eq!(c.stats().no_block, 1);
        assert_eq!(c.stats().blocks, 2); // block 3, block 100 first; second same block no count
        // Re-annotate same tick overwrites vt (same value)
        let n2 = c.annotate(&mut ticks[4..5]);
        assert_eq!(n2, 1);
        assert_eq!(ticks[4]["vt"].as_f64(), Some(S));
    }

    #[test]
    fn block_clock_random_streams_converge() {
        fn mulberry32(seed: u32) -> impl FnMut() -> f64 {
            let mut a = seed;
            move || {
                a = a.wrapping_add(0x6D2B_79F5);
                let mut t = a;
                t = (t ^ (t >> 15)).wrapping_mul(t | 1);
                t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
                ((t ^ (t >> 14)) as f64) / 4_294_967_296.0
            }
        }
        let mut rand = mulberry32(20261206);
        let mut all_sec_ok = true;
        let mut mono = true;
        let mut gap_ok = true;
        let mut converge_ok = true;
        let mut min_gap = f64::INFINITY;
        let mut max_off_after20 = 0.0f64;
        let mut total_clamp_up = 0u64;
        let mut total_clamp_down = 0u64;
        for _run in 0..200 {
            let mut c = clock(None);
            let p0 = rand() * 1000.0;
            let mut truth = S + p0;
            let mut prev_vt = f64::NEG_INFINITY;
            let mut offs: Vec<f64> = Vec::with_capacity(400);
            for k in 0..400 {
                let vt = c.time_of(Some((1000 + k) as f64), (truth / 1000.0).floor() * 1000.0);
                if (vt / 1000.0).floor() != (truth / 1000.0).floor() {
                    all_sec_ok = false;
                }
                if vt < prev_vt {
                    mono = false;
                }
                if k > 0 {
                    let g = vt - prev_vt;
                    if g < 400.0 {
                        gap_ok = false;
                    }
                    if g < min_gap {
                        min_gap = g;
                    }
                }
                offs.push((truth - vt).abs());
                prev_vt = vt;
                truth += 450.0 + (rand() - 0.5) * 2.0;
            }
            for o in &offs[20..] {
                if *o > max_off_after20 {
                    max_off_after20 = *o;
                }
                if *o >= 60.0 {
                    converge_ok = false;
                }
            }
            total_clamp_up += c.stats().clamp_up;
            total_clamp_down += c.stats().clamp_down;
        }
        assert!(all_sec_ok);
        assert!(mono);
        assert!(gap_ok);
        assert!(converge_ok);
        assert_eq!(min_gap, 449.0);
        assert_eq!(max_off_after20, 54.910400390625);
        assert_eq!(total_clamp_up, 675);
        assert_eq!(total_clamp_down, 85);
    }

    #[test]
    fn block_clock_stall_stream_protocol_cadence() {
        const N: usize = 20000;
        const STALL_EVERY: usize = 400;
        let mut stall = Vec::with_capacity(N);
        let mut t = S + 300.0;
        let mut extra = 0.0;
        for b in 0..N {
            stall.push(((70_000_000 + b) as f64, ((t + extra) / 1000.0).floor() * 1000.0));
            t += 450.0;
            if (b + 1) % STALL_EVERY == 0 {
                extra += 1000.0;
            }
        }
        let avg_interval = (stall[N - 1].1 - stall[0].1)
            / ((stall[N - 1].0 - stall[0].0).abs());
        assert!(avg_interval > 452.0 && avg_interval < 453.0);

        let run = |interval: Option<f64>, data: &[(f64, f64)]| -> (BlockClock, f64) {
            let mut c = match interval {
                None => clock(None),
                Some(v) => BlockClock::new(Some(v)).unwrap(),
            };
            let mut prev: Option<f64> = None;
            let mut min_gap = f64::INFINITY;
            for (b, ts) in data {
                let vt = c.time_of(Some(*b), *ts);
                if let Some(p) = prev {
                    min_gap = min_gap.min(vt - p);
                }
                prev = Some(vt);
            }
            (c, min_gap)
        };
        let (proto, min_gap) = run(None, &stall);
        assert_eq!(proto.block_interval_ms(), DEFAULT_BLOCK_INTERVAL_MS);
        assert_eq!(proto.stats().clamp_down, 0);
        assert!(min_gap >= 450.0);
        assert!(proto.stats().clamp_up >= (N / STALL_EVERY) as u64);
        assert!(proto.stats().clamp_up <= 20 * (N / STALL_EVERY) as u64);
        assert!(proto.check_cadence().ok);
        assert_eq!(proto.stats().blocks, N as u64);
        assert_eq!(proto.stats().clamp_up, 199);

        let (avg_run, avg_min_gap) = run(Some(avg_interval), &stall);
        let rep = avg_run.check_cadence();
        assert!(!rep.ok);
        assert!(rep.clamp_down_ratio > 0.01);
        assert_eq!(avg_run.stats().clamp_down, 950);
        assert_eq!(rep.clamp_down_ratio, 0.0475);
        assert_eq!(avg_min_gap, 403.970458984375);
    }

    #[test]
    fn block_clock_fast_stream_440() {
        let mut fast = Vec::with_capacity(8000);
        let mut t = S + 300.0;
        for b in 0..8000 {
            fast.push(((80_000_000 + b) as f64, (t / 1000.0).floor() * 1000.0));
            t += 440.0;
        }
        let run = |interval: Option<f64>| -> CadenceReport {
            let mut c = match interval {
                None => clock(None),
                Some(v) => BlockClock::new(Some(v)).unwrap(),
            };
            for (b, ts) in &fast {
                c.time_of(Some(*b), *ts);
            }
            c.check_cadence()
        };
        let r450 = run(None);
        assert!(!r450.ok);
        assert_eq!(r450.clamp_down, 958);
        assert_eq!(r450.clamp_down_ratio, 0.11975);
        let r440 = run(Some(440.0));
        assert!(r440.ok);
        assert_eq!(r440.clamp_down, 0);
    }

    #[test]
    fn block_clock_quirk_js_coercion() {
        // timeOf('100', S) via Number() accepted; 'abc' -> noBlock.
        let mut c = clock(None);
        assert_eq!(c.time_of_value(Some(&json!("100")), S), S);
        let vt = c.time_of_value(Some(&json!("abc")), S + 5.0);
        assert_eq!(vt, S + 5.0);
        assert_eq!(c.stats().no_block, 1);
        // BlockClock with string interval behaves like numeric 250.
        let mut cs = BlockClock::from_value(Some(&json!({"blockIntervalMs": "250"}))).unwrap();
        assert_eq!(cs.time_of(Some(100.0), S), S);
        assert_eq!(cs.time_of(Some(101.0), S), S + 250.0);
    }

    #[test]
    fn block_clock_serde_camel_case() {
        let mut c = clock(None);
        c.time_of(Some(100.0), S);
        c.time_of(Some(101.0), S);
        let stats = serde_json::to_value(c.stats()).unwrap();
        for key in ["blocks", "clampUp", "clampDown", "reanchored", "timeRegress", "noBlock"] {
            assert!(stats.get(key).is_some(), "missing {key}");
        }
        let cad = serde_json::to_value(c.check_cadence()).unwrap();
        for key in ["ok", "clampDownRatio", "blocks", "clampDown"] {
            assert!(cad.get(key).is_some(), "missing {key}");
        }
    }
    #[test]
    fn block_clock_ctor_opts_null_undefined() {
        // `= {}` default: missing/undefined/primitive/array -> default 450
        let err = BlockClock::from_value(Some(&json!(null))).unwrap_err();
        assert_eq!(err.js_name(), "TypeError");
        assert_eq!(
            err.to_string(),
            "Cannot read properties of null (reading 'blockIntervalMs')"
        );
        assert_eq!(BlockClock::from_value(None).unwrap().block_interval_ms(), 450.0);
        for v in [
            json!({"$jsUndefined": true}),
            json!(5),
            json!("x"),
            json!(true),
            json!([]),
        ] {
            let c = BlockClock::from_value(Some(&v)).unwrap();
            assert_eq!(c.block_interval_ms(), 450.0);
        }
    }
    #[test]
    fn block_clock_annotate_noblock_preserves_raw_timestamp() {
        let mut c = BlockClock::default();
        let mut ticks = vec![
            json!({"block_number": null, "timestamp": "1700000000123"}),
            json!({"timestamp": false}),
            json!({"block_number": 100, "timestamp": 1700000000000_i64}),
        ];
        assert_eq!(c.annotate(&mut ticks), 3);
        // noBlock returns blockTimeMs verbatim (string / bool preserved), not coerced f64
        assert_eq!(ticks[0]["vt"], json!("1700000000123"));
        assert_eq!(ticks[1]["vt"], json!(false));
        assert_eq!(ticks[2]["vt"].as_f64(), Some(1_700_000_000_000.0));
        assert_eq!(c.stats().no_block, 2);
        assert_eq!(c.stats().blocks, 1);
    }
}
