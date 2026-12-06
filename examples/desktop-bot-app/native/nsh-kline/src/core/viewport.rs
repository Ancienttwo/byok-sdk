//! Horizontal viewport mapping between bar indices and plot-area x coordinates, plus pan inertia.
//!
//! Each bar `i` occupies a horizontal slot of width `spacing` points centered at fractional bar index `i as f64`
//! (covering `[i - 0.5, i + 0.5)`). `Viewport::right` is the fractional bar index positioned at the right edge of
//! the plot area (`x = width`).

use std::ops::Range;

/// Minimum horizontal slot width per bar, in points.
pub const MIN_SPACING: f32 = 2.0;

/// Maximum horizontal slot width per bar, in points.
pub const MAX_SPACING: f32 = 48.0;

/// Default horizontal slot width per bar, in points.
pub const DEFAULT_SPACING: f32 = 10.0;

/// Maximum empty right padding allowed past the right edge of the last bar, in bar slots.
pub const RIGHT_PADDING_BARS: f64 = 5.0;

/// Minimum number of bars kept visible at the newest end when panning past it (capped to series length and fit).
pub const MIN_VISIBLE_BARS: f64 = 3.0;

/// Default exponential decay rate for inertial pan flings, in inverse seconds (`s^-1`).
pub const DEFAULT_FLING_DECAY: f32 = 5.0;

/// Velocity magnitude threshold below which a [`Fling`] stops, in points per second.
pub const FLING_STOP_VELOCITY: f32 = 5.0;

/// Horizontal view window over a bar series.
///
/// Coordinates are in points relative to the plot area's left edge (`0.0..width`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Viewport {
    /// Horizontal distance between consecutive bar centers, in points per bar (clamped to `[MIN_SPACING, MAX_SPACING]`).
    pub spacing: f32,
    /// Fractional bar index located at the plot area's right edge (`x = width`).
    ///
    /// Bar `i` is centered at fractional index `i as f64` and spans `[i - 0.5, i + 0.5)`.
    /// When the last bar `len - 1` sits flush against the right edge, `right == len as f64 - 0.5`.
    pub right: f64,
}

impl Default for Viewport {
    fn default() -> Self {
        Self {
            spacing: DEFAULT_SPACING,
            right: 0.0,
        }
    }
}

impl Viewport {
    /// Creates a viewport with `spacing` clamped to `[MIN_SPACING, MAX_SPACING]` and right edge `right`.
    pub fn new(spacing: f32, right: f64) -> Self {
        Self {
            spacing: clamp_spacing(spacing),
            right: if right.is_finite() { right } else { 0.0 },
        }
    }

    /// Creates a viewport that fits the last `count` bars of a `len`-bar series into `width` points.
    ///
    /// Spacing is clamped to `[MIN_SPACING, MAX_SPACING]`, so very large `count` values show as many trailing bars
    /// as fit at `MIN_SPACING`, and very small `count` values right-align at `MAX_SPACING`.
    pub fn fit_last(len: usize, count: usize, width: f32) -> Self {
        if len == 0 || !width.is_finite() || width <= 0.0 {
            return Self::default();
        }
        let n = count.clamp(1, len);
        let spacing = clamp_spacing(width / n as f32);
        Self {
            spacing,
            right: len as f64 - 0.5,
        }
    }

    /// Creates a viewport that fits all `len` bars into `width` points (subject to spacing limits).
    pub fn fit_all(len: usize, width: f32) -> Self {
        Self::fit_last(len, len, width)
    }

    /// Returns the half-open index range of bars whose slots intersect `[0, width]` points.
    pub fn visible(&self, width: f32, len: usize) -> Range<usize> {
        if len == 0 || !width.is_finite() || width <= 0.0 {
            return 0..0;
        }
        let spacing = clamp_spacing(self.spacing) as f64;
        let left_edge = self.right - width as f64 / spacing;
        let start_f = (left_edge + 0.5).floor();
        let end_f = (self.right + 0.5).ceil();

        let start = if start_f <= 0.0 {
            0
        } else if start_f >= len as f64 {
            len
        } else {
            start_f as usize
        };
        let end = if end_f <= 0.0 {
            0
        } else if end_f >= len as f64 {
            len
        } else {
            end_f as usize
        };
        if start >= end {
            start..start
        } else {
            start..end
        }
    }

