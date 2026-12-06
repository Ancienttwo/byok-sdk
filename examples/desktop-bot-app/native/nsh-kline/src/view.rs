//! `<KLine data={bars} />`: paints [`crate::core`]'s [`Frame`] on native canvases and turns pointer, wheel, pinch,
//! touch and key events into [`GestureRecognizer`] input. All per-frame work runs in Rust.
//!
//! Colors come from the app's classes: each canvas sits in a view with one of the class props, and paints with that
//! view's `fill-*` / `stroke-*` (`fill_style_from_view`). Text (axes, legend, crosshair tags) is ordinary NSH text, so it
//! takes the app's font, CJK fallback and text classes.

use std::{cell::RefCell, rc::Rc, time::Duration};

use nsh_core::{
    AccessibilityValue, PanActivation, SvgPaint, TouchEvent, TouchPhase,
    element::{RowText, Rows},
    prelude::*,
    time::{Instant, now},
};

use crate::core::{
    self, Action, Bar, Candle, DateTickKind, Direction, Fling, Frame, GestureRecognizer, Indicator,
    InputEvent, Key, LayoutOptions, PaneRatios, Point as CorePoint, Readout, Rect, Sign, Viewport,
    bars_from_columns, layout, readout,
};

/// The bars shown when the data first arrives (fewer when the chart is narrow).
const INITIAL_BARS: usize = 90;
/// The font the axis labels are measured with: `text_xs`'s size; the text views draw in the app's own font at it.
const LABEL_FONT: &str = "12px sans-serif";
/// The height of one legend line (`text_xs`), in points.
const LEGEND_LINE: f32 = 16.0;
/// A tag's horizontal padding (`px-1` in the usual `tagClass`), in points, for placing it and clearing labels under it.
const TAG_PAD: f32 = 4.0;
/// A frame of the fling's animation.
const FRAME: Duration = Duration::from_millis(16);
/// The line slots a chart colors with `seriesClasses`.
const SERIES_SLOTS: usize = 6;

/// The overlay drawn on the price pane.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, PropEnum)]
pub enum KLineOverlay {
    /// Moving averages 5, 10, 20, 60.
    #[default]
    Ma,
    /// Exponential moving averages 6, 12, 20.
    Ema,
    /// Bollinger bands 20, 2.
    Boll,
    /// No overlay.
    None,
}

/// The indicator drawn in its own pane under the volume.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, PropEnum)]
pub enum KLineIndicator {
    /// No indicator pane.
    #[default]
    None,
    /// MACD 12, 26, 9.
    Macd,
    /// RSI 6, 12, 24.
    Rsi,
    /// KDJ 9, 3, 3.
    Kdj,
}

/// The props of [`KLine`].
#[derive(Debug, Clone, PartialEq, Props)]
#[props(generic)]
pub struct KLineProps {
    /// The sessions, oldest first: `{ date, open, high, low, close, volume }` each. `open`, `high`, `low` and
    /// `volume` may be missing or `null`: a session without all of open, high and low draws its close only.
    pub data: Prop<Rows>,
    /// The overlay on the price pane (moving averages by default).
    #[prop(default)]
    pub overlay: Prop<KLineOverlay>,
    /// The indicator pane under the volume (none by default).
    #[prop(default)]
    pub indicator: Prop<KLineIndicator>,
    /// Whether the volume pane shows (default true).
    #[prop(default = true)]
    pub volume: Prop<bool>,
    /// The classes of a rising session (candle, volume bar, positive MACD bar), such as the app's up color.
    pub up_class: Prop<Option<SharedString>>,
    /// The classes of a falling session.
    pub down_class: Prop<Option<SharedString>>,
    /// The classes of a session that closed at its open, and of a close-only session.
    pub flat_class: Prop<Option<SharedString>>,
    /// The classes of the lines, in order: the overlay's (MA5, MA10, …), and again from the first for the
    /// indicator pane's (DIF, DEA; K, D, J) and the volume averages.
    #[prop(default)]
    pub series_classes: Prop<Vec<SharedString>>,
    /// The classes of the grid lines.
    pub grid_class: Prop<Option<SharedString>>,
    /// The classes of the crosshair lines.
    pub crosshair_class: Prop<Option<SharedString>>,
    /// The classes of the axis labels, the legend and the crosshair tags.
    pub label_class: Prop<Option<SharedString>>,
    /// The classes of the boxes behind the crosshair's price and date tags (a background and padding).
    pub tag_class: Prop<Option<SharedString>>,
    /// What screen readers say of the chart.
    pub accessibility_label: Prop<Option<SharedString>>,
}

/// The reactive state the handlers change.
#[derive(Clone, Copy)]
struct Ctx {
    viewport: Signal<Viewport>,
    /// Where the pointer or the finger shows the crosshair, in points.
    crosshair: Signal<Option<CorePoint>>,
    /// Where a tap pinned the crosshair, on touch screens where nothing hovers. It stays when the finger lifts.
    pinned: Signal<Option<CorePoint>>,
    plot_width: Signal<f32>,
    len: Memo<usize>,
}

