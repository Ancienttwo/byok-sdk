//! Linear vertical pane scale and nice `1/2/5 × 10^n` tick selection.

/// Default symmetric vertical domain padding fraction (8% above max and 8% below min).
pub const DEFAULT_PADDING: f64 = 0.08;

/// Target vertical spacing between adjacent axis ticks, in points.
pub const TARGET_TICK_SPACING: f32 = 40.0;

/// Minimum number of target value ticks per pane.
pub const MIN_TICKS: usize = 2;

/// Maximum number of target value ticks per pane.
pub const MAX_TICKS: usize = 8;

/// Linear mapping between data values (`f64`) and vertical pane coordinates (`f32` points, top-down).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Scale {
    /// Minimum data value of the scale domain (maps to `bottom`).
    pub min: f64,
    /// Maximum data value of the scale domain (maps to `top`).
    pub max: f64,
    /// Top y coordinate of the pane, in points.
    pub top: f32,
    /// Bottom y coordinate of the pane, in points (`bottom >= top`).
    pub bottom: f32,
}

impl Scale {
    /// Creates a linear scale mapping `[min, max]` to `[bottom, top]` (top-down points).
    ///
    /// Degenerate or non-finite domains are expanded symmetrically so `value_to_y` and `y_to_value` never divide by
    /// zero.
    pub fn new(min: f64, max: f64, top: f32, bottom: f32) -> Self {
        let (min, max) = sanitize_domain(min, max);
        Self {
            min,
            max,
            top,
            bottom,
        }
    }

    /// Builds a scale from an iterator of visible values with [`DEFAULT_PADDING`] (8%) applied to both ends.
    pub fn from_values(values: impl IntoIterator<Item = f64>, top: f32, bottom: f32) -> Self {
        Self::from_values_with_padding(values, DEFAULT_PADDING, top, bottom)
    }

    /// Builds a scale from an iterator of visible values with `padding` fraction applied to both ends.
    pub fn from_values_with_padding(
        values: impl IntoIterator<Item = f64>,
        padding: f64,
        top: f32,
        bottom: f32,
    ) -> Self {
        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        for v in values {
            if v.is_finite() {
                lo = lo.min(v);
                hi = hi.max(v);
            }
        }
        if !lo.is_finite() || !hi.is_finite() {
            return Self::new(0.0, 1.0, top, bottom);
        }
        let pad_frac = if padding.is_finite() && padding >= 0.0 {
            padding
        } else {
            DEFAULT_PADDING
        };
        let span = hi - lo;
        if span > 0.0 {
            let pad = span * pad_frac;
            Self {
                min: lo - pad,
                max: hi + pad,
                top,
                bottom,
            }
        } else {
            let pad = if lo != 0.0 {
                lo.abs() * pad_frac.max(0.01)
            } else {
                1.0
            };
            Self {
                min: lo - pad,
                max: hi + pad,
                top,
                bottom,
            }
        }
    }

    /// Builds a non-negative scale anchored at `0.0` with `padding` headroom above the maximum finite value
    /// (for volume panes).
    pub fn from_zero_to_max(
        values: impl IntoIterator<Item = f64>,
        padding: f64,
        top: f32,
        bottom: f32,
    ) -> Self {
        let mut hi = 0.0_f64;
        for v in values {
            if v.is_finite() && v > hi {
                hi = v;
            }
        }
        let pad_frac = if padding.is_finite() && padding >= 0.0 {
            padding
        } else {
            DEFAULT_PADDING
        };
        let max = if hi > 0.0 { hi * (1.0 + pad_frac) } else { 1.0 };
        Self {
            min: 0.0,
            max,
            top,
            bottom,
        }
    }

    /// Height of the pane in points (`(bottom - top).max(0.0)`).
    pub fn height(&self) -> f32 {
        (self.bottom - self.top).max(0.0)
    }

