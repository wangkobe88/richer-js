//! Production `GateServices` construction (M3 `BuyPointCheckService` /
//! `CheatCheckService` / `TpaGateService` wrapped in `AnalysisGateServices`).
//!
//! Mirrors JS `_initializeDataSources` step 7/8/18: config sections come from
//! the merged ws config (`cheatCheck`/`buyPointCheck`), enabled/factor-mode
//! flags come from the resolved strategy pack modules, and TPA config comes
//! from `experiment.config.tpaGate`.

use serde_json::{Map, Value};

use richer_analysis::buy_point::service::{
    BuyPointCheckService, DbClient, NoopDb, ServiceDeps as BpDeps,
};
use richer_analysis::cheat_service::{
    CheatCheckService, CheatDb, ServiceDeps as CheatDeps,
};
use richer_analysis::tpa_io::TpaDeps;
use richer_analysis::tpa_service::TpaGateService;
use richer_strategy::JsVal;

use crate::r#abstract::gate_orchestrator::{
    AnalysisGateServices, FactorChecksPreBuyJudge, GateServices, GateServicesFactory,
};
use crate::r#abstract::lifecycle::jsval_to_json;
use crate::r#abstract::live::adapters::prod::analysis_db::AnalysisDbAdapter;
use crate::r#abstract::live::adapters::prod::postgrest::PostgrestStore;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct GateModuleFlags {
    pub cheat_check: bool,
    pub act_front_gate: bool,
    pub buy_point_check: bool,
    pub factor_check: bool,
    pub cheat_factor_mode: bool,
    pub buy_point_factor_mode: bool,
}

impl GateModuleFlags {
    /// Derive flags from a resolved strategy pack `modules` object
    /// (`_packMod` = key present; `_packFactor` = value === "v2").
    pub fn from_pack_modules(modules: Option<&Value>) -> Self {
        let get = |k: &str| modules.and_then(|m| m.get(k));
        let present = |k: &str| get(k).map(|v| !v.is_null()).unwrap_or(false);
        let is_v2 = |k: &str| get(k).and_then(|v| v.as_str()) == Some("v2");
        Self {
            cheat_check: present("cheatCheck"),
            act_front_gate: present("actFrontGate"),
            buy_point_check: present("buyPointCheck"),
            factor_check: present("factorCheck"),
            cheat_factor_mode: is_v2("cheatCheck"),
            buy_point_factor_mode: is_v2("buyPointCheck"),
        }
    }
}

fn section_object(ws_merged: &Value, key: &str) -> Map<String, Value> {
    ws_merged
        .get(key)
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default()
}

/// Build the unified v2 production gate services with the default no-op DB
/// seam (tests / pure construction). Production wiring uses
/// [`build_production_gate_services_with_db`].
pub fn build_production_gate_services(
    ws_merged: &Value,
    flags: &GateModuleFlags,
    experiment_config: &Value,
) -> Result<AnalysisGateServices, String> {
    build_production_gate_services_with_db(ws_merged, flags, experiment_config, None)
}

/// Build the unified v2 production gate services, wiring the M3 `DbClient` /
/// `CheatDb` seams to `AnalysisDbAdapter` over `PostgrestStore` when provided.
/// `arb_bot_wallets` is left `None` so the service loads the roster from
/// `gmgn_wallet_profiles` via the DB seam (JS parity), never a forced empty set.
pub fn build_production_gate_services_with_db(
    ws_merged: &Value,
    flags: &GateModuleFlags,
    experiment_config: &Value,
    db: Option<AnalysisDbAdapter>,
) -> Result<AnalysisGateServices, String> {
    let mut cheat_cfg = section_object(ws_merged, "cheatCheck");
    cheat_cfg.insert("enabled".to_string(), Value::Bool(flags.cheat_check));
    let cheat_cfg_js = JsVal::from_json_value(&Value::Object(cheat_cfg));
    let cheat_db: Option<Box<dyn CheatDb>> =
        db.clone().map(|d| Box::new(d) as Box<dyn CheatDb>);
    let cheat = CheatCheckService::new(
        &cheat_cfg_js,
        CheatDeps {
            factor_mode: flags.cheat_factor_mode,
            db: cheat_db,
            ..Default::default()
        },
    )
    .map_err(|e| format!("CheatCheckService 构造失败: {}", e.message))?;

    let mut bp_cfg = section_object(ws_merged, "buyPointCheck");
    bp_cfg.insert("enabled".to_string(), Value::Bool(flags.buy_point_check));
    let mut fc_cfg = bp_cfg
        .get("factorCheck")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();
    fc_cfg.insert("enabled".to_string(), Value::Bool(flags.factor_check));
    bp_cfg.insert("factorCheck".to_string(), Value::Object(fc_cfg));
    let bp_cfg_js = JsVal::from_json_value(&Value::Object(bp_cfg));
    let bp_db: Box<dyn DbClient> = match db {
        Some(d) => Box::new(d),
        None => Box::new(NoopDb),
    };
    let bp = BuyPointCheckService::new(
        &bp_cfg_js,
        BpDeps {
            factor_mode: flags.buy_point_factor_mode,
            prebuy_judge: Some(Box::new(FactorChecksPreBuyJudge)),
            arb_bot_wallets: None,
            db: bp_db,
            ..Default::default()
        },
    );

    let tpa_cfg = experiment_config
        .get("tpaGate")
        .cloned()
        .unwrap_or_else(|| Value::Object(Map::new()));
    let mut tpa_deps = TpaDeps::default();
    tpa_deps.clock = Box::new(richer_core::SystemClock);
    tpa_deps.align_classified_as_of = true;
    let tpa = TpaGateService::new(&JsVal::from_json_value(&tpa_cfg), tpa_deps)?;

    Ok(AnalysisGateServices {
        buy_point: bp,
        cheat,
        tpa: Some(tpa),
    })
}


/// Production dynamic `GateServices` factory: the engine invokes it after
/// resolving the strategy pack, so `GateModuleFlags` come from the real pack
/// `modules` object (never build-time all-false defaults) and the DB seam is
/// wired to `AnalysisDbAdapter` over the shared `PostgrestStore`. Construction
/// performs zero DB/network I/O (queries happen lazily when a gate runs).
pub struct ProdGateServicesFactory {
    pub store: PostgrestStore,
    /// Dry-run: pass the no-op DB seam so `BuyPointCheckService`'s constructor
    /// arb-bot preload performs zero DB/network I/O. Flags still come from the
    /// resolved pack modules. Non-dry-run wires `AnalysisDbAdapter` (constructor
    /// preload GET matches JS `_loadArbBotWallets` fire-and-forget).
    pub dry_run: bool,
}

impl ProdGateServicesFactory {
    pub fn build_analysis(
        &self,
        ws_merged: &Value,
        modules: Option<&Value>,
        experiment_config: &Value,
    ) -> Result<AnalysisGateServices, String> {
        let flags = GateModuleFlags::from_pack_modules(modules);
        let db = if self.dry_run {
            None
        } else {
            Some(AnalysisDbAdapter::new(self.store.clone()))
        };
        build_production_gate_services_with_db(ws_merged, &flags, experiment_config, db)
    }
}

impl GateServicesFactory for ProdGateServicesFactory {
    fn create(
        &self,
        ws_merged: &Value,
        modules: Option<&richer_strategy::JsVal>,
        experiment_config: &Value,
    ) -> Result<Box<dyn GateServices>, String> {
        let modules_json = modules.map(jsval_to_json);
        let services = self.build_analysis(ws_merged, modules_json.as_ref(), experiment_config)?;
        Ok(Box::new(services))
    }
}
