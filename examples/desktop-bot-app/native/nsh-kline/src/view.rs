//! `<KLine data={bars} />`: paints [`crate::core`]'s geometry on native canvases. Scaffold (#2788): candles only,
//! every bar in view; panes, viewport, input, crosshair and accessibility come with v1.

use nsh_core::{
    SvgPaint,
    element::{RowText, Rows},
    prelude::*,
};

use crate::core::{
    Candle, Direction, LayoutOptions, Size as ChartSize, Viewport, bars_from_columns, layout,
};

/// The props of [`KLine`].
#[derive(Debug, Clone, PartialEq, Props)]
#[props(generic)]
pub struct KLineProps {
    /// The sessions, oldest first: `{ date, open, high, low, close, volume }` each. `open`, `high`, `low` and
    /// `volume` may be missing or `null`; a session without a close is left out.
    pub data: Prop<Rows>,
    /// The classes of a rising session's candle (its `fill-*` and `stroke-*`), such as the app's up color.
    pub up_class: Prop<Option<SharedString>>,
    /// The classes of a falling session's candle.
    pub down_class: Prop<Option<SharedString>>,
    /// The classes of a session that closed at its open, and of a close-only session.
    pub flat_class: Prop<Option<SharedString>>,
    /// What screen readers say of the chart.
    pub accessibility_label: Prop<Option<SharedString>>,
}

/// A candlestick chart of `data`.
#[component]
pub fn KLine(props: KLineProps, _cx: Scope<NoEvent>) -> impl IntoElement {
    let size = signal(Size::<Points>::default());
    let data = props.data;
    let geometry = computed(move || {
        let rows = data.get();
        let column = |key: &str| rows.column(key).map(<[f64]>::to_vec).unwrap_or_default();
        let dates: Vec<String> = RowText::key("date")
            .texts_now(&rows)
            .map(|texts| texts.iter().map(ToString::to_string).collect())
            .unwrap_or_default();
        let bars = bars_from_columns(
            &dates,
            &column("open"),
            &column("high"),
            &column("low"),
            &column("close"),
            &column("volume"),
        );
        let s = size.get();
        let viewport = Viewport::fit_all(bars.len(), s.width.0);
        let options = LayoutOptions {
            date_axis_height: 0.0,
            right_axis_padding: 0.0,
            ..Default::default()
        };
        layout(
            &bars,
            &viewport,
            &[],
            ChartSize {
                width: s.width.0,
                height: s.height.0,
            },
            &options,
            &|_| 0.0,
        )
        .candles
    });
    let layer = move |which: Option<Direction>, class: Prop<Option<SharedString>>| {
        view().absolute().inset_0().app_class(class).child(
            canvas(move || {
                let p = Painter::new()
                    .fill_style_from_view(SvgPaint::CurrentColor)
                    .stroke_style_from_view(SvgPaint::CurrentColor)
                    .line_width(px(1.0));
                geometry.with(|all| paint(p, all.iter().filter(|c| layer_of(c) == which)))
            })
            .absolute()
            .inset_0(),
        )
    };
    view()
        .relative()
        .accessible(true)
        .label(move || props.accessibility_label.get().unwrap_or_default())
        .on_layout(move |b: &Bounds<Points>| size.set(b.size))
        .child(layer(Some(Direction::Up), props.up_class))
        .child(layer(Some(Direction::Down), props.down_class))
        .child(layer(None, props.flat_class))
}

/// The layer a candle paints in: flat and close-only sessions share one.
fn layer_of(candle: &Candle) -> Option<Direction> {
    candle.direction.filter(|d| *d != Direction::Flat)
}

fn paint<'a>(p: Painter, candles: impl Iterator<Item = &'a Candle>) -> Painter {
    candles.fold(p, |p, c| {
        let p = match c.wick {
            Some((top, bottom)) => p
                .begin_path()
                .move_to(px(c.x), px(top))
                .line_to(px(c.x), px(bottom))
                .stroke(),
            None => p,
        };
        let height = (c.body.1 - c.body.0).max(1.0);
        p.fill_rect(
            px(c.x - c.width / 2.0),
            px(c.body.0),
            px(c.width),
            px(height),
        )
    })
}
