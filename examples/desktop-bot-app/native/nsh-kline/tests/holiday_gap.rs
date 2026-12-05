//! A shared acceptance case (byok-sdk#2790): six HKEX sessions around the Christmas 2026 closure. The chart places
//! sessions by index, so the closed days take no slot: the crosshair steps from 12-24 straight to 12-28, and every
//! pane reads the same session at the same x.

use std::collections::BTreeMap;

use nsh_kline::core::{Bar, Indicator, LayoutOptions, SeriesKind, Size, Viewport, layout, readout};
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    bars: Vec<FixtureBar>,
    expected: Expected,
}

#[derive(Deserialize)]
struct FixtureBar {
    date: String,
    open: f64,
    high: f64,
    low: f64,
    close: f64,
    volume: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Expected {
    sessions: usize,
    after: BTreeMap<String, String>,
    ma5: BTreeMap<String, f64>,
    vol_ma5: BTreeMap<String, f64>,
}

#[test]
fn closed_days_take_no_slot_and_the_averages_skip_them() {
    let fixture: Fixture = serde_json::from_str(include_str!("fixtures/hk-holiday-gap.json"))
        .expect("valid fixture JSON");
    let bars: Vec<Bar> = fixture
        .bars
        .iter()
        .map(|b| Bar {
            date: b.date.clone(),
            open: Some(b.open),
            high: Some(b.high),
            low: Some(b.low),
            close: b.close,
            volume: Some(b.volume),
        })
        .collect();
    let size = Size {
        width: 600.0,
        height: 400.0,
    };
    let options = LayoutOptions {
        show_volume: true,
        ..LayoutOptions::default()
    };
    // The plot's width, left of the value axis; the viewport maps it the same way both ways.
    let width = 540.0;
    let viewport = Viewport::fit_all(bars.len(), width);
    let indicators = [Indicator::Ma(5), Indicator::VolMa(5)];
    let frame = layout(
        &bars,
        &viewport,
        &indicators,
        size,
        &options,
        &|text: &str| text.len() as f32 * 6.0,
    );

    // Only the trading sessions, each in its own slot.
    assert_eq!(frame.candles.len(), fixture.expected.sessions);
    let volume = frame.volume.as_ref().expect("volume pane");
    assert_eq!(volume.bars.len(), fixture.expected.sessions);
    for (candle, bar) in frame.candles.iter().zip(&volume.bars) {
        assert_eq!(candle.index, bar.index);
        assert!(
            (candle.x - bar.x).abs() < 1e-3,
            "the price and volume panes put a session at the same x"
        );
    }

    // The session after 12-24 is 12-28, one slot to the right.
    let date = |index: usize| readout(&frame, index).expect("session").date;
    for (from, to) in &fixture.expected.after {
        let index = (0..bars.len())
            .find(|&i| &date(i) == from)
            .expect("from date");
        let next_x = viewport.index_to_x(index + 1, width);
        let next = viewport
            .bar_at(next_x, width, bars.len())
            .expect("a session under the next slot");
        assert_eq!(&date(next), to);
    }

    let value = |on: &str, kind: SeriesKind| {
        let index = (0..bars.len()).find(|&i| date(i) == on).expect("date");
        readout(&frame, index)
            .expect("session")
            .indicators
            .iter()
            .find(|v| v.kind == kind)
            .and_then(|v| v.value)
            .expect("indicator value")
    };
    for (on, expected) in &fixture.expected.ma5 {
        assert!(
            (value(on, SeriesKind::Ma(5)) - expected).abs() < 1e-9,
            "MA5 on {on}"
        );
    }
    for (on, expected) in &fixture.expected.vol_ma5 {
        assert!(
            (value(on, SeriesKind::VolMa(5)) - expected).abs() < 1e-9,
            "VOL MA5 on {on}"
        );
    }
}
