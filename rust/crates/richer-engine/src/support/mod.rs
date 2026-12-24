//! `richer-engine::support` — M5 support services frozen by traders-live.md §4.10.
//!
//! Landed: `observation` (ObservationSignalService, default-off, in-scope per
//! Lead B3; DB via `ObservationRepo`). Remaining support modules (`crypto`,
//! `executors`, `telegram`, `event`) belong to later M5-T7 slices.

pub mod observation;
