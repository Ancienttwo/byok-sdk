//! Chart layout and paintable frame geometry in points from the chart's top-left corner.
//!
//! Computes pane rectangles, linear value scales, nice value ticks, right axis width (via an injected text-width
//! measurer), visible candles, optional close line, indicator overlay polylines with gaps, volume bars, optional
//! indicator sub-pane series, last-price marker, trading-day date ticks, and per-bar readouts.

use std::ops::Range;

use super::{
    Bar, Direction, Point,
    axis::{DateTickKind, date_ticks},
    indicators::{Indicator, IndicatorOutput, compute},
    scale::{DEFAULT_PADDING, Scale},
    viewport::Viewport,
};

/// Default share of vertical pane space assigned to the main candlestick pane.
pub const DEFAULT_MAIN_RATIO: f32 = 0.70;

/// Default share of vertical pane space assigned to the volume pane when requested.
pub const DEFAULT_VOLUME_RATIO: f32 = 0.15;

/// Default share of vertical pane space assigned to the indicator sub-pane when requested.
pub const DEFAULT_INDICATOR_RATIO: f32 = 0.15;

/// Default height reserved at the bottom for the date axis, in points.
pub const DEFAULT_DATE_AXIS_HEIGHT: f32 = 20.0;

/// Default vertical gap between stacked panes, in points.
pub const DEFAULT_PANE_GAP: f32 = 4.0;

/// Default horizontal padding added to the widest measured value tick label, in points.
pub const DEFAULT_RIGHT_AXIS_PADDING: f32 = 12.0;

/// Default horizontal gap added to a measured sample date label when spacing date ticks, in points.
pub const DEFAULT_DATE_LABEL_GAP: f32 = 12.0;

/// Width and height in points.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Size {
    /// Horizontal extent, in points.
    pub width: f32,
    /// Vertical extent, in points.
    pub height: f32,
}

/// Axis-aligned rectangle in points relative to the chart's top-left corner.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    /// Left coordinate, in points.
    pub x: f32,
    /// Top coordinate, in points.
    pub y: f32,
    /// Width, in points.
    pub width: f32,
    /// Height, in points.
    pub height: f32,
}

impl Rect {
    /// Right edge (`x + width`), in points.
    pub fn right(&self) -> f32 {
        self.x + self.width
    }

    /// Bottom edge (`y + height`), in points.
    pub fn bottom(&self) -> f32 {
        self.y + self.height
    }
}

/// Relative height weights for the main, volume, and indicator panes (normalized across active panes only).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PaneRatios {
    /// Weight for the main price pane (default: `0.70`).
    pub main: f32,
    /// Weight for the volume pane when enabled (default: `0.15`).
    pub volume: f32,
    /// Weight for the indicator sub-pane when enabled (default: `0.15`).
    pub indicator: f32,
}

impl Default for PaneRatios {
    fn default() -> Self {
        Self {
            main: DEFAULT_MAIN_RATIO,
            volume: DEFAULT_VOLUME_RATIO,
            indicator: DEFAULT_INDICATOR_RATIO,
        }
    }
}

/// Configuration controlling which panes, overlays, and spacing are produced by [`layout`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LayoutOptions {
    /// Relative vertical weights for active panes.
    pub pane_ratios: PaneRatios,
    /// Whether to include the volume sub-pane (also enabled automatically if [`Indicator::VolMa`] is selected).
    pub show_volume: bool,
    /// Whether to emit a continuous close-price polyline across visible bars in [`Frame::close_line`].
    pub show_close_line: bool,
    /// Vertical gap between adjacent panes, in points.
    pub pane_gap: f32,
    /// Height reserved for the horizontal date axis at the bottom, in points.
    pub date_axis_height: f32,
    /// Horizontal padding added to the widest measured value tick label for [`Frame::right_axis_width`], in points.
    pub right_axis_padding: f32,
    /// Extra horizontal spacing added to a measured sample date width for date tick separation, in points.
    pub date_label_gap: f32,
    /// Height at the top of the main pane kept clear of data (and ticks) for its legend lines, in points.
    pub main_legend_height: f32,
    /// Height at the top of the volume and indicator panes kept clear of data for their legend line, in points.
    pub sub_legend_height: f32,
}

impl Default for LayoutOptions {
    fn default() -> Self {
        Self {
            pane_ratios: PaneRatios::default(),
            show_volume: false,
            show_close_line: false,
            pane_gap: DEFAULT_PANE_GAP,
            date_axis_height: DEFAULT_DATE_AXIS_HEIGHT,
            right_axis_padding: DEFAULT_RIGHT_AXIS_PADDING,
            date_label_gap: DEFAULT_DATE_LABEL_GAP,
            main_legend_height: 0.0,
            sub_legend_height: 0.0,
        }
    }
}

/// One labeled horizontal tick on a pane's right-hand value axis.
#[derive(Debug, Clone, PartialEq)]
pub struct ValueTick {
    /// Numeric value at this tick.
    pub value: f64,
    /// Vertical coordinate in points relative to the chart's top edge.
    pub y: f32,
    /// Formatted label string that was measured to size [`Frame::right_axis_width`].
    pub label: String,
}

/// Common geometry and vertical axis metadata for one chart pane.
#[derive(Debug, Clone, PartialEq)]
pub struct Pane {
    /// Plot rectangle of the pane, in points.
    pub rect: Rect,
    /// Linear mapping between data values and vertical coordinates inside `rect`.
    pub scale: Scale,
    /// Nice value ticks inside `scale`'s domain, ordered ascending by `value`.
    pub ticks: Vec<ValueTick>,
}

