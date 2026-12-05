//! Technical indicators matching KLineChart `10.1.1` built-in calculations (ADR-061 D4).
//!
//! Every indicator computes over the full bar series and returns `Vec<Option<f64>>` aligned 1:1 with `bars`,
//! with `None` during warm-up until the required window fills.
//!
//! ## Formulas and seed rules (matching KLineChart 10.1.1)
//!
//! - **MA(`n`)**: arithmetic mean of the trailing `n` closes. `None` for `i < n - 1`.
//! - **EMA(`n`)**: `None` for `i < n - 1`. Seeded at `i == n - 1` with the simple moving average of the first `n`
//!   closes (`sum(close[0..n]) / n`). For `i > n - 1`, `ema[i] = (2 * close[i] + (n - 1) * ema[i - 1]) / (n + 1)`.
//! - **BOLL(`n`, `k`)**: `None` for `i < n - 1`. At `i >= n - 1`, `mid = MA(n)`,
//!   `md = sqrt(sum((close - mid)^2) / n)` (population standard deviation, denominator `n`),
//!   `upper = mid + k * md`, `lower = mid - k * md`.
//! - **MACD(`short`, `long`, `signal`)**: `ema_short` and `ema_long` use the EMA rule above.
//!   Let `m = max(short, long)`. `dif` is `None` for `i < m - 1`; for `i >= m - 1`, `dif[i] = ema_short - ema_long`.
//!   `dea` is `None` for `i < m + signal - 2`; seeded at `i == m + signal - 2` with the SMA of the first `signal`
//!   `dif` values, then updated with `dea[i] = (2 * dif[i] + (signal - 1) * dea[i - 1]) / (signal + 1)`.
//!   `histogram = (dif - dea) * 2` (defined wherever `dea` is defined).
//! - **RSI(`n`)**: `change[0] = 0`, `change[i] = close[i] - close[i - 1]` for `i > 0`, `gain = max(change, 0)`,
//!   `loss = max(-change, 0)`. `None` for `i < n` (first value at `i == n`). Seeded at `i == n` with
//!   `avg_gain = sum(gain[0..=n]) / n` and `avg_loss = sum(loss[0..=n]) / n`; for `i > n`, Wilder's RMA:
//!   `avg = (prev_avg * (n - 1) + current) / n`. If `avg_loss == 0`, returns `100.0` (including when `avg_gain == 0`);
//!   else if `avg_gain == 0`, returns `0.0`; else `100.0 - 100.0 / (1.0 + avg_gain / avg_loss)`.
//! - **KDJ(`n`, `k_period`, `d_period`)**: `None` for `i < n - 1`. At `i >= n - 1`, over the trailing `n` bars,
//!   `hn = max(high.unwrap_or(close))` and `ln = min(low.unwrap_or(close))` (close-only bars substitute `close` as
//!   required by KLineChart's `KLineData` contract). `diff = hn - ln`,
//!   `rsv = ((close - ln) / (if diff == 0 { 1 } else { diff })) * 100`.
//!   `prev_k` and `prev_d` default to `50.0` when absent (including at `i == n - 1`):
//!   `k = ((k_period - 1) * prev_k + rsv) / k_period`,
//!   `d = ((d_period - 1) * prev_d + k) / d_period`,
//!   `j = 3 * k - 2 * d`.
//! - **VOL MA(`n`)**: simple moving average of `volume.unwrap_or(0.0)` over `n` bars (`None` for `i < n - 1`),
//!   matching KLineChart's `kLineData.volume ?? 0`.

use super::Bar;

