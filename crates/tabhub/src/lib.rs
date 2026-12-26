//! TabHub, the hosted form of Tab, for agent teams on Supabase.
//!
//! The `tabhub` binary serves the API in [`server`]. Supabase Auth owns the
//! accounts, and [`auth`] verifies the tokens it signs. The data lives in
//! Supabase's PostgreSQL, through [`store`]. Nothing in Tab depends on
//! this crate.

#![forbid(unsafe_code)]

pub mod auth;
pub mod server;
pub mod store;