impl Ctx {
    /// Where the crosshair shows: under the pointer or finger, else where a tap pinned it.
    fn at(self) -> Option<CorePoint> {
        self.crosshair.get().or_else(|| self.pinned.get())
    }
}

/// What the handlers keep between events.
struct Input {
    recognizer: GestureRecognizer,
    /// The mouse button is down: moves are a drag.
    mouse_down: bool,
    fling: Option<Fling>,
    fling_task: Option<Spawned<()>>,
    deadline_task: Option<Spawned<()>>,
    /// The recognizer's clock starts here.
    epoch: Instant,
}

impl Input {
    fn ms(&self) -> f64 {
        now().duration_since(self.epoch).as_secs_f64() * 1000.0
    }

    fn stop_fling(&mut self) {
        self.fling = None;
        if let Some(task) = self.fling_task.take() {
            task.cancel();
        }
    }
}

type Shared = Rc<RefCell<Input>>;

/// A candlestick chart of `data` with volume and indicator panes, zoom, pan and a crosshair.
#[component]
pub fn KLine(props: KLineProps, _cx: Scope<NoEvent>) -> impl IntoElement {
    let size = signal(Size::<Points>::default());
    let data = props.data;
    let bars = computed(move || bars_of(&data.get()));
    let indicators = computed(move || {
        indicators_of(
            props.overlay.get(),
            props.indicator.get(),
            props.volume.get(),
        )
    });
    let ctx = Ctx {
        viewport: signal(Viewport::default()),
        crosshair: signal(None),
        pinned: signal(None),
        plot_width: signal(0.0),
        len: computed(move || bars.with(Vec::len)),
    };

    // New data, or a first size: show the last sessions.
    effect(move || {
        let (n, width) = (ctx.len.get(), size.get().width.0);
        if width > 0.0 {
            ctx.viewport.set(Viewport::fit_last(n, INITIAL_BARS, width));
        }
    });

    let frame = computed(move || {
        let s = size.get();
        let options = LayoutOptions {
            show_volume: props.volume.get(),
            // The price pane's legend has two lines (the session, its overlay); each lower pane has one.
            main_legend_height: LEGEND_LINE * 2.0 + 4.0,
            sub_legend_height: LEGEND_LINE + 2.0,
            // The lower panes carry a legend line too, so they get more than KLineChart's 15% each.
            pane_ratios: PaneRatios {
                main: 0.6,
                volume: 0.2,
                indicator: 0.2,
            },
            ..LayoutOptions::default()
        };
        let measure = |text: &str| measure_text(LABEL_FONT, text).0;
        let viewport = ctx.viewport.get();
        bars.with(|bars| {
            indicators.with(|indicators| {
                layout(
                    bars,
                    &viewport,
                    indicators,
                    core::Size {
                        width: s.width.0,
                        height: s.height.0,
                    },
                    &options,
                    &measure,
                )
            })
        })
    });
    effect(move || {
        ctx.plot_width
            .set(frame.with(|f| (f.size.width - f.right_axis_width).max(0.0)))
    });

    let hovered = computed(move || {
        let point = ctx.at()?;
        ctx.viewport
            .get()
            .bar_at(point.x, ctx.plot_width.get(), ctx.len.get())
    });
    let current = computed(move || hovered.get().and_then(|i| frame.with(|f| readout(f, i))));
    // The legend shows the last session's values until the crosshair picks another.
    let legend_row = computed(move || {
        let index = hovered.get().or_else(|| ctx.len.get().checked_sub(1))?;
        frame.with(|f| readout(f, index))
    });

    let input: Shared = Rc::new(RefCell::new(Input {
        recognizer: GestureRecognizer::new(),
        mouse_down: false,
        fling: None,
        fling_task: None,
        deadline_task: None,
        epoch: now(),
    }));

    let classes = props.series_classes;
    let spots = tag_spots(frame, ctx, hovered);
    let series_class = move |i: usize| move || classes.with(|c| c.get(i).cloned());

    view()
        .relative()
        .overflow_hidden()
        .accessible(true)
        .label(move || props.accessibility_label.get().unwrap_or_default())
        .accessibility_value(move || {
            current.with(|r| {
                r.as_ref().map(|r| AccessibilityValue {
                    text: Some(describe(r)),
                    ..Default::default()
                })
            })
        })
        .on_layout(move |b: &Bounds<Points>| size.set(b.size))
        .child(layer(props.grid_class, frame, paint_grid))
        .child(layer(props.up_class, frame, |p, f| {
            paint_direction(p, f, Some(Direction::Up))
        }))
        .child(layer(props.down_class, frame, |p, f| {
            paint_direction(p, f, Some(Direction::Down))
        }))
        .child(layer(props.flat_class, frame, |p, f| {
            paint_direction(p, f, None)
        }))
        .children(
            (0..SERIES_SLOTS)
                .map(|i| layer(series_class(i), frame, move |p, f| paint_series(p, f, i)))
                .collect::<Vec<_>>(),
        )
        .child(crosshair_layer(props.crosshair_class, frame, ctx, hovered))
        .child(labels(frame, spots, props.label_class))
        .child(legend(frame, legend_row, props.label_class))
        .child(tags(spots, props.tag_class, props.label_class))
        .child(surface(input, ctx))
}

