//! What the view paints, in points from the chart's top left. Scaffold: every bar fits the frame, and the price scale
//! is the bars' extent. The viewport, nice ticks and panes replace this in v1 (#2788).

use super::{Bar, Direction};

/// The area the bars are drawn in, in points.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Frame {
    pub width: f32,
    pub height: f32,
}

/// One session's marks: a body from open to close and a wick from high to low, or a close tick alone.
#[derive(Debug, Clone, PartialEq)]
pub struct Candle {
    /// The center of the session's slot.
    pub x: f32,
    /// The body's width.
    pub width: f32,
    /// The body's top and bottom (equal for a flat session); for a close-only session, the close.
    pub body: (f32, f32),
    /// The wick's top and bottom; `None` without high and low.
    pub wick: Option<(f32, f32)>,
    /// `None` for a close-only session.
    pub direction: Option<Direction>,
}

/// The candles of `bars` across `frame`, one slot per bar.
pub fn candles(bars: &[Bar], frame: Frame) -> Vec<Candle> {
    if bars.is_empty() || frame.width <= 0.0 || frame.height <= 0.0 {
        return Vec::new();
    }
    let values = bars.iter().flat_map(|b| [b.high, b.low, b.open, Some(b.close)].into_iter().flatten());
    let (lo, hi) = values.fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), v| (lo.min(v), hi.max(v)));
    let span = if hi > lo { hi - lo } else { 1.0 };
    let y = |v: f64| ((hi - v) / span) as f32 * frame.height;
    let slot = frame.width / bars.len() as f32;
    let width = (slot * 0.7).max(1.0);
    bars.iter()
        .enumerate()
        .map(|(i, bar)| {
            let x = slot * (i as f32 + 0.5);
            let body = match bar.open {
                Some(open) => (y(open.max(bar.close)), y(open.min(bar.close))),
                None => (y(bar.close), y(bar.close)),
            };
            let wick = bar.high.zip(bar.low).map(|(h, l)| (y(h), y(l)));
            Candle { x, width, body, wick, direction: bar.direction() }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bar(open: f64, high: f64, low: f64, close: f64) -> Bar {
        Bar { date: String::new(), open: Some(open), high: Some(high), low: Some(low), close, volume: None }
    }

    #[test]
    fn the_extent_fills_the_frame() {
        let bars = [bar(10.0, 12.0, 8.0, 11.0), bar(11.0, 11.5, 9.0, 9.5)];
        let c = candles(&bars, Frame { width: 100.0, height: 40.0 });
        assert_eq!(c.len(), 2);
        assert_eq!(c[0].wick, Some((0.0, 40.0)));
        assert_eq!(c[0].x, 25.0);
        assert_eq!(c[0].direction, Some(Direction::Up));
        assert_eq!(c[1].direction, Some(Direction::Down));
        assert!(c[0].body.0 < c[0].body.1);
    }
}