    /// Maps a data `value` to a vertical coordinate in points (`max -> top`, `min -> bottom`).
    pub fn value_to_y(&self, value: f64) -> f32 {
        let span = self.max - self.min;
        let height = (self.bottom - self.top) as f64;
        if !span.is_finite() || span.abs() <= f64::EPSILON || !height.is_finite() || height <= 0.0 {
            return (self.top + self.bottom) * 0.5;
        }
        self.top + (((self.max - value) / span) * height) as f32
    }

    /// Maps a vertical coordinate `y` (points) back to a data value (`top -> max`, `bottom -> min`).
    pub fn y_to_value(&self, y: f32) -> f64 {
        let span = self.max - self.min;
        let height = (self.bottom - self.top) as f64;
        if !span.is_finite() || span.abs() <= f64::EPSILON || !height.is_finite() || height <= 0.0 {
            return (self.min + self.max) * 0.5;
        }
        self.max - ((y - self.top) as f64 / height) * span
    }

    /// Computes nice tick values for this scale using [`target_ticks`] derived from the pane height.
    pub fn ticks(&self) -> Vec<f64> {
        nice_ticks(self.min, self.max, target_ticks(self.height()))
    }
}

/// Computes the target tick count from a pane's `height` in points (~1 tick per 40 pt, clamped to `2..=8`).
pub fn target_ticks(height: f32) -> usize {
    if !height.is_finite() || height <= 0.0 {
        return MIN_TICKS;
    }
    ((height / TARGET_TICK_SPACING).round() as usize).clamp(MIN_TICKS, MAX_TICKS)
}

/// Generates human-readable tick values within `[min, max]` using a `1 / 2 / 5 × 10^n` step size.
///
/// Returns values strictly sorted in ascending order. Returns an empty vector if `min` or `max` is non-finite,
/// `max < min`, or `target == 0`.
pub fn nice_ticks(min: f64, max: f64, target: usize) -> Vec<f64> {
    if !min.is_finite() || !max.is_finite() || max < min || target == 0 {
        return Vec::new();
    }
    if (max - min).abs() <= f64::EPSILON * max.abs().max(1.0) {
        return vec![normalize_zero(min)];
    }

    let intervals = target.saturating_sub(1).max(1) as f64;
    let raw_step = (max - min) / intervals;
    let (mut mult, mut exp) = initial_nice_step(raw_step);

    // If rounding up to the nearest 1/2/5 step leaves fewer than 2 ticks in [min, max], step down the 1/2/5 ladder.
    for _ in 0..4 {
        let step = step_value(mult, exp);
        let ticks = collect_ticks(min, max, step, exp);
        if ticks.len() >= 2 || target == 1 {
            return ticks;
        }
        (mult, exp) = step_down(mult, exp);
    }

    let step = step_value(mult, exp);
    collect_ticks(min, max, step, exp)
}

fn sanitize_domain(min: f64, max: f64) -> (f64, f64) {
    if !min.is_finite() || !max.is_finite() {
        return (0.0, 1.0);
    }
    let (lo, hi) = if min <= max { (min, max) } else { (max, min) };
    if (hi - lo).abs() <= f64::EPSILON * hi.abs().max(1.0) {
        let pad = if lo != 0.0 {
            lo.abs() * DEFAULT_PADDING
        } else {
            1.0
        };
        (lo - pad, hi + pad)
    } else {
        (lo, hi)
    }
}

/// Chooses `(mult, exp)` with `mult ∈ {1, 2, 5}` closest to `raw_step` on a logarithmic scale.
fn initial_nice_step(raw_step: f64) -> (u8, i32) {
    let exp = raw_step.log10().floor() as i32;
    let base = 10.0_f64.powi(exp);
    let frac = raw_step / base;
    if frac < std::f64::consts::SQRT_2 {
        (1, exp)
    } else if frac < 10.0_f64.sqrt() {
        (2, exp)
    } else if frac < 50.0_f64.sqrt() {
        (5, exp)
    } else {
        (1, exp + 1)
    }
}

fn step_down(mult: u8, exp: i32) -> (u8, i32) {
    match mult {
        5 => (2, exp),
        2 => (1, exp),
        _ => (5, exp - 1),
    }
}

