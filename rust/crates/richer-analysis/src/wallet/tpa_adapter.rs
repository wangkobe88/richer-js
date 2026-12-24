//! Real O-2 implementations wired into `tpa_io` traits.

use richer_strategy::JsVal;

use crate::tpa_io::{WalletProfileBuilder, WalletScorer};
use crate::wallet::classifier::{compute_zhuang_retail, compute_zhuang_retail_ratio};
use crate::wallet::profile_builder::build_profile_from_ticks;
use crate::wallet::scorer::score_token_from_holders;

/// Real `wallet-profile-builder.js` implementation (`buildProfileFromTicks`).
#[derive(Debug, Default, Clone, Copy)]
pub struct RealWalletProfileBuilder;

impl WalletProfileBuilder for RealWalletProfileBuilder {
    fn build_profile_from_ticks(
        &mut self,
        ticks: &[JsVal],
        token_profiles: &[(String, JsVal)],
        large_trade_bnb: f64,
        as_of_ms: f64,
    ) -> Result<JsVal, String> {
        let ticks_val = JsVal::array(ticks.to_vec());
        let pairs: Vec<JsVal> = token_profiles
            .iter()
            .map(|(k, v)| JsVal::array(vec![JsVal::String(k.clone()), v.clone()]))
            .collect();
        let tp_val = JsVal::object_pairs([("$jsMap", JsVal::array(pairs))]);
        let opts = JsVal::object_pairs([
            ("largeTradeBnb", JsVal::Number(large_trade_bnb)),
            ("asOfMs", JsVal::Number(as_of_ms)),
        ]);
        build_profile_from_ticks(&ticks_val, &tp_val, &opts)
    }
}

/// Real `wallet-scorer.js` implementation (scoreV1 / computeZhuangRetail / ratio).
#[derive(Debug, Default, Clone, Copy)]
pub struct RealWalletScorer;

impl WalletScorer for RealWalletScorer {
    fn score_token_from_holders(
        &mut self,
        wallet_profiles: &mut Vec<JsVal>,
        wallet_holding_pct: &JsVal,
        wallet_score: &JsVal,
        params_override: &JsVal,
    ) -> Result<JsVal, String> {
        let holding = JsVal::object_pairs([("walletHoldingPct", wallet_holding_pct.clone())]);
        score_token_from_holders(
            wallet_profiles.as_mut_slice(),
            &holding,
            wallet_score,
            params_override,
            None,
        )
    }

    fn compute_zhuang_retail(&mut self, wallet_profiles: &[JsVal]) -> JsVal {
        compute_zhuang_retail(&JsVal::array(wallet_profiles.to_vec()), None)
    }

    fn compute_zhuang_retail_ratio(&mut self, zhuang_retail: &JsVal) -> JsVal {
        compute_zhuang_retail_ratio(zhuang_retail)
    }
}
