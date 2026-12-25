//! richer-core: shared types, canonical JSON comparison, decimal/time/error
//! primitives, and M1 pure core modules (M1-T3).
//! See `docs/rust-migration/README.md` and
//! `docs/rust-migration/specs/richer-core/core-pure-modules.md`.

pub mod block_clock;
pub mod buy_signal_throttle;
pub mod compare;
pub mod crypto;
pub mod decimal;
pub mod dotenv;
pub mod error;
pub mod fa_pure_monitors;
pub mod fa_shared_constants;
pub mod fp_retry_tracker;
pub mod js;
pub mod jsnum;
pub mod launch_price;
pub mod ordered;
pub mod platforms;
pub mod replay_yield;
pub mod sell_confirm_debouncer;
pub mod sell_debounce;
pub mod tick_debouncer;
pub mod time;
pub mod timer;
pub mod types;
pub mod wallet_profile;

pub use error::{RicherError, RicherResult};
pub use time::{Clock, FixedClock, ManualClock, SystemClock, TimeMs};
pub use timer::{
    FakeScheduler, FiredTimer, FiredTimerLog, ScheduledTimer, TimerHandle, TimerKind, TimerScheduler,
};