/// One visible session's candlestick geometry, in points.
#[derive(Debug, Clone, PartialEq)]
pub struct Candle {
    /// Index of the session in the source bar slice.
    pub index: usize,
    /// Horizontal center of the session's slot, in points.
    pub x: f32,
    /// Candle body width, in points.
    pub width: f32,
    /// Body top and bottom y coordinates (`top <= bottom`), in points; equal for flat and close-only sessions.
    pub body: (f32, f32),
    /// Wick top (high) and bottom (low) y coordinates in points; `None` for close-only sessions.
    pub wick: Option<(f32, f32)>,
    /// Open-to-close direction, or `None` for close-only sessions.
    pub direction: Option<Direction>,
    /// `true` when any of `open`, `high`, or `low` is missing so only the close is plotted.
    pub close_only: bool,
}

/// Semantic identifier for a plotted indicator series, used for color assignment and readouts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SeriesKind {
    /// Simple moving average of close (`period` bars).
    Ma(usize),
    /// Exponential moving average of close (`period` bars).
    Ema(usize),
    /// Bollinger upper band.
    BollUpper,
    /// Bollinger middle band.
    BollMid,
    /// Bollinger lower band.
    BollLower,
    /// Volume moving average (`period` bars).
    VolMa(usize),
    /// MACD `DIF` line.
    MacdDif,
    /// MACD `DEA` signal line.
    MacdDea,
    /// MACD histogram `(DIF - DEA) * 2`.
    MacdHistogram,
    /// Relative Strength Index line (`period` bars).
    Rsi(usize),
    /// KDJ `K` line.
    KdjK,
    /// KDJ `D` line.
    KdjD,
    /// KDJ `J` line.
    KdjJ,
}

/// A plotted line series split into contiguous point segments across missing (`None`) warm-up or gap values.
#[derive(Debug, Clone, PartialEq)]
pub struct Polyline {
    /// Which indicator line this represents.
    pub kind: SeriesKind,
    /// Contiguous runs of `(x, y)` points in chart-local points; each run is drawn without bridging across gaps.
    pub segments: Vec<Vec<Point>>,
}

/// One visible bar in the volume pane, in points.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VolumeBar {
    /// Index of the session in the source bar slice.
    pub index: usize,
    /// Horizontal center of the bar, in points.
    pub x: f32,
    /// Width of the bar, in points.
    pub width: f32,
    /// Top y coordinate of the bar (`y(volume)`), in points.
    pub top: f32,
    /// Bottom y coordinate of the bar (`y(0.0)`), in points.
    pub bottom: f32,
    /// Session open-to-close direction for coloring, or `None` for close-only sessions.
    pub direction: Option<Direction>,
}

/// Layout output for the volume sub-pane.
#[derive(Debug, Clone, PartialEq)]
pub struct VolumePane {
    /// Pane rectangle, vertical scale, and value ticks.
    pub pane: Pane,
    /// Visible volume bars (sessions with `volume == None` are omitted).
    pub bars: Vec<VolumeBar>,
    /// Volume moving-average overlays (`VOL MA`), broken into segments across warm-up gaps.
    pub overlays: Vec<Polyline>,
}

/// Sign of a MACD histogram value relative to the zero line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sign {
    /// Strictly above zero (`> 0.0`).
    Positive,
    /// Strictly below zero (`< 0.0`).
    Negative,
    /// Exactly zero (`== 0.0`).
    Zero,
}

/// One visible bar of a signed indicator histogram (such as MACD), anchored at the zero baseline.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct HistogramBar {
    /// Index of the session in the source bar slice.
    pub index: usize,
    /// Horizontal center of the bar, in points.
    pub x: f32,
    /// Width of the bar, in points.
    pub width: f32,
    /// Top y coordinate (`top <= bottom`), in points.
    pub top: f32,
    /// Bottom y coordinate, in points.
    pub bottom: f32,
    /// Sign of the histogram value for directional styling.
    pub sign: Sign,
}

/// Layout output for the optional indicator sub-pane (`MACD`, `RSI`, or `KDJ`).
#[derive(Debug, Clone, PartialEq)]
pub struct IndicatorPane {
    /// Pane rectangle, vertical scale, and value ticks.
    pub pane: Pane,
    /// Line series plotted in this pane (e.g. `DIF`/`DEA`, `RSI` lines, or `K`/`D`/`J`).
    pub lines: Vec<Polyline>,
    /// Signed histogram bars (non-empty for `MACD`).
    pub histogram: Vec<HistogramBar>,
    /// Vertical coordinate of the zero baseline in points when zero is meaningful (present for `MACD`).
    pub zero_y: Option<f32>,
}

/// The most recent session's closing price projected onto the main pane, for the last-price line and axis tag.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LastPrice {
    /// Closing price of the final bar in the series.
    pub value: f64,
    /// Vertical coordinate on the main pane scale, in points.
    pub y: f32,
    /// Direction of the final bar, or `None` if close-only.
    pub direction: Option<Direction>,
}

/// One positioned trading-day date tick along the horizontal axis.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PositionedDateTick {
    /// Index of the session in the source bar slice.
    pub index: usize,
    /// Horizontal center coordinate, in points.
    pub x: f32,
    /// Calendar boundary granularity for label formatting.
    pub kind: DateTickKind,
}

/// One indicator value at a queried bar inside a [`Readout`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct IndicatorValue {
    /// Semantic identifier of the indicator series.
    pub kind: SeriesKind,
    /// Value at the queried bar, or `None` during warm-up.
    pub value: Option<f64>,
}

/// Complete session and indicator summary for a bar, used for tooltips and accessibility readouts.
#[derive(Debug, Clone, PartialEq)]
pub struct Readout {
    /// Index of the session in the source bar slice.
    pub index: usize,
    /// Session date string (`YYYY-MM-DD`).
    pub date: String,
    /// Session opening price, if present.
    pub open: Option<f64>,
    /// Session highest price, if present.
    pub high: Option<f64>,
    /// Session lowest price, if present.
    pub low: Option<f64>,
    /// Session closing price.
    pub close: f64,
    /// Session volume, if present.
    pub volume: Option<f64>,
    /// Session direction (open vs close), or `None` for close-only sessions.
    pub direction: Option<Direction>,
    /// Absolute change from the previous session's close (`close - prev_close`), or `None` for bar `0`.
    pub change: Option<f64>,
    /// Percentage change from the previous session's close, or `None` for bar `0` or when previous close is zero.
    pub change_pct: Option<f64>,
    /// Computed values for every active indicator series at this bar.
    pub indicators: Vec<IndicatorValue>,
}

