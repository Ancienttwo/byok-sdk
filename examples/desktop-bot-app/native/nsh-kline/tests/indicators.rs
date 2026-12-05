//! Integration tests verifying `nsh_kline::core::indicators` against KLineChart 10.1.1 golden fixtures.

use std::collections::BTreeMap;

use nsh_kline::core::{
    Bar,
    indicators::{boll, ema, kdj, ma, macd, rsi, vol_ma},
};
use serde::Deserialize;

const REL_TOL: f64 = 1e-9;
const ABS_TOL: f64 = 1e-12;

#[derive(Debug, Deserialize)]
struct Fixture {
    source: String,
    bars: Vec<FixtureBar>,
    expected: BTreeMap<String, Vec<Option<f64>>>,
}

#[derive(Debug, Deserialize)]
struct FixtureBar {
    date: String,
    open: Option<f64>,
    high: Option<f64>,
    low: Option<f64>,
    close: f64,
    volume: Option<f64>,
}

fn load_fixture() -> (Fixture, Vec<Bar>) {
    let raw = include_str!("fixtures/indicators.json");
    let fixture: Fixture = serde_json::from_str(raw).expect("valid indicator fixture JSON");
    assert_eq!(fixture.source, "klinecharts@10.1.1");
    assert!(fixture.bars.len() >= 100);
    // Confirm the fixture actually exercises close-only bars and missing volumes.
    assert!(
        fixture
            .bars
            .iter()
            .any(|b| b.open.is_none() && b.high.is_none() && b.low.is_none())
    );
    assert!(fixture.bars.iter().any(|b| b.volume.is_none()));

    let bars = fixture
        .bars
        .iter()
        .map(|b| Bar {
            date: b.date.clone(),
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
            volume: b.volume,
        })
        .collect();
    (fixture, bars)
}

fn assert_series_close(name: &str, actual: &[Option<f64>], expected: &[Option<f64>]) {
    assert_eq!(actual.len(), expected.len(), "{name}: length mismatch");
    for (i, (a, e)) in actual.iter().zip(expected.iter()).enumerate() {
        match (a, e) {
            (None, None) => {}
            (Some(av), Some(ev)) => {
                let diff = (av - ev).abs();
                let limit = (ev.abs() * REL_TOL).max(ABS_TOL);
                assert!(
                    diff <= limit,
                    "{name}[{i}]: actual={av:.15} expected={ev:.15} diff={diff:.3e} > limit={limit:.3e}"
                );
            }
            (a, e) => panic!("{name}[{i}]: Some/None mismatch: actual={a:?}, expected={e:?}"),
        }
    }
}

#[test]
fn ma_matches_klinechart_golden_fixture() {
    let (fixture, bars) = load_fixture();
    for (key, period) in [("MA5", 5), ("MA10", 10), ("MA20", 20), ("MA60", 60)] {
        assert_series_close(key, &ma(&bars, period), &fixture.expected[key]);
    }
}

#[test]
fn ema_matches_klinechart_golden_fixture() {
    let (fixture, bars) = load_fixture();
    for (key, period) in [("EMA6", 6), ("EMA12", 12), ("EMA20", 20)] {
        assert_series_close(key, &ema(&bars, period), &fixture.expected[key]);
    }
}

#[test]
fn boll_matches_klinechart_golden_fixture() {
    let (fixture, bars) = load_fixture();
    let out = boll(&bars, 20, 2.0);
    assert_series_close("BOLL_UP", &out.upper, &fixture.expected["BOLL_UP"]);
    assert_series_close("BOLL_MID", &out.middle, &fixture.expected["BOLL_MID"]);
    assert_series_close("BOLL_DN", &out.lower, &fixture.expected["BOLL_DN"]);
}

#[test]
fn macd_matches_klinechart_golden_fixture() {
    let (fixture, bars) = load_fixture();
    let out = macd(&bars, 12, 26, 9);
    assert_series_close("MACD_DIF", &out.dif, &fixture.expected["MACD_DIF"]);
    assert_series_close("MACD_DEA", &out.dea, &fixture.expected["MACD_DEA"]);
    assert_series_close("MACD_HIST", &out.histogram, &fixture.expected["MACD_HIST"]);
}

#[test]
fn rsi_matches_klinechart_golden_fixture() {
    let (fixture, bars) = load_fixture();
    for (key, period) in [("RSI6", 6), ("RSI12", 12), ("RSI24", 24)] {
        assert_series_close(key, &rsi(&bars, period), &fixture.expected[key]);
    }
}

#[test]
fn kdj_matches_klinechart_golden_fixture() {
    let (fixture, bars) = load_fixture();
    let out = kdj(&bars, 9, 3, 3);
    assert_series_close("KDJ_K", &out.k, &fixture.expected["KDJ_K"]);
    assert_series_close("KDJ_D", &out.d, &fixture.expected["KDJ_D"]);
    assert_series_close("KDJ_J", &out.j, &fixture.expected["KDJ_J"]);
}

#[test]
fn vol_ma_matches_klinechart_golden_fixture() {
    let (fixture, bars) = load_fixture();
    for (key, period) in [("VOL_MA5", 5), ("VOL_MA10", 10)] {
        assert_series_close(key, &vol_ma(&bars, period), &fixture.expected[key]);
    }
}