/// Technical indicator specification with configurable parameters.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Indicator {
    /// Simple moving average of `close` over `period` bars (main-pane overlay; defaults: `5, 10, 20, 60`).
    Ma(usize),
    /// Exponential moving average of `close` over `period` bars (main-pane overlay; defaults: `6, 12, 20`).
    Ema(usize),
    /// Bollinger Bands over `period` bars with `multiplier` population standard deviations (main-pane overlay).
    Boll {
        /// Moving average and standard deviation window length, in bars (default: `20`).
        period: usize,
        /// Band width multiplier in standard deviations (default: `2.0`).
        multiplier: f64,
    },
    /// Moving Average Convergence Divergence (sub-pane indicator).
    Macd {
        /// Fast EMA period, in bars (default: `12`).
        short: usize,
        /// Slow EMA period, in bars (default: `26`).
        long: usize,
        /// Signal (`DEA`) EMA period, in bars (default: `9`).
        signal: usize,
    },
    /// Relative Strength Index over `period` bars (sub-pane indicator; defaults: `6, 12, 24`).
    Rsi(usize),
    /// Stochastic KDJ oscillator (sub-pane indicator).
    Kdj {
        /// High/low lookback window length, in bars (default: `9`).
        period: usize,
        /// K smoothing period, in bars (default: `3`).
        k_period: usize,
        /// D smoothing period, in bars (default: `3`).
        d_period: usize,
    },
    /// Simple moving average of volume over `period` bars (volume-pane overlay; defaults: `5, 10`).
    VolMa(usize),
}

impl Indicator {
    /// Default MA overlays: 5, 10, 20 and 60 bars.
    pub const fn default_ma() -> [Self; 4] {
        [Self::Ma(5), Self::Ma(10), Self::Ma(20), Self::Ma(60)]
    }

    /// Default EMA overlays: 6, 12 and 20 bars.
    pub const fn default_ema() -> [Self; 3] {
        [Self::Ema(6), Self::Ema(12), Self::Ema(20)]
    }

    /// Default Bollinger Bands overlay: period `20`, multiplier `2.0`.
    pub const fn default_boll() -> Self {
        Self::Boll {
            period: 20,
            multiplier: 2.0,
        }
    }

    /// Default MACD sub-pane indicator: short `12`, long `26`, signal `9`.
    pub const fn default_macd() -> Self {
        Self::Macd {
            short: 12,
            long: 26,
            signal: 9,
        }
    }

    /// Default RSI sub-pane lines: 6, 12 and 24 bars.
    pub const fn default_rsi() -> [Self; 3] {
        [Self::Rsi(6), Self::Rsi(12), Self::Rsi(24)]
    }

    /// Default KDJ sub-pane indicator: period `9`, K smoothing `3`, D smoothing `3`.
    pub const fn default_kdj() -> Self {
        Self::Kdj {
            period: 9,
            k_period: 3,
            d_period: 3,
        }
    }

    /// Default volume moving averages: 5 and 10 bars.
    pub const fn default_vol_ma() -> [Self; 2] {
        [Self::VolMa(5), Self::VolMa(10)]
    }

    /// Returns `true` if this indicator overlays on the main price pane.
    pub const fn is_main_overlay(&self) -> bool {
        matches!(self, Self::Ma(_) | Self::Ema(_) | Self::Boll { .. })
    }

    /// Returns `true` if this indicator overlays on the volume pane.
    pub const fn is_volume_overlay(&self) -> bool {
        matches!(self, Self::VolMa(_))
    }

    /// Returns `true` if this indicator plots in a dedicated indicator sub-pane.
    pub const fn is_sub_pane(&self) -> bool {
        matches!(self, Self::Macd { .. } | Self::Rsi(_) | Self::Kdj { .. })
    }
}

/// Output series for Bollinger Bands (`BOLL`), aligned 1:1 with the input bars.
#[derive(Debug, Clone, PartialEq)]
pub struct BollOutput {
    /// Upper band (`mid + k * md`).
    pub upper: Vec<Option<f64>>,
    /// Middle band (`MA(period)`).
    pub middle: Vec<Option<f64>>,
    /// Lower band (`mid - k * md`).
    pub lower: Vec<Option<f64>>,
}

/// Output series for `MACD`, aligned 1:1 with the input bars.
#[derive(Debug, Clone, PartialEq)]
pub struct MacdOutput {
    /// Fast EMA minus slow EMA (`DIF`).
    pub dif: Vec<Option<f64>>,
    /// Signal EMA of `DIF` (`DEA`).
    pub dea: Vec<Option<f64>>,
    /// MACD histogram `(DIF - DEA) * 2`.
    pub histogram: Vec<Option<f64>>,
}