/// Complete paintable chart layout computed for one frame, in points from the chart's top-left corner.
#[derive(Debug, Clone, PartialEq)]
pub struct Frame {
    /// Total chart size passed to [`layout`], in points.
    pub size: Size,
    /// Index range of bars visible within the plot area.
    pub visible: Range<usize>,
    /// Width reserved on the right side for value tick labels (widest measured label plus padding), in points.
    pub right_axis_width: f32,
    /// Rectangle reserved along the bottom for trading-day date labels, in points.
    pub date_axis_rect: Rect,
    /// Main price pane rectangle, scale, and value ticks.
    pub main: Pane,
    /// Candlesticks for bars in `visible` only.
    pub candles: Vec<Candle>,
    /// Optional close-price polyline across bars in `visible` when `options.show_close_line` is set.
    pub close_line: Option<Vec<Point>>,
    /// Main-pane overlay polylines (`MA`, `EMA`, `BOLL`) broken across warm-up gaps.
    pub overlays: Vec<Polyline>,
    /// Volume sub-pane when requested (or when `VolMa` is selected).
    pub volume: Option<VolumePane>,
    /// Single indicator sub-pane (`MACD`, `RSI`, or `KDJ`) when requested.
    pub indicator: Option<IndicatorPane>,
    /// Final bar's closing price marker on the main pane, or `None` if `bars` is empty.
    pub last_price: Option<LastPrice>,
    /// Non-overlapping trading-day date ticks across `visible`.
    pub date_ticks: Vec<PositionedDateTick>,
    /// Bar snapshot retained so [`readout`] can serve tooltips and screen readers directly from `Frame`.
    bars_snapshot: Vec<Bar>,
    /// All active indicator series retained for [`readout`].
    series_snapshot: Vec<(SeriesKind, Vec<Option<f64>>)>,
}

impl Frame {
    /// Returns the total number of bars in the underlying series.
    pub fn bar_count(&self) -> usize {
        self.bars_snapshot.len()
    }

    /// Builds a [`Readout`] for `bar_index`, or `None` if `bar_index` is out of bounds.
    pub fn readout(&self, bar_index: usize) -> Option<Readout> {
        readout(self, bar_index)
    }
}

/// Produces a [`Readout`] (OHLCV, change vs previous close, and active indicator values) for `bar_index`.
///
impl Frame {
    /// The date of bar `index` as the source wrote it; `None` past the bars.
    pub fn date(&self, index: usize) -> Option<&str> {
        self.bars_snapshot.get(index).map(|bar| bar.date.as_str())
    }
}

