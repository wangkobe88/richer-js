//! Main-loop interval registration & timer dispatch (§2.4 `_runMainLoop`,
//! §6.6 scan drivers, §6.8 external retry). All timers go through the injected
//! `TimerScheduler`; `run_main_loop` returns immediately after registration (B4).

use richer_core::timer::{FiredTimer, TimerKind};

use crate::r#abstract::lifecycle::{AbstractEngine, EngineError, EngineTaskKind};

impl AbstractEngine {
    /// Register a repeating engine interval (implemented as self-rearming timer).
    pub fn register_interval(&mut self, name: &str, delay_ms: f64) -> u64 {
        if let Some(old) = self.intervals.get(name).copied() {
            self.clear_engine_timer(old);
        }
        let handle = self.schedule_engine_timeout(
            delay_ms,
            &format!("interval:{name}"),
            TimerKind::Debounce,
            EngineTaskKind::Interval {
                name: name.to_string(),
                delay_ms,
            },
        );
        self.intervals.insert(name.to_string(), handle);
        handle
    }

    /// `_runMainLoop()` (FourMeme L1668-1796): start collectors, register
    /// intervals, resolve immediately (B4). Collector start failures are
    /// fail-loud (logged + returned as Err; QA M5 N2) instead of silently
    /// continuing without collection.
    pub fn run_main_loop(&mut self) -> Result<(), EngineError> {
        let tag = self.exp_tag();
        let mut first_err: Option<EngineError> = None;
        {
            let mut collectors = self.collectors_rc.borrow_mut();
            for c in collectors.iter_mut() {
                if let Err(e) = c.start() {
                    let label = c.platform_label().to_string();
                    let msg = format!("collector({label}) 启动失败: {e}");
                    self.log_error(&tag, &msg);
                    if first_err.is_none() {
                        first_err = Some(EngineError::new(msg));
                    }
                }
            }
        }
        if let Some(e) = first_err {
            // Roll back any collector that did start so a retry/cleanup leaves
            // no half-started collectors behind.
            let mut collectors = self.collectors_rc.borrow_mut();
            for c in collectors.iter_mut() {
                if let Err(stop_err) = c.stop() {
                    let label = c.platform_label().to_string();
                    self.log_error(&tag, &format!("collector({label}) 启动失败回滚 stop 失败: {stop_err}"));
                }
            }
            return Err(e);
        }
        // 2. external market retry (DIV-M4-001: register in degraded and normal states alike)
        if self.ports.external_watcher.is_some() || self.external_market_degraded {
            let retry_ms = if self.external_market_retry_ms >= 1000.0 {
                self.external_market_retry_ms
            } else {
                15000.0
            };
            self.register_interval("externalMarketRetry", retry_ms);
        }
        // 3. portfolio snapshot (loopCount increments inside interval)
        if self.ws.portfolio_snapshot_interval_ms > 0.0 {
            let d = self.ws.portfolio_snapshot_interval_ms;
            self.register_interval("portfolioSnapshot", d);
        }
        // 4. stats
        let stats_ms = if self.stats_interval > 0.0 {
            self.stats_interval
        } else {
            1800000.0
        };
        self.register_interval("stats", stats_ms);
        // 5. WSS down guard (60s)
        self.register_interval("wssDownGuard", 60000.0);
        // 6. live latency stats (observation only; not migrated)
        // 7. prune
        if self.ws.prune_interval_ms > 0.0 {
            let d = self.ws.prune_interval_ms;
            self.register_interval("prune", d);
        }
        // 8. market regime (60s)
        self.register_interval("marketRegime", 60000.0);
        // 9. live holdings sync
        if self.is_live() {
            let sync_ms = if self.ws.live_holdings_sync_ms > 0.0 {
                self.ws.live_holdings_sync_ms
            } else {
                300000.0
            };
            self.register_interval("liveSync", sync_ms);
        }
        // 10. manual trade queue (2s; virtual + live)
        self.register_interval("manualTrade", 2000.0);
        // 11. holdings fallback scan
        let scan_ms = if (self.stop_loss.enabled && self.stop_loss.scan_interval_ms.is_some())
            || self.sell_leg_scan_enabled
        {
            Some(
                self.stop_loss
                    .scan_interval_ms
                    .unwrap_or(self.holdings_scan_ms),
            )
        } else {
            None
        };
        if let Some(ms) = scan_ms {
            self.register_interval("stopLossScan", ms);
        }
        Ok(())
    }

    /// Dispatch a fired timer: engine tasks (intervals / signal insert retry)
    /// or buy/sell confirm-debouncer callbacks.
    pub fn on_engine_timer(&mut self, fired: &FiredTimer) {
        if let Some(task) = self.engine_tasks.remove(&fired.handle) {
            match task {
                EngineTaskKind::SignalInsertRetry { signal_id } => {
                    self.handle_signal_insert_retry_task(&signal_id);
                }
                EngineTaskKind::Interval { name, delay_ms } => {
                    self.interval_callback(&name);
                    let still_active = self.intervals.get(&name).copied() == Some(fired.handle);
                    if still_active {
                        let new_handle = self.schedule_engine_timeout(
                            delay_ms,
                            &format!("interval:{name}"),
                            TimerKind::Debounce,
                            EngineTaskKind::Interval {
                                name: name.clone(),
                                delay_ms,
                            },
                        );
                        self.intervals.insert(name, new_handle);
                    }
                }
            }
            return;
        }
        // Sell confirm debouncer validates its own timer handle; buy debouncer
        // fires only when its token is pending.
        self.on_sell_confirm_timer(fired);
        self.on_buy_debounce_timer(fired);
    }

    fn interval_callback(&mut self, name: &str) {
        match name {
            "externalMarketRetry" => self.retry_external_market_watcher(),
            "portfolioSnapshot" => {
                self.loop_count += 1;
                self.create_portfolio_snapshot();
            }
            "stats" => self.check_and_calculate_stats(),
            "wssDownGuard" => self.check_wss_down_guard(),
            "prune" => self.prune_interval_step(),
            "marketRegime" => self.capture_market_regime_snapshot(),
            "liveSync" => self.sync_holdings(),
            "manualTrade" => {
                if let Err(e) = self.consume_manual_trades() {
                    self.log_error("ManualTrade", &format!("手工交易消费异常: {e}"));
                }
            }
            "stopLossScan" => self.scan_holdings_stop_loss(),
            "stalledSellLegs" => self.scan_stalled_sell_legs(),
            "burstCooldown" => self.scan_burst_cooldown(),
            "premiseExit" => {
                let now = self.now_ms();
                self.scan_premise_exit(now);
            }
            _ => {}
        }
    }
}