/// Output series for `KDJ`, aligned 1:1 with the input bars.
#[derive(Debug, Clone, PartialEq)]
pub struct KdjOutput {
    /// Fast stochastic line `K`.
    pub k: Vec<Option<f64>>,
    /// Slow stochastic line `D`.
    pub d: Vec<Option<f64>>,
    /// Divergence line `J = 3 * K - 2 * D`.
    pub j: Vec<Option<f64>>,
}

/// Computed series produced by [`compute`] for any [`Indicator`].
#[derive(Debug, Clone, PartialEq)]
pub enum IndicatorOutput {
    /// Single-line indicator (`MA`, `EMA`, `RSI`, `VOL MA`).
    Line(Vec<Option<f64>>),
    /// Bollinger Bands (`upper`, `middle`, `lower`).
    Boll(BollOutput),
    /// MACD (`dif`, `dea`, `histogram`).
    Macd(MacdOutput),
    /// KDJ (`k`, `d`, `j`).
    Kdj(KdjOutput),
}

/// Computes `indicator` across all `bars`.
pub fn compute(bars: &[Bar], indicator: Indicator) -> IndicatorOutput {
    match indicator {
        Indicator::Ma(period) => IndicatorOutput::Line(ma(bars, period)),
        Indicator::Ema(period) => IndicatorOutput::Line(ema(bars, period)),
        Indicator::Boll { period, multiplier } => {
            IndicatorOutput::Boll(boll(bars, period, multiplier))
        }
        Indicator::Macd {
            short,
            long,
            signal,
        } => IndicatorOutput::Macd(macd(bars, short, long, signal)),
        Indicator::Rsi(period) => IndicatorOutput::Line(rsi(bars, period)),
        Indicator::Kdj {
            period,
            k_period,
            d_period,
        } => IndicatorOutput::Kdj(kdj(bars, period, k_period, d_period)),
        Indicator::VolMa(period) => IndicatorOutput::Line(vol_ma(bars, period)),
    }
}

/// Computes the simple moving average of `close` over `period` bars (`None` for `i < period - 1`).
pub fn ma(bars: &[Bar], period: usize) -> Vec<Option<f64>> {
    if period == 0 {
        return vec![None; bars.len()];
    }
    let mut out = vec![None; bars.len()];
    let mut sum = 0.0;
    for (i, bar) in bars.iter().enumerate() {
        sum += bar.close;
        if i >= period - 1 {
            out[i] = Some(sum / period as f64);
            sum -= bars[i + 1 - period].close;
        }
    }
    out
}

/// Computes the exponential moving average of `close` over `period` bars, seeded at `i == period - 1` with the SMA of
/// the first `period` closes (`None` for `i < period - 1`).
pub fn ema(bars: &[Bar], period: usize) -> Vec<Option<f64>> {
    if period == 0 {
        return vec![None; bars.len()];
    }
    let mut out = vec![None; bars.len()];
    let mut close_sum = 0.0;
    let mut prev = 0.0;
    let p_f = period as f64;
    for (i, bar) in bars.iter().enumerate() {
        close_sum += bar.close;
        if i >= period - 1 {
            let val = if i == period - 1 {
                close_sum / p_f
            } else {
                (2.0 * bar.close + (p_f - 1.0) * prev) / (p_f + 1.0)
            };
            prev = val;
            out[i] = Some(val);
        }
    }
    out
}

/// Computes Bollinger Bands (`mid = MA(period)`, `upper/lower = mid ± multiplier * population_stddev`).
pub fn boll(bars: &[Bar], period: usize, multiplier: f64) -> BollOutput {
    let n = bars.len();
    let mut upper = vec![None; n];
    let mut middle = vec![None; n];
    let mut lower = vec![None; n];
    if period == 0 || !multiplier.is_finite() {
        return BollOutput {
            upper,
            middle,
            lower,
        };
    }
    let p_f = period as f64;
    let mut close_sum = 0.0;
    for (i, bar) in bars.iter().enumerate() {
        close_sum += bar.close;
        if i >= period - 1 {
            let start = i + 1 - period;
            let mid = close_sum / p_f;
            let mut sq_sum = 0.0;
            for b in &bars[start..=i] {
                let d = b.close - mid;
                sq_sum += d * d;
            }
            let md = (sq_sum.abs() / p_f).sqrt();
            middle[i] = Some(mid);
            upper[i] = Some(mid + multiplier * md);
            lower[i] = Some(mid - multiplier * md);
            close_sum -= bars[start].close;
        }
    }
    BollOutput {
        upper,
        middle,
        lower,
    }
}