/// The transparent view on top that hears every event, so every position is in the chart's own points.
fn surface(input: Shared, ctx: Ctx) -> impl IntoElement {
    let focused = signal(false);
    let keys: &'static [(&str, Key)] = &[
        ("left", Key::Left),
        ("right", Key::Right),
        ("home", Key::Home),
        ("end", Key::End),
        ("=", Key::ZoomIn),
        ("shift+=", Key::ZoomIn),
        ("-", Key::ZoomOut),
        ("escape", Key::Escape),
    ];
    {
        let input = input.clone();
        effect(move || {
            if !focused.get() {
                return;
            }
            for &(keystroke, key) in keys {
                let input = input.clone();
                on_key_with(
                    keystroke,
                    KeyOptions {
                        repeat: key != Key::Escape,
                        for_focus: true,
                        ..Default::default()
                    },
                    move |_| {
                        if key == Key::Escape {
                            ctx.pinned.set(None);
                        }
                        feed(&input, ctx, &[InputEvent::KeyDown(key)]);
                    },
                );
            }
        });
    }
    let (i_move, i_leave, i_up, i_wheel, i_pinch, i_touch) = (
        input.clone(),
        input.clone(),
        input.clone(),
        input.clone(),
        input.clone(),
        input,
    );
    view()
        .absolute()
        .inset_0()
        .focusable(true)
        .on_focus(move || focused.set(true))
        .on_blur(move || focused.set(false))
        .on_mouse_move(move |e: &MouseEvent| {
            if is_touch(e.pointer_type) {
                return;
            }
            let pos = point(e.position);
            let down = e.pressed_button.is_some();
            let started = {
                let mut state = i_move.borrow_mut();
                let started = down && !state.mouse_down;
                state.mouse_down = down;
                started
            };
            if started {
                feed(
                    &i_move,
                    ctx,
                    &[InputEvent::MouseDown { pos }, InputEvent::MouseMove { pos }],
                );
            } else {
                feed(&i_move, ctx, &[InputEvent::MouseMove { pos }]);
            }
        })
        .on_mouse_leave(move |_: &MouseEvent| {
            i_leave.borrow_mut().mouse_down = false;
            feed(&i_leave, ctx, &[InputEvent::MouseLeave]);
        })
        .on_mouse_up(move |e: &MouseEvent| {
            if is_touch(e.pointer_type) {
                return;
            }
            let was_down = std::mem::replace(&mut i_up.borrow_mut().mouse_down, false);
            let pos = point(e.position);
            // A click without a move: the press the core needs first.
            let events: &[InputEvent] = if was_down {
                &[InputEvent::MouseUp { pos }]
            } else {
                &[InputEvent::MouseDown { pos }, InputEvent::MouseUp { pos }]
            };
            feed(&i_up, ctx, events);
        })
        .on_wheel(move |e: &WheelEvent| {
            let d = e.delta.points(px(16.0));
            let ctrl = e.modifiers.ctrl || e.modifiers.cmd;
            feed(
                &i_wheel,
                ctx,
                &[InputEvent::Wheel {
                    dx: d.x.0,
                    dy: d.y.0,
                    ctrl,
                    at: point(e.position),
                }],
            );
        })
        .on_pinch(move |e: &PinchEvent| {
            feed(
                &i_pinch,
                ctx,
                &[InputEvent::Pinch {
                    delta: e.delta.0,
                    at: point(e.position),
                }],
            );
        })
        .on_touch(move |e: &TouchEvent| {
            let events: Vec<InputEvent> = e
                .points
                .iter()
                .filter(|p| p.changed && is_touch(p.pointer_type))
                .map(|p| {
                    let (id, pos) = (u64::from(p.id), point(p.location));
                    match e.phase {
                        TouchPhase::Start => InputEvent::TouchStart { id, pos },
                        TouchPhase::Move => InputEvent::TouchMove { id, pos },
                        TouchPhase::End => InputEvent::TouchEnd { id, pos },
                        TouchPhase::Cancel => InputEvent::TouchCancel { id, pos },
                    }
                })
                .collect();
            if !events.is_empty() {
                feed(&i_touch, ctx, &events);
            }
        })
        // A horizontal drag is the chart's; a vertical one stays with the list around it, decided natively.
        .claim_touches(TouchClaim::on_pan(PanActivation::horizontal(
            px(8.0),
            px(10.0),
        )))
}

