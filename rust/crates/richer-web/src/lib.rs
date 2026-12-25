//! richer-web — M6 web server core (W1 server core / static / templates / auth /
//! middleware / health; W2 experiment management + data read APIs).
//!
//! Spec: `docs/rust-migration/specs/richer-web/web-server-core.md` (rv2, W1+W2+W3+W4 slices).
//! JS baseline: commit `093732b3` (`src/web-server.js`).
//!
//! Pure logic modules never touch the network; the only network adapter is
//! [`server`] (std `TcpListener` HTTP/1.1 adapter, no external crates, O-15).

pub mod app;
pub mod auth;
pub mod body;
pub mod config;
pub mod cors;
pub mod crypto;
pub mod curl_safety;
pub mod db;
pub mod db_http;
pub mod error;
pub mod fs;
pub mod http;
pub mod ids;
pub mod inflate;
pub mod js;
pub mod jsjson;
pub mod logger;
pub mod pages;
pub mod repo;
pub mod services;
pub mod send_range;
pub mod server;
pub mod static_files;
pub mod time_fmt;
pub mod w1;
pub mod w2;
pub mod w3;
pub mod w4;
pub mod w5;
pub mod w6;
pub mod w7;
pub mod w8;

pub const CRATE_NAME: &str = "richer-web";
pub const MIGRATION_STATUS: &str = "M6-W1+W2+W3+W4+W5+W6+W7+W8";

pub use app::{WebApp, WebAppState};
pub use config::WebEnv;
pub use db::FakeDb;
pub use fs::{RealFs, WebRoots};
pub use http::{encode_uri_component, Request, Response};
pub use logger::MemoryLogger;