fn step_value(mult: u8, exp: i32) -> f64 {
    (mult as f64) * 10.0_f64.powi(exp)
}

fn collect_ticks(min: f64, max: f64, step: f64, exp: i32) -> Vec<f64> {
    if !step.is_finite() || step <= 0.0 {
        return Vec::new();
    }
    let eps = step * 1e-9;
    let start_k = ((min - eps) / step).ceil();
    let end_k = ((max + eps) / step).floor();
    if !start_k.is_finite() || !end_k.is_finite() || end_k < start_k {
        return Vec::new();
    }
    let count = (end_k - start_k) as usize + 1;
    // Guard against absurdly tiny steps from extreme inputs.
    if count > 1024 {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let k = start_k + i as f64;
        let v = clean_decimal(k * step, exp);
        if v >= min - eps && v <= max + eps {
            out.push(v);
        }
    }
    out
}

fn clean_decimal(value: f64, step_exp: i32) -> f64 {
    let v = if (-12..0).contains(&step_exp) {
        let scale = 10.0_f64.powi(-step_exp);
        let scaled = value * scale;
        if scaled.is_finite() && scaled.abs() < 9e15 {
            scaled.round() / scale
        } else {
            value
        }
    } else {
        value
    };
    normalize_zero(v)
}

fn normalize_zero(v: f64) -> f64 {
    if v == 0.0 { 0.0 } else { v }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scale_applies_eight_percent_padding_and_round_trips() {
        let scale = Scale::from_values([100.0, 200.0], 10.0, 210.0);
        assert!((scale.min - 92.0).abs() < 1e-9);
        assert!((scale.max - 208.0).abs() < 1e-9);
        assert!((scale.value_to_y(scale.max) - 10.0).abs() < 1e-4);
        assert!((scale.value_to_y(scale.min) - 210.0).abs() < 1e-4);
        assert!((scale.y_to_value(10.0) - scale.max).abs() < 1e-4);
        assert!((scale.y_to_value(210.0) - scale.min).abs() < 1e-4);

        let mid_y = scale.value_to_y(150.0);
        assert!((mid_y - 110.0).abs() < 1e-4);
        assert!((scale.y_to_value(mid_y) - 150.0).abs() < 1e-4);
    }

    #[test]
    fn flat_values_produce_non_degenerate_scale() {
        let scale = Scale::from_values([42.0, 42.0, 42.0], 0.0, 100.0);
        assert!(scale.max > 42.0 && scale.min < 42.0);
        assert!((scale.value_to_y(42.0) - 50.0).abs() < 1e-4);
    }

    #[test]
    fn target_ticks_scales_with_pane_height_and_clamps() {
        assert_eq!(target_ticks(0.0), 2);
        assert_eq!(target_ticks(30.0), 2);
        assert_eq!(target_ticks(80.0), 2);
        assert_eq!(target_ticks(160.0), 4);
        assert_eq!(target_ticks(240.0), 6);
        assert_eq!(target_ticks(500.0), 8);
    }

    #[test]
    fn nice_ticks_uses_one_two_five_steps_and_handles_edge_ranges() {
        let ticks = nice_ticks(0.0, 100.0, 6);
        assert_eq!(ticks, vec![0.0, 20.0, 40.0, 60.0, 80.0, 100.0]);

        let small = nice_ticks(10.0, 10.05, 5);
        assert!(small.len() >= 2);
        let step = small[1] - small[0];
        assert!((step - 0.01).abs() < 1e-9 || (step - 0.02).abs() < 1e-9);

        // Edge case where initial rounded step exceeds span: steps down to guarantee >= 2 ticks.
        let tight = nice_ticks(0.1, 0.85, 2);
        assert!(tight.len() >= 2);
        for &t in &tight {
            assert!((0.1 - 1e-9..=0.85 + 1e-9).contains(&t));
        }

        // Negative-to-positive range includes exact 0.0 without -0.0.
        let signed = nice_ticks(-5.0, 5.0, 5);
        assert!(signed.contains(&0.0));
        assert!(signed.iter().all(|v| !v.is_sign_negative() || *v < 0.0));
    }
}