/// The bars of the rows: a `date` text column and number columns.
fn bars_of(rows: &Rows) -> Vec<Bar> {
    let column = |key: &str| rows.column(key).map(<[f64]>::to_vec).unwrap_or_default();
    let dates: Vec<String> = RowText::key("date")
        .texts_now(rows)
        .map(|texts| texts.iter().map(ToString::to_string).collect())
        .unwrap_or_default();
    bars_from_columns(
        &dates,
        &column("open"),
        &column("high"),
        &column("low"),
        &column("close"),
        &column("volume"),
    )
}

fn indicators_of(overlay: KLineOverlay, indicator: KLineIndicator, volume: bool) -> Vec<Indicator> {
    let mut all: Vec<Indicator> = match overlay {
        KLineOverlay::Ma => Indicator::default_ma().to_vec(),
        KLineOverlay::Ema => Indicator::default_ema().to_vec(),
        KLineOverlay::Boll => vec![Indicator::default_boll()],
        KLineOverlay::None => Vec::new(),
    };
    match indicator {
        KLineIndicator::Macd => all.push(Indicator::default_macd()),
        KLineIndicator::Rsi => all.extend(Indicator::default_rsi()),
        KLineIndicator::Kdj => all.push(Indicator::default_kdj()),
        KLineIndicator::None => {}
    }
    // The volume averages only with the volume pane: a VOL MA would turn the pane back on.
    if volume {
        all.extend(Indicator::default_vol_ma());
    }
    all
}

fn is_touch(pointer: PointerType) -> bool {
    matches!(pointer, PointerType::Touch | PointerType::Pen)
}

fn point(p: Point<Points>) -> CorePoint {
    CorePoint::new(p.x.0, p.y.0)
}

/// Runs events through the recognizer and applies what it decided, then waits for its next deadline.
fn feed(input: &Shared, ctx: Ctx, events: &[InputEvent]) {
    let actions = {
        let mut state = input.borrow_mut();
        if events.iter().any(|e| {
            matches!(
                e,
                InputEvent::TouchStart { .. } | InputEvent::MouseDown { .. }
            )
        }) {
            state.stop_fling();
        }
        let t = state.ms();
        let mut actions = Vec::new();
        for &event in events {
            actions.extend(state.recognizer.handle(t, event).actions);
        }
        actions
    };
    apply(input, ctx, &actions);
    schedule_deadline(input, ctx);
}

fn apply(input: &Shared, ctx: Ctx, actions: &[Action]) {
    let (width, n) = (ctx.plot_width.get_untracked(), ctx.len.get_untracked());
    for action in actions {
        match *action {
            Action::Pan(dx) => ctx.viewport.update(|v| {
                v.pan(dx);
                v.clamp(n, width);
            }),
            Action::Zoom { at, factor } => ctx.viewport.update(|v| {
                v.zoom_at(at.x, factor, width);
                v.clamp(n, width);
            }),
            Action::Fling(velocity) => start_fling(input, ctx, velocity),
            Action::Crosshair(at) => ctx.crosshair.set(at),
            Action::StepCrosshair(delta) => {
                let v = ctx.viewport.get_untracked();
                let from = ctx
                    .crosshair
                    .get_untracked()
                    .and_then(|p| v.bar_at(p.x, width, n));
                let to = match from {
                    Some(from) => (from as i64 + i64::from(delta)).clamp(0, n as i64 - 1) as usize,
                    None if delta < 0 => n.saturating_sub(1),
                    None => v.visible(width, n).start,
                };
                show_bar(ctx, to);
            }
            Action::JumpStart => show_bar(ctx, 0),
            Action::JumpEnd => show_bar(ctx, n.saturating_sub(1)),
            // A tap pins the crosshair where it landed; a second tap lets it go.
            Action::Tap(at) => ctx
                .pinned
                .update(|p| *p = if p.is_some() { None } else { Some(at) }),
        }
    }
}

/// Moves the crosshair to bar `index`, scrolling it into view.
fn show_bar(ctx: Ctx, index: usize) {
    let (width, n) = (ctx.plot_width.get_untracked(), ctx.len.get_untracked());
    if n == 0 {
        return;
    }
    ctx.viewport.update(|v| {
        let visible = v.visible(width, n);
        let bars = if index < visible.start {
            (visible.start - index) as f32
        } else if index >= visible.end {
            -((index + 1 - visible.end) as f32)
        } else {
            0.0
        };
        if bars != 0.0 {
            v.pan(bars * v.spacing);
            v.clamp(n, width);
        }
    });
    let x = ctx.viewport.get_untracked().index_to_x(index, width);
    let y = ctx.crosshair.get_untracked().map_or(0.0, |p| p.y);
    ctx.crosshair.set(Some(CorePoint::new(x, y)));
}

