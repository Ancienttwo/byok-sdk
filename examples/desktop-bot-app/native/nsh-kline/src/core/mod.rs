//! Everything the chart computes, in plain Rust with no NSH types: [`Bar`]s, [`Viewport`], [`Scale`],
//! trading-day date ticks, KLineChart-compatible technical [`indicators`], platform-neutral [`gesture`] recognition,
//! and paintable [`layout`] geometry. The view paints what this module returns.

#![warn(missing_docs)]

pub mod axis;
pub mod bars;
pub mod gesture;
pub mod indicators;
pub mod layout;
pub mod scale;
pub mod viewport;

/// A 2D point in chart-local coordinates, in points from the top-left corner.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Point {
    /// Horizontal coordinate from the left edge, in points.
    pub x: f32,
    /// Vertical coordinate from the top edge, in points.
    pub y: f32,
}

impl Point {
    /// Origin `(0.0, 0.0)` in points.
    pub const ZERO: Self = Self { x: 0.0, y: 0.0 };

    /// Creates a point at `(x, y)` in points.
    pub const fn new(x: f32, y: f32) -> Self {
        Self { x, y }
    }
}

pub use axis::{DateTick, DateTickKind, date_ticks};
pub use bars::{Bar, Direction, bars_from_columns};
pub use gesture::{Action, Claim, GestureOutput, GestureRecognizer, InputEvent, Key};
pub use indicators::{BollOutput, Indicator, IndicatorOutput, KdjOutput, MacdOutput, compute};
pub use layout::{
    Candle, Frame, HistogramBar, IndicatorPane, IndicatorValue, LastPrice, LayoutOptions, Pane,
    PaneRatios, Polyline, PositionedDateTick, Readout, Rect, SeriesKind, Sign, Size, ValueTick,
    VolumeBar, VolumePane, layout, readout,
};
pub use scale::{Scale, nice_ticks, target_ticks};
pub use viewport::{Fling, Viewport};
