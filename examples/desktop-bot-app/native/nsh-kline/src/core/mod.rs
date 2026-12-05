//! Everything the chart computes, in plain Rust (no NSH types): [`Bar`]s and, as v1 grows (#2788), the viewport,
//! scales, indicators, hit testing, gestures and geometry. The view paints what this module returns.

mod bars;
mod geometry;

pub use bars::{Bar, Direction, bars_from_columns};
pub use geometry::{Candle, Frame, candles};