fn start_fling(input: &Shared, ctx: Ctx, velocity: f32) {
    if reduce_motion() {
        return;
    }
    let mut state = input.borrow_mut();
    state.stop_fling();
    state.fling = Some(Fling::new(velocity));
    let weak = Rc::downgrade(input);
    state.fling_task = Some(set_interval(FRAME, move || {
        let Some(input) = weak.upgrade() else { return };
        let mut state = input.borrow_mut();
        let Some(fling) = state.fling.as_mut() else {
            return;
        };
        let dx = fling.step(FRAME.as_secs_f32());
        let active = fling.is_active();
        let (width, n) = (ctx.plot_width.get_untracked(), ctx.len.get_untracked());
        ctx.viewport.update(|v| {
            v.pan(dx);
            v.clamp(n, width);
        });
        if !active {
            state.stop_fling();
        }
    }));
}

/// Wakes the recognizer at its next deadline (a long press), once.
fn schedule_deadline(input: &Shared, ctx: Ctx) {
    let mut state = input.borrow_mut();
    if let Some(task) = state.deadline_task.take() {
        task.cancel();
    }
    let Some(deadline) = state.recognizer.next_deadline_ms() else {
        return;
    };
    let wait = Duration::from_secs_f64(((deadline - state.ms()).max(0.0) + 1.0) / 1000.0);
    let weak = Rc::downgrade(input);
    state.deadline_task = Some(set_timeout(wait, move || {
        let Some(input) = weak.upgrade() else { return };
        let actions = {
            let mut state = input.borrow_mut();
            let t = state.ms();
            state.recognizer.tick(t).actions
        };
        apply(&input, ctx, &actions);
    }));
}

/// A canvas in a view with `class`, drawing `draw` of the frame.
fn layer<C>(
    class: C,
    frame: Memo<Frame>,
    draw: impl Fn(Painter, &Frame) -> Painter + 'static,
) -> impl IntoElement
where
    C: IntoReactive<Option<SharedString>> + 'static,
{
    view()
        .absolute()
        .inset_0()
        .pointer_events(PointerEvents::None)
        .app_class(class)
        .child(
            canvas(move || {
                let p = Painter::new()
                    .fill_style_from_view(SvgPaint::CurrentColor)
                    .stroke_style_from_view(SvgPaint::CurrentColor)
                    .line_width(px(1.0));
                frame.with(|f| draw(p, f))
            })
            .absolute()
            .inset_0(),
        )
}

fn paint_grid(p: Painter, f: &Frame) -> Painter {
    let right = f.size.width - f.right_axis_width;
    let panes = std::iter::once(&f.main)
        .chain(f.volume.as_ref().map(|v| &v.pane))
        .chain(f.indicator.as_ref().map(|i| &i.pane));
    panes.fold(p, |p, pane| {
        pane.ticks.iter().fold(p, |p, t| {
            let y = t.y.round() + 0.5;
            p.begin_path()
                .move_to(px(pane.rect.x), px(y))
                .line_to(px(right), px(y))
                .stroke()
        })
    })
}

/// Candles, volume bars and MACD bars of one direction; `None`: flat and close-only sessions.
fn paint_direction(p: Painter, f: &Frame, which: Option<Direction>) -> Painter {
    let mine = |d: Option<Direction>| d.filter(|d| *d != Direction::Flat) == which;
    let p = f
        .candles
        .iter()
        .filter(|c| mine(c.direction))
        .fold(p, paint_candle);
    let p =
        match &f.volume {
            Some(volume) => volume.bars.iter().filter(|b| mine(b.direction)).fold(
                p.global_alpha(0.5),
                |p, b| {
                    p.fill_rect(
                        px(b.x - b.width / 2.0),
                        px(b.top),
                        px(b.width),
                        px((b.bottom - b.top).max(1.0)),
                    )
                },
            ),
            None => p,
        };
    let sign = match which {
        Some(Direction::Up) => Some(Sign::Positive),
        Some(Direction::Down) => Some(Sign::Negative),
        _ => None,
    };
    match (&f.indicator, sign) {
        (Some(pane), Some(sign)) => {
            pane.histogram
                .iter()
                .filter(|b| b.sign == sign)
                .fold(p.global_alpha(0.8), |p, b| {
                    let (top, bottom) = (b.top.min(b.bottom), b.top.max(b.bottom));
                    p.fill_rect(
                        px(b.x - b.width / 2.0),
                        px(top),
                        px(b.width),
                        px((bottom - top).max(1.0)),
                    )
                })
        }
        _ => p,
    }
}

fn paint_candle(p: Painter, c: &Candle) -> Painter {
    let p = match c.wick {
        Some((top, bottom)) => p
            .begin_path()
            .move_to(px(c.x), px(top))
            .line_to(px(c.x), px(bottom))
            .stroke(),
        None => p,
    };
    // A flat body or a close tick is 1 pt tall, centred on its value.
    let height = c.body.1 - c.body.0;
    let (top, height) = if height < 1.0 {
        (c.body.0 - 0.5, 1.0)
    } else {
        (c.body.0, height)
    };
    p.fill_rect(px(c.x - c.width / 2.0), px(top), px(c.width), px(height))
}