    /// Projects bar `index`'s center to an x coordinate in points within a plot of `width` points.
    pub fn index_to_x(&self, index: usize, width: f32) -> f32 {
        let spacing = clamp_spacing(self.spacing) as f64;
        (width as f64 - (self.right - index as f64) * spacing) as f32
    }

    /// Converts an x coordinate in points (within a plot of `width` points) to a fractional bar index.
    pub fn x_to_index(&self, x: f32, width: f32) -> f64 {
        let spacing = clamp_spacing(self.spacing) as f64;
        self.right - (width - x) as f64 / spacing
    }

    /// Returns the bar index whose horizontal slot contains `x` (points within `0..=width`), or `None` if outside the
    /// plot area or outside `0..len`.
    pub fn bar_at(&self, x: f32, width: f32, len: usize) -> Option<usize> {
        if len == 0 || !x.is_finite() || !width.is_finite() || width <= 0.0 || x < 0.0 || x > width
        {
            return None;
        }
        let idx = (self.x_to_index(x, width) + 0.5).floor();
        if !idx.is_finite() || idx < 0.0 {
            return None;
        }
        let i = idx as usize;
        (i < len).then_some(i)
    }

    /// Pans the viewport horizontally by `dx` points.
    ///
    /// Positive `dx` moves bars rightward on screen (revealing earlier bars, decreasing `right`);
    /// negative `dx` moves bars leftward (revealing newer bars, increasing `right`).
    pub fn pan(&mut self, dx: f32) {
        if !dx.is_finite() {
            return;
        }
        let spacing = clamp_spacing(self.spacing);
        self.spacing = spacing;
        self.right -= dx as f64 / spacing as f64;
    }

    /// Zooms the viewport by multiplicative `factor` (`> 1.0` widens bars, `< 1.0` narrows bars) while keeping the
    /// fractional bar index currently under `x` (points, in a plot of `width` points) pinned at `x`.
    pub fn zoom_at(&mut self, x: f32, factor: f32, width: f32) {
        if !x.is_finite()
            || !factor.is_finite()
            || factor <= 0.0
            || !width.is_finite()
            || width <= 0.0
        {
            return;
        }
        let old_spacing = clamp_spacing(self.spacing);
        let new_spacing = clamp_spacing(old_spacing * factor);
        let anchor = self.right - (width - x) as f64 / old_spacing as f64;
        self.spacing = new_spacing;
        self.right = anchor + (width - x) as f64 / new_spacing as f64;
    }

    /// Clamps `spacing` to `[MIN_SPACING, MAX_SPACING]` and clamps `right` so bar 0 stops at the plot's left edge and at
    /// least a few of the newest bars stay visible, with up to [`RIGHT_PADDING_BARS`] of right padding past the last bar.
    pub fn clamp(&mut self, len: usize, width: f32) {
        self.spacing = clamp_spacing(self.spacing);
        if !self.right.is_finite() {
            self.right = if len > 0 { len as f64 - 0.5 } else { 0.0 };
        }
        if len == 0 || !width.is_finite() || width <= 0.0 {
            return;
        }

        let visible_bars = width as f64 / self.spacing as f64;
        let keep = MIN_VISIBLE_BARS.min(len as f64).min(visible_bars);
        let last_edge = len as f64 - 0.5;
        // Oldest scroll limit: bar 0's slot stops at the plot's left edge, so the plot stays full of bars (an empty
        // left on a phone reads as missing data). A series shorter than the plot stays pinned to the right.
        let min_right = (visible_bars - 0.5).min(last_edge);
        // Rightmost scroll limit: allow at most `RIGHT_PADDING_BARS` past the last bar, AND keep at least `keep`
        // trailing bars visible on the left side of the plot.
        let max_by_padding = last_edge + RIGHT_PADDING_BARS;
        let max_by_visible = (len as f64 - keep - 0.5) + visible_bars;
        let max_right = max_by_padding.min(max_by_visible).max(min_right);

        self.right = self.right.clamp(min_right, max_right);
    }
}