/// Computes MACD (`DIF`, `DEA`, and histogram `(DIF - DEA) * 2`) with SMA-seeded EMAs matching KLineChart 10.1.1.
pub fn macd(bars: &[Bar], short: usize, long: usize, signal: usize) -> MacdOutput {
    let n = bars.len();
    let mut dif_out = vec![None; n];
    let mut dea_out = vec![None; n];
    let mut hist_out = vec![None; n];
    if short == 0 || long == 0 || signal == 0 {
        return MacdOutput {
            dif: dif_out,
            dea: dea_out,
            histogram: hist_out,
        };
    }

    let max_period = short.max(long);
    let short_f = short as f64;
    let long_f = long as f64;
    let signal_f = signal as f64;

    let mut close_sum = 0.0;
    let mut ema_short = 0.0;
    let mut ema_long = 0.0;
    let mut dif_sum = 0.0;
    let mut dea = 0.0;

    for (i, bar) in bars.iter().enumerate() {
        let close = bar.close;
        close_sum += close;

        if i >= short - 1 {
            ema_short = if i == short - 1 {
                close_sum / short_f
            } else {
                (2.0 * close + (short_f - 1.0) * ema_short) / (short_f + 1.0)
            };
        }
        if i >= long - 1 {
            ema_long = if i == long - 1 {
                close_sum / long_f
            } else {
                (2.0 * close + (long_f - 1.0) * ema_long) / (long_f + 1.0)
            };
        }
        if i >= max_period - 1 {
            let dif = ema_short - ema_long;
            dif_out[i] = Some(dif);
            dif_sum += dif;
            if i >= max_period + signal - 2 {
                dea = if i == max_period + signal - 2 {
                    dif_sum / signal_f
                } else {
                    (2.0 * dif + (signal_f - 1.0) * dea) / (signal_f + 1.0)
                };
                dea_out[i] = Some(dea);
                hist_out[i] = Some((dif - dea) * 2.0);
            }
        }
    }

    MacdOutput {
        dif: dif_out,
        dea: dea_out,
        histogram: hist_out,
    }
}

/// Computes Relative Strength Index over `period` bars using Wilder's RMA (`None` for `i < period`; first value at
/// `i == period`).
///
/// Matches KLineChart 10.1.1: when `avg_loss == 0.0` (including when `avg_gain == 0.0` on a flat series), yields
/// `100.0`; otherwise when `avg_gain == 0.0`, yields `0.0`.
pub fn rsi(bars: &[Bar], period: usize) -> Vec<Option<f64>> {
    if period == 0 {
        return vec![None; bars.len()];
    }
    let mut out = vec![None; bars.len()];
    let p_f = period as f64;
    let mut gain_sum = 0.0;
    let mut loss_sum = 0.0;
    let mut avg_gain: Option<f64> = None;
    let mut avg_loss: Option<f64> = None;

    for (i, bar) in bars.iter().enumerate() {
        let change = if i == 0 {
            0.0
        } else {
            bar.close - bars[i - 1].close
        };
        let gain = change.max(0.0);
        let loss = (-change).max(0.0);
        gain_sum += gain;
        loss_sum += loss;

        if i < period {
            continue;
        }

        let (ag, al) = match (avg_gain, avg_loss) {
            (Some(pg), Some(pl)) => (
                (pg * (p_f - 1.0) + gain) / p_f,
                (pl * (p_f - 1.0) + loss) / p_f,
            ),
            _ => (gain_sum / p_f, loss_sum / p_f),
        };
        avg_gain = Some(ag);
        avg_loss = Some(al);

        let val = if al == 0.0 {
            100.0
        } else if ag == 0.0 {
            0.0
        } else {
            100.0 - 100.0 / (1.0 + ag / al)
        };
        out[i] = Some(val);
    }
    out
}