/// The lines of slot `i`: the overlay's line `i`, the indicator pane's line `i` and the volume's average `i`. The
/// close line, when shown, is slot 0's.
fn paint_series(p: Painter, f: &Frame, i: usize) -> Painter {
    let lines = f
        .overlays
        .get(i)
        .into_iter()
        .chain(f.indicator.iter().filter_map(move |pane| pane.lines.get(i)))
        .chain(f.volume.iter().filter_map(move |v| v.overlays.get(i)));
    let p = lines.fold(p.line_width(px(1.25)), |p, line| {
        stroke_segments(p, line.segments.iter().map(Vec::as_slice))
    });
    match (&f.close_line, i) {
        (Some(points), 0) => stroke_segments(p, std::iter::once(points.as_slice())),
        _ => p,
    }
}

fn stroke_segments<'a>(p: Painter, segments: impl Iterator<Item = &'a [CorePoint]>) -> Painter {
    segments.fold(p, |p, points| {
        let Some((first, rest)) = points.split_first() else {
            return p;
        };
        rest.iter()
            .fold(p.begin_path().move_to(px(first.x), px(first.y)), |p, q| {
                p.line_to(px(q.x), px(q.y))
            })
            .stroke()
    })
}

fn crosshair_layer(
    class: Prop<Option<SharedString>>,
    frame: Memo<Frame>,
    ctx: Ctx,
    hovered: Memo<Option<usize>>,
) -> impl IntoElement {
    view()
        .absolute()
        .inset_0()
        .pointer_events(PointerEvents::None)
        .app_class(class)
        .child(
            canvas(move || {
                let p = Painter::new()
                    .stroke_style_from_view(SvgPaint::CurrentColor)
                    .line_width(px(1.0))
                    .line_dash(&[px(4.0), px(3.0)]);
                let (Some(at), Some(index)) = (ctx.at(), hovered.get()) else {
                    return p;
                };
                let x = ctx
                    .viewport
                    .get()
                    .index_to_x(index, ctx.plot_width.get())
                    .round()
                    + 0.5;
                frame.with(|f| {
                    let bottom = f.date_axis_rect.y;
                    let right = f.size.width - f.right_axis_width;
                    let y = at.y.clamp(0.0, bottom).round() + 0.5;
                    p.begin_path()
                        .move_to(px(x), px(0.0))
                        .line_to(px(x), px(bottom))
                        .stroke()
                        .begin_path()
                        .move_to(px(0.0), px(y))
                        .line_to(px(right), px(y))
                        .stroke()
                })
            })
            .absolute()
            .inset_0(),
        )
}

/// One text label placed at `x`, `y` in points.
#[derive(Clone, PartialEq)]
struct Label {
    x: f32,
    y: f32,
    text: SharedString,
}

impl Label {
    /// The box the label's text takes, grown by `pad` on each side (a tag's padding).
    fn boxed(&self, pad: f32) -> Rect {
        Rect {
            x: self.x,
            y: self.y,
            width: text_width(&self.text) + pad * 2.0,
            height: LEGEND_LINE + 2.0,
        }
    }
}

