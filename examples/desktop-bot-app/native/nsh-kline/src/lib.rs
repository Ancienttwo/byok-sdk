//! `nsh-kline`: a candlestick (K-line) stock chart for NSH apps (an nshm).
//!
//! TSX imports [`KLine`] from `"nsh-kline"`. [`core`] is plain Rust with no NSH dependency: everything the chart
//! computes (bars, viewport, scales, indicators, hit testing, gestures, geometry) lives there and is tested with
//! `cargo test`. [`view`] only paints `core`'s geometry and turns events into `core` calls.

pub mod core;
mod view;

use nsh_core::prelude::*;

pub use crate::view::{KLine, KLineIndicator, KLineOverlay, KLineProps};

/// The crate's set: what TSX imports from `nsh-kline`.
#[native_module("nsh-kline")]
fn native(registry: &mut Registry) {
    registry.register::<KLine>();
}