/// Returns `None` if `bar_index >= frame.bar_count()`.
pub fn readout(frame: &Frame, bar_index: usize) -> Option<Readout> {
    let bar = frame.bars_snapshot.get(bar_index)?;
    let (change, change_pct) = if bar_index > 0 {
        let prev_close = frame.bars_snapshot[bar_index - 1].close;
        let diff = bar.close - prev_close;
        let pct = if prev_close != 0.0 {
            Some((diff / prev_close) * 100.0)
        } else {
            None
        };
        (Some(diff), pct)
    } else {
        (None, None)
    };
    let indicators = frame
        .series_snapshot
        .iter()
        .map(|(kind, values)| IndicatorValue {
            kind: *kind,
            value: values.get(bar_index).copied().flatten(),
        })
        .collect();

    Some(Readout {
        index: bar_index,
        date: bar.date.clone(),
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
        direction: bar.direction(),
        change,
        change_pct,
        indicators,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SubPaneFamily {
    Macd,
    Rsi,
    Kdj,
}

struct ComputedIndicators {
    main_overlays: Vec<(SeriesKind, Vec<Option<f64>>)>,
    volume_overlays: Vec<(SeriesKind, Vec<Option<f64>>)>,
    sub_family: Option<SubPaneFamily>,
    sub_lines: Vec<(SeriesKind, Vec<Option<f64>>)>,
    sub_histogram: Option<Vec<Option<f64>>>,
    all_series: Vec<(SeriesKind, Vec<Option<f64>>)>,
}

struct PaneBands {
    main: (f32, f32),
    volume: Option<(f32, f32)>,
    indicator: Option<(f32, f32)>,
}

/// Computes a complete paintable [`Frame`] from `bars`, `viewport`, chosen `indicators`, chart `size` (points),
/// `options`, and a text-width measurement callback `measure` (returning width in points).
///
/// Only the panes requested are allocated: the volume pane appears when `options.show_volume` is true or any
/// [`Indicator::VolMa`] is included; at most one indicator sub-pane appears (matching the first sub-pane indicator
/// family in `indicators`: `MACD`, `RSI`, or `KDJ`).
pub fn layout(
    bars: &[Bar],
    viewport: &Viewport,
    indicators: &[Indicator],
    size: Size,
    options: &LayoutOptions,
    measure: &dyn Fn(&str) -> f32,
) -> Frame {
    if !size.width.is_finite()
        || !size.height.is_finite()
        || size.width <= 0.0
        || size.height <= 0.0
    {
        let zero_rect = Rect {
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
        };
        return Frame {
            size,
            visible: 0..0,
            right_axis_width: 0.0,
            date_axis_rect: zero_rect,
            main: Pane {
                rect: zero_rect,
                scale: Scale::new(0.0, 1.0, 0.0, 0.0),
                ticks: Vec::new(),
            },
            candles: Vec::new(),
            close_line: None,
            overlays: Vec::new(),
            volume: None,
            indicator: None,
            last_price: None,
            date_ticks: Vec::new(),
            bars_snapshot: bars.to_vec(),
            series_snapshot: Vec::new(),
        };
    }

    let computed = compute_all_indicators(bars, indicators);
    let has_volume = options.show_volume || !computed.volume_overlays.is_empty();
    let has_indicator = computed.sub_family.is_some();

    let date_axis_height = options.date_axis_height.max(0.0).min(size.height);
    let panes_total_height = (size.height - date_axis_height).max(0.0);
    let bands = allocate_pane_bands(
        panes_total_height,
        options.pane_ratios,
        options.pane_gap.max(0.0),
        has_volume,
        has_indicator,
    );

    // Two-pass right-axis width convergence:
    // Pass 1 estimates ticks over `size.width`; Pass 2 re-evaluates visible range and ticks on `plot_width`.
    let mut right_axis_width = estimate_right_axis_width(
        bars, viewport, size.width, &computed, &bands, options, measure,
    )
    .min(size.width);

    let plot_width_pass2 = (size.width - right_axis_width).max(0.0);
    let refined_axis = estimate_right_axis_width(
        bars,
        viewport,
        plot_width_pass2,
        &computed,
        &bands,
        options,
        measure,
    )
    .min(size.width);
    right_axis_width = right_axis_width.max(refined_axis).min(size.width);
    let plot_width = (size.width - right_axis_width).max(0.0);

    let visible = viewport.visible(plot_width, bars.len());
    let bar_width = (viewport.spacing * 0.7).max(1.0);

    // Main pane.
    let main_rect = Rect {
        x: 0.0,
        y: bands.main.0,
        width: plot_width,
        height: (bands.main.1 - bands.main.0).max(0.0),
    };
    let main_scale = build_main_scale(
        bars,
        &visible,
        &computed.main_overlays,
        below(main_rect.y, options.main_legend_height, main_rect.bottom()),
        main_rect.bottom(),
    );
    let main_ticks = build_value_ticks(&main_scale, false);
    let main_pane = Pane {
        rect: main_rect,
        scale: main_scale,
        ticks: main_ticks,
    };

    let candles: Vec<Candle> = visible
        .clone()
        .map(|i| {
            let bar = &bars[i];
            let x = viewport.index_to_x(i, plot_width);
            let close_only = !bar.is_ohlc();
            if close_only {
                let cy = main_scale.value_to_y(bar.close);
                Candle {
                    index: i,
                    x,
                    width: bar_width,
                    body: (cy, cy),
                    wick: None,
                    direction: None,
                    close_only: true,
                }
            } else {
                let open = bar.open.unwrap();
                let high = bar.high.unwrap();
                let low = bar.low.unwrap();
                let top = main_scale.value_to_y(open.max(bar.close));
                let bottom = main_scale.value_to_y(open.min(bar.close));
                let wick_top = main_scale.value_to_y(high);
                let wick_bottom = main_scale.value_to_y(low);
                Candle {
                    index: i,
                    x,
                    width: bar_width,
                    body: (top, bottom),
                    wick: Some((wick_top, wick_bottom)),
                    direction: bar.direction(),
                    close_only: false,
                }
            }
        })
        .collect();

    let close_line = if options.show_close_line {
        Some(
            visible
                .clone()
                .map(|i| Point {
                    x: viewport.index_to_x(i, plot_width),
                    y: main_scale.value_to_y(bars[i].close),
                })
                .collect(),
        )
    } else {
        None
    };

    let overlays: Vec<Polyline> = computed
        .main_overlays
        .iter()
        .map(|(kind, values)| {
            build_polyline(*kind, values, &visible, viewport, plot_width, &main_scale)
        })
        .collect();

    // Volume pane.
    let volume = bands.volume.map(|(top, bottom)| {
        let rect = Rect {
            x: 0.0,
            y: top,
            width: plot_width,
            height: (bottom - top).max(0.0),
        };
        let scale = build_volume_scale(
            bars,
            &visible,
            &computed.volume_overlays,
            below(rect.y, options.sub_legend_height, rect.bottom()),
            rect.bottom(),
        );
        let ticks = build_value_ticks(&scale, true);
        let baseline_y = scale.value_to_y(0.0);
        let vol_bars: Vec<VolumeBar> = visible
            .clone()
            .filter_map(|i| {
                let bar = &bars[i];
                let vol = bar.volume?;
                Some(VolumeBar {
                    index: i,
                    x: viewport.index_to_x(i, plot_width),
                    width: bar_width,
                    top: scale.value_to_y(vol.max(0.0)),
                    bottom: baseline_y,
                    direction: bar.direction(),
                })
            })
            .collect();
        let vol_overlays = computed
            .volume_overlays
            .iter()
            .map(|(kind, values)| {
                build_polyline(*kind, values, &visible, viewport, plot_width, &scale)
            })
            .collect();
        VolumePane {
            pane: Pane { rect, scale, ticks },
            bars: vol_bars,
            overlays: vol_overlays,
        }
    });

    // Indicator sub-pane.
    let indicator = bands.indicator.map(|(top, bottom)| {
        let rect = Rect {
            x: 0.0,
            y: top,
            width: plot_width,
            height: (bottom - top).max(0.0),
        };
        let is_macd = computed.sub_family == Some(SubPaneFamily::Macd);
        let scale = build_indicator_scale(
            &visible,
            &computed.sub_lines,
            computed.sub_histogram.as_deref(),
            is_macd,
            below(rect.y, options.sub_legend_height, rect.bottom()),
            rect.bottom(),
        );
        let ticks = build_value_ticks(&scale, false);
        let lines = computed
            .sub_lines
            .iter()
            .map(|(kind, values)| {
                build_polyline(*kind, values, &visible, viewport, plot_width, &scale)
            })
            .collect();
        let zero_y = is_macd.then(|| scale.value_to_y(0.0));
        let histogram = match (computed.sub_histogram.as_deref(), zero_y) {
            (Some(hist), Some(zy)) => visible
                .clone()
                .filter_map(|i| {
                    let v = hist.get(i).copied().flatten()?;
                    let vy = scale.value_to_y(v);
                    let (bar_top, bar_bottom, sign) = if v > 0.0 {
                        (vy, zy, Sign::Positive)
                    } else if v < 0.0 {
                        (zy, vy, Sign::Negative)
                    } else {
                        (zy, zy, Sign::Zero)
                    };
                    Some(HistogramBar {
                        index: i,
                        x: viewport.index_to_x(i, plot_width),
                        width: bar_width,
                        top: bar_top,
                        bottom: bar_bottom,
                        sign,
                    })
                })
                .collect(),
            _ => Vec::new(),
        };
        IndicatorPane {
            pane: Pane { rect, scale, ticks },
            lines,
            histogram,
            zero_y,
        }
    });

    let last_price = bars.last().map(|last| LastPrice {
        value: last.close,
        y: main_scale.value_to_y(last.close),
        direction: last.direction(),
    });

    let date_axis_rect = Rect {
        x: 0.0,
        y: panes_total_height,
        width: plot_width,
        height: date_axis_height,
    };
    let sample_date_width =
        measure("2026-12-31").max(measure("2026-01")).max(1.0) + options.date_label_gap.max(0.0);
    let dates: Vec<&str> = bars.iter().map(|b| b.date.as_str()).collect();
    let date_ticks: Vec<PositionedDateTick> =
        date_ticks(&dates, visible.clone(), viewport.spacing, sample_date_width)
            .into_iter()
            .map(|t| PositionedDateTick {
                index: t.index,
                x: viewport.index_to_x(t.index, plot_width),
                kind: t.kind,
            })
            .collect();

    Frame {
        size,
        visible,
        right_axis_width,
        date_axis_rect,
        main: main_pane,
        candles,
        close_line,
        overlays,
        volume,
        indicator,
        last_price,
        date_ticks,
        bars_snapshot: bars.to_vec(),
        series_snapshot: computed.all_series,
    }
}

fn compute_all_indicators(bars: &[Bar], indicators: &[Indicator]) -> ComputedIndicators {
    let mut main_overlays = Vec::new();
    let mut volume_overlays = Vec::new();
    let mut sub_family: Option<SubPaneFamily> = None;
    let mut sub_lines = Vec::new();
    let mut sub_histogram = None;
    let mut all_series = Vec::new();

    for &ind in indicators {
        match ind {
            Indicator::Ma(p) => {
                if let IndicatorOutput::Line(vals) = compute(bars, ind) {
                    let kind = SeriesKind::Ma(p);
                    all_series.push((kind, vals.clone()));
                    main_overlays.push((kind, vals));
                }
            }
            Indicator::Ema(p) => {
                if let IndicatorOutput::Line(vals) = compute(bars, ind) {
                    let kind = SeriesKind::Ema(p);
                    all_series.push((kind, vals.clone()));
                    main_overlays.push((kind, vals));
                }
            }
            Indicator::Boll { .. } => {
                if let IndicatorOutput::Boll(out) = compute(bars, ind) {
                    for (kind, vals) in [
                        (SeriesKind::BollUpper, out.upper),
                        (SeriesKind::BollMid, out.middle),
                        (SeriesKind::BollLower, out.lower),
                    ] {
                        all_series.push((kind, vals.clone()));
                        main_overlays.push((kind, vals));
                    }
                }
            }
            Indicator::VolMa(p) => {
                if let IndicatorOutput::Line(vals) = compute(bars, ind) {
                    let kind = SeriesKind::VolMa(p);
                    all_series.push((kind, vals.clone()));
                    volume_overlays.push((kind, vals));
                }
            }
            Indicator::Macd { .. } => {
                if sub_family.is_none() {
                    sub_family = Some(SubPaneFamily::Macd);
                    if let IndicatorOutput::Macd(out) = compute(bars, ind) {
                        all_series.push((SeriesKind::MacdDif, out.dif.clone()));
                        all_series.push((SeriesKind::MacdDea, out.dea.clone()));
                        all_series.push((SeriesKind::MacdHistogram, out.histogram.clone()));
                        sub_lines.push((SeriesKind::MacdDif, out.dif));
                        sub_lines.push((SeriesKind::MacdDea, out.dea));
                        sub_histogram = Some(out.histogram);
                    }
                }
            }
            Indicator::Rsi(p) => {
                if sub_family.is_none() || sub_family == Some(SubPaneFamily::Rsi) {
                    sub_family = Some(SubPaneFamily::Rsi);
                    if let IndicatorOutput::Line(vals) = compute(bars, ind) {
                        let kind = SeriesKind::Rsi(p);
                        all_series.push((kind, vals.clone()));
                        sub_lines.push((kind, vals));
                    }
                }
            }
            Indicator::Kdj { .. } => {
                if sub_family.is_none() {
                    sub_family = Some(SubPaneFamily::Kdj);
                    if let IndicatorOutput::Kdj(out) = compute(bars, ind) {
                        for (kind, vals) in [
                            (SeriesKind::KdjK, out.k),
                            (SeriesKind::KdjD, out.d),
                            (SeriesKind::KdjJ, out.j),
                        ] {
                            all_series.push((kind, vals.clone()));
                            sub_lines.push((kind, vals));
                        }
                    }
                }
            }
        }
    }

    ComputedIndicators {
        main_overlays,
        volume_overlays,
        sub_family,
        sub_lines,
        sub_histogram,
        all_series,
    }
}

/// Allocates `(top, bottom)` vertical bands for active panes only, normalizing their weights to fill `total_height`.
fn allocate_pane_bands(
    total_height: f32,
    ratios: PaneRatios,
    gap: f32,
    has_volume: bool,
    has_indicator: bool,
) -> PaneBands {
    let w_main = if ratios.main.is_finite() && ratios.main > 0.0 {
        ratios.main
    } else {
        DEFAULT_MAIN_RATIO
    };
    let w_vol = if has_volume {
        if ratios.volume.is_finite() && ratios.volume > 0.0 {
            ratios.volume
        } else {
            DEFAULT_VOLUME_RATIO
        }
    } else {
        0.0
    };
    let w_ind = if has_indicator {
        if ratios.indicator.is_finite() && ratios.indicator > 0.0 {
            ratios.indicator
        } else {
            DEFAULT_INDICATOR_RATIO
        }
    } else {
        0.0
    };

    let pane_count = 1 + usize::from(has_volume) + usize::from(has_indicator);
    let total_gaps = gap * (pane_count.saturating_sub(1) as f32);
    let usable = (total_height - total_gaps).max(0.0);
    let weight_sum = w_main + w_vol + w_ind;

    let main_h = usable * (w_main / weight_sum);
    let vol_h = usable * (w_vol / weight_sum);
    let ind_h = usable * (w_ind / weight_sum);

    let mut y = 0.0;
    let main = (y, y + main_h);
    y += main_h;

    let volume = if has_volume {
        y += gap;
        let band = (y, y + vol_h);
        y += vol_h;
        Some(band)
    } else {
        None
    };

    let indicator = if has_indicator {
        y += gap;
        Some((y, (y + ind_h).min(total_height)))
    } else {
        None
    };

    PaneBands {
        main,
        volume,
        indicator,
    }
}

fn estimate_right_axis_width(
    bars: &[Bar],
    viewport: &Viewport,
    probe_width: f32,
    computed: &ComputedIndicators,
    bands: &PaneBands,
    options: &LayoutOptions,
    measure: &dyn Fn(&str) -> f32,
) -> f32 {
    let padding = options.right_axis_padding.max(0.0);
    if bars.is_empty() || probe_width <= 0.0 {
        return 0.0;
    }
    let visible = viewport.visible(probe_width, bars.len());
    let mut max_label_w = 0.0_f32;

    let main_scale = build_main_scale(
        bars,
        &visible,
        &computed.main_overlays,
        below(bands.main.0, options.main_legend_height, bands.main.1),
        bands.main.1,
    );
    for tick in build_value_ticks(&main_scale, false) {
        max_label_w = max_label_w.max(measure(&tick.label));
    }

    if let Some((top, bottom)) = bands.volume {
        let vol_scale = build_volume_scale(
            bars,
            &visible,
            &computed.volume_overlays,
            below(top, options.sub_legend_height, bottom),
            bottom,
        );
        for tick in build_value_ticks(&vol_scale, true) {
            max_label_w = max_label_w.max(measure(&tick.label));
        }
    }

    if let Some((top, bottom)) = bands.indicator {
        let is_macd = computed.sub_family == Some(SubPaneFamily::Macd);
        let ind_scale = build_indicator_scale(
            &visible,
            &computed.sub_lines,
            computed.sub_histogram.as_deref(),
            is_macd,
            below(top, options.sub_legend_height, bottom),
            bottom,
        );
        for tick in build_value_ticks(&ind_scale, false) {
            max_label_w = max_label_w.max(measure(&tick.label));
        }
    }

    if max_label_w > 0.0 {
        max_label_w + padding
    } else {
        0.0
    }
}

/// The top of a pane's data area: `inset` below its top, never past its bottom.
fn below(top: f32, inset: f32, bottom: f32) -> f32 {
    (top + inset.max(0.0)).min(bottom)
}

fn build_main_scale(
    bars: &[Bar],
    visible: &Range<usize>,
    overlays: &[(SeriesKind, Vec<Option<f64>>)],
    top: f32,
    bottom: f32,
) -> Scale {
    let mut values = Vec::with_capacity(visible.len() * (4 + overlays.len()));
    for i in visible.clone() {
        let bar = &bars[i];
        values.push(bar.close);
        if bar.is_ohlc() {
            if let Some(o) = bar.open {
                values.push(o);
            }
            if let Some(h) = bar.high {
                values.push(h);
            }
            if let Some(l) = bar.low {
                values.push(l);
            }
        }
        for (_, series) in overlays {
            if let Some(v) = series.get(i).copied().flatten() {
                values.push(v);
            }
        }
    }
    Scale::from_values(values, top, bottom)
}

fn build_volume_scale(
    bars: &[Bar],
    visible: &Range<usize>,
    overlays: &[(SeriesKind, Vec<Option<f64>>)],
    top: f32,
    bottom: f32,
) -> Scale {
    let mut values = Vec::with_capacity(visible.len() * (1 + overlays.len()));
    for i in visible.clone() {
        if let Some(v) = bars[i].volume {
            values.push(v);
        }
        for (_, series) in overlays {
            if let Some(v) = series.get(i).copied().flatten() {
                values.push(v);
            }
        }
    }
    Scale::from_zero_to_max(values, DEFAULT_PADDING, top, bottom)
}

fn build_indicator_scale(
    visible: &Range<usize>,
    lines: &[(SeriesKind, Vec<Option<f64>>)],
    histogram: Option<&[Option<f64>]>,
    include_zero: bool,
    top: f32,
    bottom: f32,
) -> Scale {
    let mut values = Vec::with_capacity(visible.len() * (lines.len() + 1) + 1);
    if include_zero {
        values.push(0.0);
    }
    for i in visible.clone() {
        for (_, series) in lines {
            if let Some(v) = series.get(i).copied().flatten() {
                values.push(v);
            }
        }
        if let Some(hist) = histogram
            && let Some(v) = hist.get(i).copied().flatten()
        {
            values.push(v);
        }
    }
    Scale::from_values(values, top, bottom)
}

fn build_value_ticks(scale: &Scale, compact_volume: bool) -> Vec<ValueTick> {
    let raw = scale.ticks();
    let step = if raw.len() >= 2 {
        (raw[1] - raw[0]).abs()
    } else {
        (scale.max - scale.min).abs()
    };
    let decimals = decimals_for_step(step);
    raw.into_iter()
        .map(|value| ValueTick {
            value,
            y: scale.value_to_y(value),
            label: if compact_volume {
                format_volume(value)
            } else {
                format_number(value, decimals)
            },
        })
        .collect()
}

fn decimals_for_step(step: f64) -> usize {
    if !step.is_finite() || step <= 0.0 {
        return 2;
    }
    let exp = step.log10().floor() as i32;
    if exp < 0 { (-exp).min(6) as usize } else { 0 }
}

fn format_number(value: f64, decimals: usize) -> String {
    let v = if value == 0.0 { 0.0 } else { value };
    format!("{v:.decimals$}")
}

fn format_volume(value: f64) -> String {
    let abs = value.abs();
    if abs >= 1_000_000_000.0 {
        format!("{:.2}B", value / 1_000_000_000.0)
    } else if abs >= 1_000_000.0 {
        format!("{:.2}M", value / 1_000_000.0)
    } else if abs >= 1_000.0 {
        format!("{:.1}K", value / 1_000.0)
    } else {
        format!("{value:.0}")
    }
}

fn build_polyline(
    kind: SeriesKind,
    values: &[Option<f64>],
    visible: &Range<usize>,
    viewport: &Viewport,
    plot_width: f32,
    scale: &Scale,
) -> Polyline {
    let mut segments: Vec<Vec<Point>> = Vec::new();
    let mut current: Vec<Point> = Vec::new();

    for i in visible.clone() {
        if let Some(val) = values.get(i).copied().flatten() {
            current.push(Point {
                x: viewport.index_to_x(i, plot_width),
                y: scale.value_to_y(val),
            });
        } else if !current.is_empty() {
            segments.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        segments.push(current);
    }

    Polyline { kind, segments }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_bars() -> Vec<Bar> {
        let mut bars = Vec::new();
        for i in 0..40 {
            let day = (i % 28) + 1;
            let month = 1 + (i / 28);
            let base = 100.0 + (i as f64) * 0.8 + ((i as f64) * 0.5).sin() * 3.0;
            let close_only = i == 15 || i == 25;
            bars.push(Bar {
                date: format!("2026-{month:02}-{day:02}"),
                open: if close_only { None } else { Some(base - 0.5) },
                high: if close_only { None } else { Some(base + 1.5) },
                low: if close_only { None } else { Some(base - 1.5) },
                close: base + if i % 2 == 0 { 0.6 } else { -0.6 },
                volume: if i == 20 {
                    None
                } else {
                    Some(10_000.0 + (i as f64) * 1_500.0)
                },
            });
        }
        bars
    }

    fn fixed_measure(text: &str) -> f32 {
        text.len() as f32 * 7.0
    }

    #[test]
    fn layout_allocates_only_requested_panes_and_visible_candles() {
        let bars = sample_bars();
        let vp = Viewport::fit_last(bars.len(), 20, 400.0);
        let opts = LayoutOptions {
            show_volume: false,
            show_close_line: true,
            ..Default::default()
        };

        let frame = layout(
            &bars,
            &vp,
            &[Indicator::Ma(5)],
            Size {
                width: 460.0,
                height: 320.0,
            },
            &opts,
            &fixed_measure,
        );

        // Only main pane asked for: occupies full height above date axis.
        assert!(frame.volume.is_none());
        assert!(frame.indicator.is_none());
        assert!((frame.main.rect.height - (320.0 - opts.date_axis_height)).abs() < 1e-3);

        // Right axis width equals widest tick label + padding.
        let expected_w = frame
            .main
            .ticks
            .iter()
            .map(|t| fixed_measure(&t.label))
            .fold(0.0_f32, f32::max)
            + opts.right_axis_padding;
        assert!((frame.right_axis_width - expected_w).abs() < 1e-3);

        // Candles cover visible range only; close-only bar 25 is flagged with no wick.
        assert_eq!(frame.candles.len(), frame.visible.len());
        assert!(frame.visible.len() < bars.len());
        let c25 = frame
            .candles
            .iter()
            .find(|c| c.index == 25)
            .expect("bar 25 visible");
        assert!(c25.close_only);
        assert_eq!(c25.wick, None);
        assert_eq!(c25.direction, None);
        assert_eq!(c25.body.0, c25.body.1);

        // Close line emitted when requested and matches visible bar count.
        let close_line = frame.close_line.as_ref().expect("close line");
        assert_eq!(close_line.len(), frame.visible.len());

        // Last price reflects final bar.
        let lp = frame.last_price.expect("last price");
        assert_eq!(lp.value, bars.last().unwrap().close);
        assert!((lp.y - frame.main.scale.value_to_y(lp.value)).abs() < 1e-4);
    }

    #[test]
    fn overlay_polylines_split_across_warmup_gaps() {
        let bars = sample_bars();
        // Fit all 40 bars so MA20 warms up during bars 0..19 (None) and starts at bar 19.
        let vp = Viewport::fit_all(bars.len(), 500.0);
        let opts = LayoutOptions::default();

        let frame = layout(
            &bars,
            &vp,
            &[Indicator::Ma(20), Indicator::default_boll()],
            Size {
                width: 560.0,
                height: 300.0,
            },
            &opts,
            &fixed_measure,
        );

        let ma20 = frame
            .overlays
            .iter()
            .find(|p| p.kind == SeriesKind::Ma(20))
            .expect("MA20");
        assert_eq!(ma20.segments.len(), 1);
        assert_eq!(ma20.segments[0].len(), 21); // indices 19..40

        // Also test build_polyline with an interior gap directly.
        let vals = vec![
            Some(10.0),
            Some(11.0),
            None,
            Some(12.0),
            Some(13.0),
            Some(14.0),
        ];
        let scale = Scale::new(9.0, 15.0, 0.0, 100.0);
        let poly = build_polyline(SeriesKind::Ma(2), &vals, &(0..6), &vp, 500.0, &scale);
        assert_eq!(poly.segments.len(), 2);
        assert_eq!(poly.segments[0].len(), 2);
        assert_eq!(poly.segments[1].len(), 3);
    }

    #[test]
    fn legend_heights_keep_each_panes_data_and_ticks_below_its_legend() {
        let bars = sample_bars();
        let vp = Viewport::fit_all(bars.len(), 500.0);
        let opts = LayoutOptions {
            show_volume: true,
            main_legend_height: 34.0,
            sub_legend_height: 16.0,
            ..Default::default()
        };
        let inds = [
            Indicator::Ma(5),
            Indicator::VolMa(5),
            Indicator::default_macd(),
        ];
        let size = Size {
            width: 560.0,
            height: 420.0,
        };
        let frame = layout(&bars, &vp, &inds, size, &opts, &fixed_measure);

        let main_top = frame.main.rect.y + 34.0;
        assert!(frame.main.ticks.iter().all(|t| t.y >= main_top - 1e-3));
        for candle in &frame.candles {
            let (top, _) = candle.wick.unwrap_or(candle.body);
            assert!(
                top.min(candle.body.0) >= main_top - 1e-3,
                "a candle reaches into the legend"
            );
        }
        let vol = frame.volume.as_ref().expect("volume pane");
        assert!(
            vol.bars
                .iter()
                .all(|b| b.top >= vol.pane.rect.y + 16.0 - 1e-3)
        );
        let ind = frame.indicator.as_ref().expect("indicator pane");
        assert!(
            ind.pane
                .ticks
                .iter()
                .all(|t| t.y >= ind.pane.rect.y + 16.0 - 1e-3)
        );
    }

    #[test]
    fn volume_and_macd_panes_and_readout() {
        let bars = sample_bars();
        let vp = Viewport::fit_all(bars.len(), 500.0);
        let opts = LayoutOptions {
            show_volume: true,
            ..Default::default()
        };
        let inds = [
            Indicator::Ma(5),
            Indicator::VolMa(5),
            Indicator::default_macd(),
        ];

        let frame = layout(
            &bars,
            &vp,
            &inds,
            Size {
                width: 560.0,
                height: 420.0,
            },
            &opts,
            &fixed_measure,
        );

        // All three panes allocated with 0.70 / 0.15 / 0.15 ratio.
        let vol = frame.volume.as_ref().expect("volume pane");
        let ind = frame.indicator.as_ref().expect("indicator pane");
        assert!(frame.main.rect.height > vol.pane.rect.height * 4.0);
        assert!((vol.pane.rect.height - ind.pane.rect.height).abs() < 1e-2);
        // Bar 20 has volume == None, so 39 volume bars are emitted out of 40.
        assert_eq!(vol.bars.len(), 39);
        assert_eq!(vol.overlays.len(), 1);

        // MACD pane has DIF + DEA lines, zero baseline, and signed histogram bars (bars 33..40 => 7 bars).
        assert_eq!(ind.lines.len(), 2);
        assert!(ind.zero_y.is_some());
        assert_eq!(ind.histogram.len(), 7);
        for h in &ind.histogram {
            assert!(h.top <= h.bottom);
            let zy = ind.zero_y.unwrap();
            match h.sign {
                Sign::Positive => assert!((h.bottom - zy).abs() < 1e-4),
                Sign::Negative => assert!((h.top - zy).abs() < 1e-4),
                Sign::Zero => assert!((h.top - zy).abs() < 1e-4 && (h.bottom - zy).abs() < 1e-4),
            }
        }

        // Readout for bar 0 has None change; bar 39 has exact change and all indicator series.
        let r0 = readout(&frame, 0).expect("bar 0 readout");
        assert_eq!(r0.change, None);
        assert_eq!(r0.change_pct, None);
        assert!(r0.indicators.iter().all(|v| v.value.is_none()));

        let r39 = readout(&frame, 39).expect("bar 39 readout");
        let expected_diff = bars[39].close - bars[38].close;
        assert!((r39.change.unwrap() - expected_diff).abs() < 1e-12);
        assert!((r39.change_pct.unwrap() - (expected_diff / bars[38].close * 100.0)).abs() < 1e-12);
        assert!(
            r39.indicators
                .iter()
                .any(|v| v.kind == SeriesKind::Ma(5) && v.value.is_some())
        );
        assert!(
            r39.indicators
                .iter()
                .any(|v| v.kind == SeriesKind::MacdHistogram && v.value.is_some())
        );
        assert_eq!(readout(&frame, 40), None);
    }

    #[test]
    fn rsi_kdj_subpanes_and_empty_inputs() {
        let bars = sample_bars();
        let vp = Viewport::fit_all(bars.len(), 500.0);
        let opts = LayoutOptions::default();

        // Multiple RSI lines share the single indicator pane with no histogram.
        let rsi_frame = layout(
            &bars,
            &vp,
            &Indicator::default_rsi(),
            Size {
                width: 560.0,
                height: 340.0,
            },
            &opts,
            &fixed_measure,
        );
        let rsi_pane = rsi_frame.indicator.as_ref().expect("RSI pane");
        assert_eq!(rsi_pane.lines.len(), 3);
        assert!(rsi_pane.histogram.is_empty());
        assert_eq!(rsi_pane.zero_y, None);

        // KDJ puts K, D, J lines in the indicator pane.
        let kdj_frame = layout(
            &bars,
            &vp,
            &[Indicator::default_kdj()],
            Size {
                width: 560.0,
                height: 340.0,
            },
            &opts,
            &fixed_measure,
        );
        let kdj_pane = kdj_frame.indicator.as_ref().expect("KDJ pane");
        assert_eq!(kdj_pane.lines.len(), 3);
        assert!(kdj_pane.histogram.is_empty());

        // Empty bars and zero size degrade cleanly without panics.
        let empty = layout(
            &[],
            &vp,
            &[],
            Size {
                width: 0.0,
                height: 0.0,
            },
            &opts,
            &fixed_measure,
        );
        assert!(empty.candles.is_empty());
        assert_eq!(empty.last_price, None);
        assert_eq!(empty.readout(0), None);
    }
}