fn clamp_spacing(spacing: f32) -> f32 {
    if spacing.is_finite() {
        spacing.clamp(MIN_SPACING, MAX_SPACING)
    } else {
        DEFAULT_SPACING
    }
}

/// Exponentially decaying inertial horizontal pan after a fast touch release.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Fling {
    /// Current horizontal velocity, in points per second.
    pub velocity: f32,
    /// Exponential decay rate, in inverse seconds (`s^-1`).
    pub decay: f32,
    /// Speed magnitude below which the fling stops completely, in points per second.
    pub stop_velocity: f32,
}

impl Fling {
    /// Creates a new fling with `velocity` (points per second) and default decay and stopping threshold.
    pub fn new(velocity: f32) -> Self {
        let velocity = if velocity.is_finite() && velocity.abs() >= FLING_STOP_VELOCITY {
            velocity
        } else {
            0.0
        };
        Self {
            velocity,
            decay: DEFAULT_FLING_DECAY,
            stop_velocity: FLING_STOP_VELOCITY,
        }
    }

    /// Returns `true` while the fling still has velocity above its stopping threshold.
    pub fn is_active(&self) -> bool {
        self.velocity.is_finite() && self.velocity.abs() >= self.stop_velocity
    }

    /// Advances the fling by `dt` seconds and returns the horizontal displacement `dx` in points for this step.
    ///
    /// Uses the exact integral of `v0 * exp(-decay * t)` over `[0, dt]`, so total travel is frame-rate independent.
    /// Stops (sets `velocity` to `0.0`) once speed falls below `stop_velocity`.
    pub fn step(&mut self, dt: f32) -> f32 {
        if !self.is_active() || !dt.is_finite() || dt <= 0.0 {
            if !self.is_active() {
                self.velocity = 0.0;
            }
            return 0.0;
        }
        let k = if self.decay.is_finite() && self.decay > 0.0 {
            self.decay
        } else {
            DEFAULT_FLING_DECAY
        };
        let factor = (-k * dt).exp();
        let dx = self.velocity * (1.0 - factor) / k;
        self.velocity *= factor;
        if self.velocity.abs() < self.stop_velocity {
            self.velocity = 0.0;
        }
        dx
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fit_all_and_coordinate_round_trip() {
        let vp = Viewport::fit_all(20, 200.0);
        assert_eq!(vp.spacing, 10.0);
        assert_eq!(vp.right, 19.5);
        assert_eq!(vp.visible(200.0, 20), 0..20);
        assert!((vp.index_to_x(0, 200.0) - 5.0).abs() < 1e-4);
        assert!((vp.index_to_x(19, 200.0) - 195.0).abs() < 1e-4);

        for i in 0..20 {
            let x = vp.index_to_x(i, 200.0);
            assert!((vp.x_to_index(x, 200.0) - i as f64).abs() < 1e-4);
            assert_eq!(vp.bar_at(x, 200.0, 20), Some(i));
        }
        assert_eq!(vp.bar_at(-1.0, 200.0, 20), None);
        assert_eq!(vp.bar_at(201.0, 200.0, 20), None);
    }

    #[test]
    fn fit_last_shows_trailing_bars_and_respects_spacing_limits() {
        let vp = Viewport::fit_last(120, 40, 400.0);
        assert_eq!(vp.spacing, 10.0);
        assert_eq!(vp.visible(400.0, 120), 80..120);

        // Very dense fit hits MIN_SPACING.
        let dense = Viewport::fit_all(1000, 200.0);
        assert_eq!(dense.spacing, MIN_SPACING);
        assert_eq!(dense.visible(200.0, 1000), 900..1000);

        // Very sparse fit hits MAX_SPACING.
        let sparse = Viewport::fit_all(2, 400.0);
        assert_eq!(sparse.spacing, MAX_SPACING);
        assert_eq!(sparse.visible(400.0, 2), 0..2);
    }

    #[test]
    fn pan_shifts_bars_by_dx_points() {
        let mut vp = Viewport::fit_last(100, 20, 200.0);
        let x_before = vp.index_to_x(90, 200.0);
        vp.pan(35.0);
        let x_after = vp.index_to_x(90, 200.0);
        assert!((x_after - (x_before + 35.0)).abs() < 1e-4);
    }

    #[test]
    fn zoom_at_keeps_anchor_bar_pinned_under_x_even_at_limits() {
        let width = 400.0;
        let mut vp = Viewport::fit_last(100, 40, width);
        let anchor_x = 137.5;
        let idx_before = vp.x_to_index(anchor_x, width);

        vp.zoom_at(anchor_x, 1.75, width);
        let idx_after = vp.x_to_index(anchor_x, width);
        assert!((idx_after - idx_before).abs() < 1e-4);

        // Zooming past MAX_SPACING must clamp spacing without drifting the anchored bar.
        vp.zoom_at(anchor_x, 100.0, width);
        assert_eq!(vp.spacing, MAX_SPACING);
        let idx_clamped = vp.x_to_index(anchor_x, width);
        assert!((idx_clamped - idx_before).abs() < 1e-4);

        // Zooming past MIN_SPACING must clamp spacing without drifting.
        vp.zoom_at(anchor_x, 0.001, width);
        assert_eq!(vp.spacing, MIN_SPACING);
        let idx_min = vp.x_to_index(anchor_x, width);
        assert!((idx_min - idx_before).abs() < 1e-4);
    }

    #[test]
    fn clamp_keeps_a_few_bars_visible_at_both_ends_and_limits_right_padding() {
        let width = 200.0;
        let len = 50;

        // Pan way right (past oldest bar): bar 0 stops at the left edge, and the plot stays full.
        let mut left_vp = Viewport::new(10.0, -500.0);
        left_vp.clamp(len, width);
        let vis_left = left_vp.visible(width, len);
        assert_eq!(vis_left, 0..20);
        assert!((left_vp.index_to_x(0, width) - 5.0).abs() < 1e-4);

        // A series shorter than the plot stays pinned to the right, its newest bar at the right edge.
        let mut short = Viewport::new(10.0, -500.0);
        short.clamp(8, width);
        assert!((short.right - 7.5).abs() < 1e-9);

        // Pan way left (past newest bar): allowed up to RIGHT_PADDING_BARS of right padding.
        let mut right_vp = Viewport::new(10.0, 500.0);
        right_vp.clamp(len, width);
        assert!((right_vp.right - (len as f64 - 0.5 + RIGHT_PADDING_BARS)).abs() < 1e-9);
        assert!(right_vp.visible(width, len).len() >= MIN_VISIBLE_BARS as usize);

        // Narrow viewport where padding would leave too few bars: clamp enforces MIN_VISIBLE_BARS.
        let mut narrow = Viewport::new(40.0, 500.0); // 200 / 40 = 5 visible bars
        narrow.clamp(len, width);
        assert!(narrow.visible(width, len).len() >= MIN_VISIBLE_BARS as usize);

        // Tiny series (1 bar) and narrow width (< 1 bar wide) remain valid and non-empty.
        let mut tiny = Viewport::new(48.0, 100.0);
        tiny.clamp(1, 20.0);
        assert_eq!(tiny.visible(20.0, 1), 0..1);
    }

    #[test]
    fn fling_decays_exponentially_is_framerate_independent_and_stops() {
        let mut one_step = Fling::new(800.0);
        let mut two_steps = Fling::new(800.0);

        let dx_big = one_step.step(0.032);
        let dx_small = two_steps.step(0.016) + two_steps.step(0.016);
        assert!((dx_big - dx_small).abs() < 1e-3);
        assert!((one_step.velocity - two_steps.velocity).abs() < 1e-3);

        // Stepping repeatedly monotonically decreases displacement and terminates cleanly.
        let mut f = Fling::new(-600.0);
        let mut prev_abs = f32::INFINITY;
        let mut total = 0.0;
        let mut steps = 0;
        while f.is_active() && steps < 500 {
            let dx = f.step(0.016);
            assert!(dx <= 0.0);
            assert!(dx.abs() < prev_abs);
            prev_abs = dx.abs();
            total += dx;
            steps += 1;
        }
        assert!(!f.is_active());
        assert_eq!(f.velocity, 0.0);
        assert_eq!(f.step(0.016), 0.0);
        // Analytical total travel for v0 = -600, k = 5 is -120 pt (minus tiny truncated tail < 1 pt).
        assert!((total - (-120.0)).abs() < 2.0);
    }
}