/// Computes stochastic `KDJ` with initial prior `K = 50` and `D = 50` (`None` for `i < period - 1`).
///
/// Close-only bars (`high`/`low` absent) use `close` for both high and low, matching KLineChart's `KLineData`
/// contract. When the window's `high - low == 0`, denominator `1.0` is used as in KLineChart 10.1.1.
pub fn kdj(bars: &[Bar], period: usize, k_period: usize, d_period: usize) -> KdjOutput {
    let n = bars.len();
    let mut k_out = vec![None; n];
    let mut d_out = vec![None; n];
    let mut j_out = vec![None; n];
    if period == 0 || k_period == 0 || d_period == 0 {
        return KdjOutput {
            k: k_out,
            d: d_out,
            j: j_out,
        };
    }

    let kp_f = k_period as f64;
    let dp_f = d_period as f64;
    let mut prev_k = 50.0;
    let mut prev_d = 50.0;

    for (i, bar) in bars.iter().enumerate() {
        if i < period - 1 {
            continue;
        }
        let start = i + 1 - period;
        let mut hn = f64::NEG_INFINITY;
        let mut ln = f64::INFINITY;
        for b in &bars[start..=i] {
            hn = hn.max(b.high.unwrap_or(b.close));
            ln = ln.min(b.low.unwrap_or(b.close));
        }
        let diff = hn - ln;
        let rsv = ((bar.close - ln) / if diff == 0.0 { 1.0 } else { diff }) * 100.0;
        let k = ((kp_f - 1.0) * prev_k + rsv) / kp_f;
        let d = ((dp_f - 1.0) * prev_d + k) / dp_f;
        let j = 3.0 * k - 2.0 * d;

        prev_k = k;
        prev_d = d;
        k_out[i] = Some(k);
        d_out[i] = Some(d);
        j_out[i] = Some(j);
    }

    KdjOutput {
        k: k_out,
        d: d_out,
        j: j_out,
    }
}