fn overlaps(a: &Rect, b: &Rect) -> bool {
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

fn text_width(text: &str) -> f32 {
    measure_text(LABEL_FONT, text).0
}

/// The value labels at the right of each pane, the dates under the panes, and the last price.
fn labels(
    frame: Memo<Frame>,
    tags: Memo<Vec<Label>>,
    class: Prop<Option<SharedString>>,
) -> impl IntoElement {
    let placed = computed(move || {
        let mut out = frame.with(|f| {
            let x = f.size.width - f.right_axis_width + 4.0;
            let panes = std::iter::once(&f.main)
                .chain(f.volume.as_ref().map(|v| &v.pane))
                .chain(f.indicator.as_ref().map(|i| &i.pane));
            // A label that would cross its pane's edge would run into the next pane's labels.
            let inside = |rect: &Rect, y: f32| y - 7.0 >= rect.y && y + 7.0 <= rect.y + rect.height;
            // The last price is labelled only while it lies within the price pane's range.
            let last = f.last_price.as_ref().filter(|l| inside(&f.main.rect, l.y));
            let mut out: Vec<Label> = panes
                .flat_map(|pane| {
                    let rect = pane.rect;
                    let is_main = std::ptr::eq(pane, &f.main);
                    // A price label that the last price's label would cover gives way to it.
                    let covered =
                        move |y: f32| is_main && last.is_some_and(|l| (y - l.y).abs() < 14.0);
                    // A label too close to the one kept before it in a short pane gives way.
                    let mut kept: Option<f32> = None;
                    pane.ticks
                        .iter()
                        .filter(move |t| inside(&rect, t.y) && !covered(t.y))
                        .filter(move |t| {
                            let clear = kept.is_none_or(|y| (t.y - y).abs() >= 14.0);
                            if clear {
                                kept = Some(t.y);
                            }
                            clear
                        })
                        .map(move |t| Label {
                            x,
                            y: t.y - 7.0,
                            text: t.label.clone().into(),
                        })
                })
                .collect();
            if let Some(last) = last {
                out.push(Label {
                    x,
                    y: last.y - 7.0,
                    text: number(last.value).into(),
                });
            }
            let y = f.date_axis_rect.y + 3.0;
            out.extend(f.date_ticks.iter().map(|t| {
                let date = f.date(t.index).unwrap_or("");
                Label {
                    x: t.x + 3.0,
                    y,
                    text: date_label(date, t.kind).into(),
                }
            }));
            out
        });
        // A label under a crosshair tag gives way, so none of it shows around the tag's edges.
        tags.with(|tags| {
            out.retain(|l| {
                !tags
                    .iter()
                    .any(|t| overlaps(&l.boxed(0.0), &t.boxed(TAG_PAD)))
            })
        });
        out
    });
    view()
        .absolute()
        .inset_0()
        .pointer_events(PointerEvents::None)
        .child(dynamic(move || {
            placed.with(|labels| {
                labels
                    .iter()
                    .map(|l| {
                        text(l.text.clone())
                            .absolute()
                            .left(px(l.x))
                            .top(px(l.y))
                            .text_xs()
                            .tabular_nums()
                            .whitespace_nowrap()
                            .app_class(class)
                    })
                    .collect::<Vec<_>>()
            })
        }))
}

fn date_label(date: &str, kind: DateTickKind) -> String {
    let (year, rest) = date.split_once('-').unwrap_or((date, ""));
    match kind {
        DateTickKind::Year => year.to_owned(),
        DateTickKind::Month => format!("{year}-{}", rest.split('-').next().unwrap_or("")),
        DateTickKind::Day => rest.to_owned(),
    }
}

/// The legends, one at the top of each pane, in the space the layout keeps clear for them: the session and the
/// overlay's values on the price pane, the volume and its averages on the volume pane, the indicator's values on its
/// pane. They read the session under the crosshair, else the last one, so their size never changes on hover. Each line
/// stays on one line; what does not fit is clipped.
fn legend(
    frame: Memo<Frame>,
    row: Memo<Option<Readout>>,
    class: Prop<Option<SharedString>>,
) -> impl IntoElement {
    let line = move |x: f32, y: f32, width: f32, items: Vec<String>| {
        view()
            .absolute()
            .left(px(x))
            .top(px(y))
            .w(px(width.max(0.0)))
            .h(px(LEGEND_LINE))
            .overflow_hidden()
            .flex_row()
            .gap_x(px(8.0))
            .children(
                items
                    .into_iter()
                    .map(|s| {
                        text(s)
                            .text_xs()
                            .tabular_nums()
                            .whitespace_nowrap()
                            .flex_shrink_0()
                            .app_class(class)
                    })
                    .collect::<Vec<_>>(),
            )
    };
    view()
        .absolute()
        .inset_0()
        .pointer_events(PointerEvents::None)
        .child(dynamic(move || {
            frame.with(|f| {
                row.with(|r| {
                    let Some(r) = r else {
                        return Vec::new();
                    };
                    let x = f.main.rect.x + 6.0;
                    let width = f.main.rect.width - 12.0;
                    let values = |pane: PaneOf| {
                        r.indicators
                            .iter()
                            .filter(|v| pane_of(v.kind) == pane)
                            .filter_map(|v| {
                                let value = v.value?;
                                // Volume averages read like the volume axis (9.46M), prices like prices.
                                let text = match pane {
                                    PaneOf::Volume => volume(value),
                                    _ => number(value),
                                };
                                Some(format!("{} {text}", series_name(v.kind)))
                            })
                            .collect::<Vec<_>>()
                    };
                    let top = f.main.rect.y + 2.0;
                    let mut lines = vec![
                        line(x, top, width, session(r)),
                        line(x, top + LEGEND_LINE, width, values(PaneOf::Main)),
                    ];
                    if let Some(v) = &f.volume {
                        let mut items = r
                            .volume
                            .map(|v| vec![format!("VOL {}", volume(v))])
                            .unwrap_or_default();
                        items.extend(values(PaneOf::Volume));
                        lines.push(line(x, v.pane.rect.y + 1.0, width, items));
                    }
                    if let Some(i) = &f.indicator {
                        lines.push(line(
                            x,
                            i.pane.rect.y + 1.0,
                            width,
                            values(PaneOf::Indicator),
                        ));
                    }
                    lines
                })
            })
        }))
}

/// Which pane's legend a line's value belongs to.
#[derive(Clone, Copy, PartialEq, Eq)]
enum PaneOf {
    Main,
    Volume,
    Indicator,
}

fn pane_of(kind: core::SeriesKind) -> PaneOf {
    use core::SeriesKind as K;
    match kind {
        K::Ma(_) | K::Ema(_) | K::BollUpper | K::BollMid | K::BollLower => PaneOf::Main,
        K::VolMa(_) => PaneOf::Volume,
        _ => PaneOf::Indicator,
    }
}

/// A session's date and prices, for the price pane's legend (its volume is on the volume pane's).
fn session(r: &Readout) -> Vec<String> {
    // The close and its change first: on a narrow chart the line is clipped from the right.
    let change = r
        .change_pct
        .map(|c| format!(" {c:+.2}%"))
        .unwrap_or_default();
    let mut items = vec![r.date.clone(), format!("C {}{change}", number(r.close))];
    if let (Some(o), Some(h), Some(l)) = (r.open, r.high, r.low) {
        items.extend([
            format!("O {}", number(o)),
            format!("H {}", number(h)),
            format!("L {}", number(l)),
        ]);
    }
    items
}

fn series_name(kind: core::SeriesKind) -> String {
    use core::SeriesKind as K;
    match kind {
        K::Ma(n) => format!("MA{n}"),
        K::Ema(n) => format!("EMA{n}"),
        K::BollUpper => "UP".into(),
        K::BollMid => "MID".into(),
        K::BollLower => "DN".into(),
        K::VolMa(n) => format!("VOL MA{n}"),
        K::MacdDif => "DIF".into(),
        K::MacdDea => "DEA".into(),
        K::MacdHistogram => "MACD".into(),
        K::Rsi(n) => format!("RSI{n}"),
        K::KdjK => "K".into(),
        K::KdjD => "D".into(),
        K::KdjJ => "J".into(),
    }
}

fn number(v: f64) -> String {
    let digits = if v.abs() >= 1000.0 {
        0
    } else if v.abs() >= 1.0 {
        2
    } else {
        4
    };
    format!("{v:.digits$}")
}

/// The crosshair's tags: its value on the right axis and its date under the panes.
/// The crosshair's tags: its value on the right axis of the pane under it, and its session's date under the panes,
/// centred on the session and kept inside the plot.
fn tag_spots(frame: Memo<Frame>, ctx: Ctx, hovered: Memo<Option<usize>>) -> Memo<Vec<Label>> {
    computed(move || {
        let (Some(at), Some(index)) = (ctx.at(), hovered.get()) else {
            return Vec::new();
        };
        let plot = ctx.plot_width.get();
        let x = ctx.viewport.get().index_to_x(index, plot);
        frame.with(|f| {
            let panes = std::iter::once(&f.main)
                .chain(f.volume.as_ref().map(|v| &v.pane))
                .chain(f.indicator.as_ref().map(|i| &i.pane));
            let mut out = Vec::new();
            if let Some(pane) = panes
                .into_iter()
                .find(|p| at.y >= p.rect.y && at.y <= p.rect.bottom())
            {
                let value = pane.scale.y_to_value(at.y);
                out.push(Label {
                    x: f.size.width - f.right_axis_width + 1.0,
                    y: at.y - 9.0,
                    text: number(value).into(),
                });
            }
            if let Some(date) = f.date(index) {
                let width = text_width(date) + TAG_PAD * 2.0;
                out.push(Label {
                    x: (x - width / 2.0).clamp(0.0, (plot - width).max(0.0)),
                    y: f.date_axis_rect.y + 1.0,
                    text: SharedString::from(date.to_owned()),
                });
            }
            out
        })
    })
}

fn tags(
    placed: Memo<Vec<Label>>,
    class: Prop<Option<SharedString>>,
    label: Prop<Option<SharedString>>,
) -> impl IntoElement {
    view()
        .absolute()
        .inset_0()
        .pointer_events(PointerEvents::None)
        .child(dynamic(move || {
            placed.with(|tags| {
                tags.iter()
                    .map(|t| {
                        view()
                            .absolute()
                            .left(px(t.x))
                            .top(px(t.y))
                            .app_class(class)
                            .child(
                                text(t.text.clone())
                                    .text_xs()
                                    .tabular_nums()
                                    .whitespace_nowrap()
                                    .app_class(label),
                            )
                    })
                    .collect::<Vec<_>>()
            })
        }))
}

fn volume(v: f64) -> String {
    match v.abs() {
        a if a >= 1e9 => format!("{:.2}B", v / 1e9),
        a if a >= 1e6 => format!("{:.2}M", v / 1e6),
        a if a >= 1e3 => format!("{:.2}K", v / 1e3),
        _ => format!("{v:.0}"),
    }
}

/// What screen readers hear as the chart's value: the session under the crosshair.
fn describe(r: &Readout) -> std::sync::Arc<str> {
    let mut s = format!("{}, close {}", r.date, number(r.close));
    if let (Some(o), Some(h), Some(l)) = (r.open, r.high, r.low) {
        s.push_str(&format!(
            ", open {}, high {}, low {}",
            number(o),
            number(h),
            number(l)
        ));
    }
    if let Some(c) = r.change_pct {
        s.push_str(&format!(", {c:+.2}%"));
    }
    if let Some(v) = r.volume {
        s.push_str(&format!(", volume {}", volume(v)));
    }
    s.into()
}
