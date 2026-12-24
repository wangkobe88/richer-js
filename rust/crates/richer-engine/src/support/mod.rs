//! `richer-engine::support` — M5 support services frozen by traders-live.md §4.10.
//!
//! - `crypto` — CryptoUtils (scrypt + AES-256-CBC, new/old formats, zeroize)
//! - `executors` — ExecutorService + executors/manual-trades routes + live-wallets contracts
//! - `telegram` — TelegramNotifier + `_notifyLiveAlert` helper
//! - `event` — ExperimentEventService (`createEvent` contract)
//! - `observation` — ObservationSignalService (default-off, in-scope per Lead B3)

pub mod crypto;
pub mod event;
pub mod executors;
pub mod observation;
pub mod telegram;