/// Computes the simple moving average of `volume` over `period` bars (`None` for `i < period - 1`).
///
/// Missing volumes (`None`) are treated as `0.0`, matching KLineChart 10.1.1's `volume ?? 0`.
pub fn vol_ma(bars: &[Bar], period: usize) -> Vec<Option<f64>> {
    if period == 0 {
        return vec![None; bars.len()];
    }
    let mut out = vec![None; bars.len()];
    let mut sum = 0.0;
    for (i, bar) in bars.iter().enumerate() {
        sum += bar.volume.unwrap_or(0.0);
        if i >= period - 1 {
            out[i] = Some(sum / period as f64);
            sum -= bars[i + 1 - period].volume.unwrap_or(0.0);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close_bars(closes: &[f64]) -> Vec<Bar> {
        closes
            .iter()
            .enumerate()
            .map(|(i, &c)| Bar {
                date: format!("2026-01-{:02}", i + 1),
                open: Some(c),
                high: Some(c + 1.0),
                low: Some(c - 1.0),
                close: c,
                volume: Some(100.0 * (i as f64 + 1.0)),
            })
            .collect()
    }

    #[test]
    fn zero_period_returns_all_none_without_panicking() {
        let bars = close_bars(&[10.0, 11.0, 12.0]);
        assert_eq!(ma(&bars, 0), vec![None, None, None]);
        assert_eq!(ema(&bars, 0), vec![None, None, None]);
        assert_eq!(rsi(&bars, 0), vec![None, None, None]);
        assert_eq!(vol_ma(&bars, 0), vec![None, None, None]);
        let b = boll(&bars, 0, 2.0);
        assert_eq!(b.middle, vec![None, None, None]);
        let m = macd(&bars, 0, 26, 9);
        assert_eq!(m.dif, vec![None, None, None]);
        let k = kdj(&bars, 0, 3, 3);
        assert_eq!(k.k, vec![None, None, None]);
    }

    #[test]
    fn ema_seeds_with_sma_and_rsi_handles_flat_and_monotonic_series() {
        let bars = close_bars(&[10.0, 20.0, 30.0, 40.0]);
        let e = ema(&bars, 3);
        assert_eq!(e[0], None);
        assert_eq!(e[1], None);
        assert!((e[2].unwrap() - 20.0).abs() < 1e-12); // SMA(10, 20, 30) = 20
        assert!((e[3].unwrap() - 30.0).abs() < 1e-12); // (2*40 + 2*20) / 4 = 30

        // Flat series: avg_loss == 0 -> RSI == 100 per KLineChart 10.1.1.
        let flat = close_bars(&[50.0, 50.0, 50.0, 50.0]);
        let r_flat = rsi(&flat, 2);
        assert_eq!(r_flat[0], None);
        assert_eq!(r_flat[1], None);
        assert_eq!(r_flat[2], Some(100.0));
        assert_eq!(r_flat[3], Some(100.0));

        // Monotonic decline: avg_gain == 0, avg_loss > 0 -> RSI == 0.
        let down = close_bars(&[40.0, 30.0, 20.0, 10.0]);
        let r_down = rsi(&down, 2);
        assert_eq!(r_down[2], Some(0.0));
        assert_eq!(r_down[3], Some(0.0));
    }

    #[test]
    fn kdj_flat_window_and_initial_seed_match_klinechart() {
        // Close-only flat bars: hn == ln == close => rsv == 0, k = (2*50 + 0)/3 = 33.333...
        let bars: Vec<Bar> = (0..5)
            .map(|i| Bar {
                date: format!("2026-01-{:02}", i + 1),
                open: None,
                high: None,
                low: None,
                close: 100.0,
                volume: None,
            })
            .collect();
        let out = kdj(&bars, 3, 3, 3);
        assert_eq!(out.k[0], None);
        assert_eq!(out.k[1], None);
        let k2 = out.k[2].unwrap();
        let d2 = out.d[2].unwrap();
        let j2 = out.j[2].unwrap();
        assert!((k2 - 100.0 / 3.0).abs() < 1e-12);
        assert!((d2 - (100.0 + k2) / 3.0).abs() < 1e-12);
        assert!((j2 - (3.0 * k2 - 2.0 * d2)).abs() < 1e-12);
    }

    #[test]
    fn compute_dispatches_all_default_indicators() {
        let bars = close_bars(
            &(0..70)
                .map(|i| 100.0 + (i as f64) * 0.5)
                .collect::<Vec<_>>(),
        );
        for ind in Indicator::default_ma() {
            assert!(ind.is_main_overlay());
            assert!(
                matches!(compute(&bars, ind), IndicatorOutput::Line(v) if v.len() == bars.len())
            );
        }
        for ind in Indicator::default_ema() {
            assert!(ind.is_main_overlay());
            assert!(
                matches!(compute(&bars, ind), IndicatorOutput::Line(v) if v.len() == bars.len())
            );
        }
        assert!(Indicator::default_boll().is_main_overlay());
        assert!(matches!(
            compute(&bars, Indicator::default_boll()),
            IndicatorOutput::Boll(_)
        ));
        assert!(Indicator::default_macd().is_sub_pane());
        assert!(matches!(
            compute(&bars, Indicator::default_macd()),
            IndicatorOutput::Macd(_)
        ));
        for ind in Indicator::default_rsi() {
            assert!(ind.is_sub_pane());
            assert!(
                matches!(compute(&bars, ind), IndicatorOutput::Line(v) if v.len() == bars.len())
            );
        }
        assert!(Indicator::default_kdj().is_sub_pane());
        assert!(matches!(
            compute(&bars, Indicator::default_kdj()),
            IndicatorOutput::Kdj(_)
        ));
        for ind in Indicator::default_vol_ma() {
            assert!(ind.is_volume_overlay());
            assert!(
                matches!(compute(&bars, ind), IndicatorOutput::Line(v) if v.len() == bars.len())
            );
        }
    }
}
