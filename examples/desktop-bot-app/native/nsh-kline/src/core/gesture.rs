//! Platform-neutral desktop and mobile gesture recognizer with injected millisecond timestamps.
//!
//! No clocks or threads are used: callers supply `now_ms` on every [`GestureRecognizer::handle`] and
//! [`GestureRecognizer::tick`] call, and may query [`GestureRecognizer::next_deadline_ms`] to schedule a one-shot
//! timer for touch long-press recognition.

use std::collections::VecDeque;

pub use super::Point;

/// Minimum single-finger touch travel (in points) before deciding between horizontal chart pan and vertical list scroll.
pub const HORIZONTAL_CLAIM_THRESHOLD: f32 = 8.0;

/// Hold duration (in milliseconds) required to enter touch long-press crosshair mode.
pub const LONG_PRESS_DURATION_MS: f64 = 450.0;

/// Maximum touch movement from the start point (in points) allowed while waiting for long-press activation.
pub const LONG_PRESS_MAX_TRAVEL: f32 = 10.0;

/// Maximum mouse click movement (in points) still treated as a tap rather than a drag.
pub const MOUSE_TAP_SLOP: f32 = 4.0;

/// Minimum release speed (in points per second) required to emit a horizontal [`Action::Fling`].
pub const FLING_MIN_VELOCITY: f32 = 120.0;

/// Time window (in milliseconds) over which pan velocity samples are averaged before touch release.
pub const FLING_VELOCITY_WINDOW_MS: f64 = 100.0;

/// Pause duration (in milliseconds) after the last touch movement beyond which release produces no fling.
pub const FLING_PAUSE_MS: f64 = 80.0;

/// Minimum distance between two touch fingers (in points) before computing a pinch scale ratio.
pub const MIN_PINCH_DISTANCE: f32 = 4.0;

/// Exponential wheel zoom sensitivity (inverse points): `factor = exp(-dy * WHEEL_ZOOM_SENSITIVITY)`.
pub const WHEEL_ZOOM_SENSITIVITY: f32 = 0.002;

/// Multiplicative zoom factor emitted for [`Key::ZoomIn`] (and its reciprocal for [`Key::ZoomOut`]).
pub const KEY_ZOOM_FACTOR: f32 = 1.25;

const MAX_VELOCITY_SAMPLES: usize = 16;

/// Platform-neutral keyboard navigation keys handled by the chart.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Key {
    /// Step crosshair one bar earlier.
    Left,
    /// Step crosshair one bar later.
    Right,
    /// Jump to the oldest bar.
    Home,
    /// Jump to the newest bar.
    End,
    /// Zoom in around the current pointer or default anchor.
    ZoomIn,
    /// Zoom out around the current pointer or default anchor.
    ZoomOut,
    /// Dismiss the crosshair.
    Escape,
}

/// Platform-neutral pointer, touch, and keyboard input event in chart-local points.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum InputEvent {
    /// Primary mouse button pressed at `pos` (points).
    MouseDown {
        /// Press position in points.
        pos: Point,
    },
    /// Mouse pointer moved to `pos` (points).
    MouseMove {
        /// Pointer position in points.
        pos: Point,
    },
    /// Primary mouse button released at `pos` (points).
    MouseUp {
        /// Release position in points.
        pos: Point,
    },
    /// Mouse pointer exited the chart bounds.
    MouseLeave,
    /// Mouse wheel or trackpad scroll delta (points) at `at` (points).
    ///
    /// Sign conventions: positive `dx` pans content right (toward earlier bars); negative `dy` (scroll up) zooms in
    /// (`factor > 1.0`), positive `dy` (scroll down) zooms out (`factor < 1.0`).
    Wheel {
        /// Horizontal scroll delta in points.
        dx: f32,
        /// Vertical scroll delta in points.
        dy: f32,
        /// Whether the Control/pinch modifier is held (forces zoom even if `|dx| > |dy|`).
        ctrl: bool,
        /// Pointer position in chart-local points.
        at: Point,
    },
    /// Trackpad magnification pinch at `at` (points).
    ///
    /// `delta` is the fractional scale change since the previous event (`+0.1` zooms in ~10%, `-0.1` zooms out ~10%).
    Pinch {
        /// Fractional magnification delta.
        delta: f32,
        /// Focal point in chart-local points.
        at: Point,
    },
    /// A touch finger made contact at `pos` (points).
    TouchStart {
        /// Stable platform touch contact identifier.
        id: u64,
        /// Contact position in points.
        pos: Point,
    },
    /// An active touch finger moved to `pos` (points).
    TouchMove {
        /// Stable platform touch contact identifier.
        id: u64,
        /// Updated contact position in points.
        pos: Point,
    },
    /// An active touch finger lifted at `pos` (points).
    TouchEnd {
        /// Stable platform touch contact identifier.
        id: u64,
        /// Lift position in points.
        pos: Point,
    },
    /// An active touch finger was cancelled by the system at `pos` (points).
    TouchCancel {
        /// Stable platform touch contact identifier.
        id: u64,
        /// Last reported position in points.
        pos: Point,
    },
    /// A keyboard navigation key was pressed.
    KeyDown(Key),
}

/// Ownership decision for an active touch sequence so an enclosing vertical list can scroll smoothly.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Claim {
    /// Touch direction has not been determined yet (below the 8 pt threshold).
    Undecided,
    /// Chart owns the active gesture (horizontal pan, pinch-zoom, or long-press crosshair).
    Horizontal,
    /// Single-finger drag moved predominantly vertically; released to the enclosing vertical scroller.
    Released,
}

/// High-level chart action emitted by [`GestureRecognizer`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Action {
    /// Pan the viewport horizontally by `dx` points (positive shifts content right / earlier bars).
    Pan(f32),
    /// Zoom the viewport by multiplicative `factor` (`> 1.0` widens bars) anchored at `at` (points).
    Zoom {
        /// Focal point in chart-local points.
        at: Point,
        /// Multiplicative zoom factor (`> 0.0`).
        factor: f32,
    },
    /// Start inertial pan with initial horizontal velocity in points per second.
    Fling(f32),
    /// Show the crosshair at `Some(pos)` (points), or hide it (`None`).
    Crosshair(Option<Point>),
    /// Step the crosshair horizontally by `delta` bars (`-1` left, `+1` right).
    StepCrosshair(i32),
    /// Jump to the first (oldest) bar (`Home`).
    JumpStart,
    /// Jump to the last (newest) bar (`End`).
    JumpEnd,
    /// A short tap/click at `pos` (points), e.g. to toggle the tooltip.
    Tap(Point),
}

/// Result returned by [`GestureRecognizer::handle`] and [`GestureRecognizer::tick`].
#[derive(Debug, Clone, PartialEq)]
pub struct GestureOutput {
    /// Zero or more ordered actions to apply to the viewport and crosshair state.
    pub actions: Vec<Action>,
    /// Current touch ownership claim after processing the event or tick.
    pub claim: Claim,
}

#[derive(Debug, Clone, Copy)]
struct MouseDrag {
    start_pos: Point,
    last_pos: Point,
    start_ms: f64,
    dragged: bool,
}

#[derive(Debug, Clone)]
enum TouchState {
    Idle,
    Pending {
        id: u64,
        start_pos: Point,
        last_pos: Point,
        start_ms: f64,
        last_ms: f64,
        max_travel: f32,
    },
    Panning {
        id: u64,
        last_pos: Point,
        samples: VecDeque<(f64, f32)>,
    },
    LongPress {
        id: u64,
        pos: Point,
    },
    Pinch {
        f1: (u64, Point),
        f2: (u64, Point),
    },
    Released {
        ids: Vec<u64>,
    },
}

/// Stateful, platform-neutral gesture recognizer for desktop pointer/keyboard and mobile touch input.
#[derive(Debug, Clone)]
pub struct GestureRecognizer {
    mouse: Option<MouseDrag>,
    last_pointer: Option<Point>,
    default_anchor: Point,
    crosshair_visible: bool,
    touch: TouchState,
    claim: Claim,
}

impl Default for GestureRecognizer {
    fn default() -> Self {
        Self::new()
    }
}

impl GestureRecognizer {
    /// Creates a fresh idle gesture recognizer.
    pub fn new() -> Self {
        Self {
            mouse: None,
            last_pointer: None,
            default_anchor: Point::ZERO,
            crosshair_visible: false,
            touch: TouchState::Idle,
            claim: Claim::Undecided,
        }
    }

    /// Sets the fallback focal point (in points) used for keyboard zoom when no pointer position is active.
    pub fn set_default_anchor(&mut self, anchor: Point) {
        self.default_anchor = anchor;
    }

    /// Returns the current touch ownership claim.
    pub fn claim(&self) -> Claim {
        self.claim
    }

    /// Returns the millisecond timestamp of the next pending time-based transition (touch long press), if any.
    pub fn next_deadline_ms(&self) -> Option<f64> {
        match self.touch {
            TouchState::Pending {
                start_ms,
                max_travel,
                ..
            } if max_travel < LONG_PRESS_MAX_TRAVEL => Some(start_ms + LONG_PRESS_DURATION_MS),
            _ => None,
        }
    }

    /// Advances time-based transitions (such as the 450 ms touch long press) to `now_ms` milliseconds.
    pub fn tick(&mut self, now_ms: f64) -> GestureOutput {
        let mut actions = Vec::new();
        self.check_long_press(now_ms, &mut actions);
        GestureOutput {
            actions,
            claim: self.claim,
        }
    }

    /// Feeds one timestamped (`now_ms` milliseconds) [`InputEvent`] and returns resulting actions and claim state.
    pub fn handle(&mut self, now_ms: f64, event: InputEvent) -> GestureOutput {
        let mut actions = Vec::new();
        match event {
            InputEvent::MouseDown { pos } => self.on_mouse_down(now_ms, pos),
            InputEvent::MouseMove { pos } => self.on_mouse_move(pos, &mut actions),
            InputEvent::MouseUp { pos } => self.on_mouse_up(now_ms, pos, &mut actions),
            InputEvent::MouseLeave => self.on_mouse_leave(&mut actions),
            InputEvent::Wheel { dx, dy, ctrl, at } => self.on_wheel(dx, dy, ctrl, at, &mut actions),
            InputEvent::Pinch { delta, at } => self.on_pinch(delta, at, &mut actions),
            InputEvent::TouchStart { id, pos } => self.on_touch_start(now_ms, id, pos),
            InputEvent::TouchMove { id, pos } => self.on_touch_move(now_ms, id, pos, &mut actions),
            InputEvent::TouchEnd { id, pos } => self.on_touch_end(now_ms, id, pos, &mut actions),
            InputEvent::TouchCancel { id, pos: _ } => self.on_touch_cancel(id, &mut actions),
            InputEvent::KeyDown(key) => self.on_key_down(key, &mut actions),
        }
        GestureOutput {
            actions,
            claim: self.claim,
        }
    }

    fn on_mouse_down(&mut self, now_ms: f64, pos: Point) {
        self.last_pointer = Some(pos);
        self.mouse = Some(MouseDrag {
            start_pos: pos,
            last_pos: pos,
            start_ms: now_ms,
            dragged: false,
        });
    }

    fn on_mouse_move(&mut self, pos: Point, actions: &mut Vec<Action>) {
        self.last_pointer = Some(pos);
        if let Some(drag) = self.mouse.as_mut() {
            let dx = pos.x - drag.last_pos.x;
            let total = distance(pos, drag.start_pos);
            if !drag.dragged && (total >= MOUSE_TAP_SLOP || dx.abs() > 0.0) {
                drag.dragged = true;
                if self.crosshair_visible {
                    self.crosshair_visible = false;
                    actions.push(Action::Crosshair(None));
                }
            }
            drag.last_pos = pos;
            if drag.dragged && dx != 0.0 {
                actions.push(Action::Pan(dx));
            }
        } else {
            self.crosshair_visible = true;
            actions.push(Action::Crosshair(Some(pos)));
        }
    }

    fn on_mouse_up(&mut self, now_ms: f64, pos: Point, actions: &mut Vec<Action>) {
        self.last_pointer = Some(pos);
        if let Some(drag) = self.mouse.take() {
            let total = distance(pos, drag.start_pos);
            if !drag.dragged
                && total < MOUSE_TAP_SLOP
                && now_ms - drag.start_ms < LONG_PRESS_DURATION_MS
            {
                actions.push(Action::Tap(pos));
            }
        }
    }

    fn on_mouse_leave(&mut self, actions: &mut Vec<Action>) {
        self.mouse = None;
        self.last_pointer = None;
        self.crosshair_visible = false;
        actions.push(Action::Crosshair(None));
    }

    fn on_wheel(&mut self, dx: f32, dy: f32, ctrl: bool, at: Point, actions: &mut Vec<Action>) {
        if !dx.is_finite() || !dy.is_finite() {
            return;
        }
        self.last_pointer = Some(at);
        if ctrl {
            if dy != 0.0 {
                let factor = (-dy * WHEEL_ZOOM_SENSITIVITY).exp().clamp(0.5, 2.0);
                actions.push(Action::Zoom { at, factor });
            }
            return;
        }
        if dy.abs() >= dx.abs() {
            if dy != 0.0 {
                let factor = (-dy * WHEEL_ZOOM_SENSITIVITY).exp().clamp(0.5, 2.0);
                actions.push(Action::Zoom { at, factor });
            }
        } else if dx != 0.0 {
            actions.push(Action::Pan(dx));
        }
    }

    fn on_pinch(&mut self, delta: f32, at: Point, actions: &mut Vec<Action>) {
        if !delta.is_finite() || delta == 0.0 {
            return;
        }
        self.last_pointer = Some(at);
        let factor = delta.exp().clamp(0.25, 4.0);
        actions.push(Action::Zoom { at, factor });
    }

    fn on_key_down(&mut self, key: Key, actions: &mut Vec<Action>) {
        let anchor = self.last_pointer.unwrap_or(self.default_anchor);
        match key {
            Key::Left => actions.push(Action::StepCrosshair(-1)),
            Key::Right => actions.push(Action::StepCrosshair(1)),
            Key::Home => actions.push(Action::JumpStart),
            Key::End => actions.push(Action::JumpEnd),
            Key::ZoomIn => actions.push(Action::Zoom {
                at: anchor,
                factor: KEY_ZOOM_FACTOR,
            }),
            Key::ZoomOut => actions.push(Action::Zoom {
                at: anchor,
                factor: 1.0 / KEY_ZOOM_FACTOR,
            }),
            Key::Escape => {
                self.crosshair_visible = false;
                actions.push(Action::Crosshair(None));
            }
        }
    }

    fn check_long_press(&mut self, now_ms: f64, actions: &mut Vec<Action>) -> bool {
        if let TouchState::Pending {
            id,
            last_pos,
            start_ms,
            max_travel,
            ..
        } = self.touch
            && now_ms - start_ms >= LONG_PRESS_DURATION_MS
            && max_travel < LONG_PRESS_MAX_TRAVEL
        {
            self.touch = TouchState::LongPress { id, pos: last_pos };
            self.claim = Claim::Horizontal;
            self.crosshair_visible = true;
            actions.push(Action::Crosshair(Some(last_pos)));
            return true;
        }
        false
    }

    fn on_touch_start(&mut self, now_ms: f64, id: u64, pos: Point) {
        match &mut self.touch {
            TouchState::Idle => {
                self.touch = TouchState::Pending {
                    id,
                    start_pos: pos,
                    last_pos: pos,
                    start_ms: now_ms,
                    last_ms: now_ms,
                    max_travel: 0.0,
                };
                self.claim = Claim::Undecided;
            }
            TouchState::Pending {
                id: id1,
                last_pos: p1,
                ..
            } => {
                if *id1 != id {
                    let f1 = (*id1, *p1);
                    self.touch = TouchState::Pinch { f1, f2: (id, pos) };
                    self.claim = Claim::Horizontal;
                }
            }
            TouchState::Panning {
                id: id1,
                last_pos: p1,
                ..
            } => {
                if *id1 != id {
                    let f1 = (*id1, *p1);
                    self.touch = TouchState::Pinch { f1, f2: (id, pos) };
                    self.claim = Claim::Horizontal;
                }
            }
            TouchState::Released { ids } => {
                if !ids.contains(&id) {
                    ids.push(id);
                }
            }
            TouchState::LongPress { .. } | TouchState::Pinch { .. } => {
                // Ignore additional contacts while long-pressing or already tracking a two-finger pinch.
            }
        }
    }

    fn on_touch_move(&mut self, now_ms: f64, id: u64, pos: Point, actions: &mut Vec<Action>) {
        // Check if a pending touch crossed the 450 ms long-press deadline before moving beyond slop.
        if let TouchState::Pending {
            id: pending_id,
            start_pos,
            start_ms,
            max_travel,
            ..
        } = self.touch
            && pending_id == id
            && now_ms - start_ms >= LONG_PRESS_DURATION_MS
            && max_travel.max(distance(pos, start_pos)) < LONG_PRESS_MAX_TRAVEL
        {
            self.touch = TouchState::LongPress { id, pos };
            self.claim = Claim::Horizontal;
            self.crosshair_visible = true;
            actions.push(Action::Crosshair(Some(pos)));
            return;
        }

        match &mut self.touch {
            TouchState::Idle | TouchState::Released { .. } => {}
            TouchState::Pending {
                id: pending_id,
                start_pos,
                last_pos,
                start_ms: _,
                last_ms,
                max_travel,
            } => {
                if *pending_id != id {
                    return;
                }
                let start = *start_pos;
                let prev_x = last_pos.x;
                let prev_ms = *last_ms;
                let dx_total = pos.x - start.x;
                let dy_total = pos.y - start.y;
                let travel = dx_total.hypot(dy_total);
                *max_travel = max_travel.max(travel);
                *last_pos = pos;
                *last_ms = now_ms;

                if travel >= HORIZONTAL_CLAIM_THRESHOLD {
                    if dx_total.abs() > dy_total.abs() {
                        let mut samples = VecDeque::with_capacity(MAX_VELOCITY_SAMPLES);
                        samples.push_back((prev_ms, prev_x));
                        samples.push_back((now_ms, pos.x));
                        self.touch = TouchState::Panning {
                            id,
                            last_pos: pos,
                            samples,
                        };
                        self.claim = Claim::Horizontal;
                        if dx_total != 0.0 {
                            actions.push(Action::Pan(dx_total));
                        }
                    } else {
                        self.touch = TouchState::Released { ids: vec![id] };
                        self.claim = Claim::Released;
                    }
                }
            }
            TouchState::Panning {
                id: pan_id,
                last_pos,
                samples,
            } => {
                if *pan_id != id {
                    return;
                }
                let dx = pos.x - last_pos.x;
                *last_pos = pos;
                push_sample(samples, now_ms, pos.x);
                if dx != 0.0 {
                    actions.push(Action::Pan(dx));
                }
            }
            TouchState::LongPress {
                id: lp_id,
                pos: lp_pos,
            } => {
                if *lp_id != id {
                    return;
                }
                *lp_pos = pos;
                actions.push(Action::Crosshair(Some(pos)));
            }
            TouchState::Pinch { f1, f2 } => {
                let old_mid = midpoint(f1.1, f2.1);
                let old_dist = distance(f1.1, f2.1);
                if f1.0 == id {
                    f1.1 = pos;
                } else if f2.0 == id {
                    f2.1 = pos;
                } else {
                    return;
                }
                let new_mid = midpoint(f1.1, f2.1);
                let new_dist = distance(f1.1, f2.1);

                // Pan with midpoint first so the point under `old_mid` moves to `new_mid` before zooming at `new_mid`.
                let dx = new_mid.x - old_mid.x;
                if dx.abs() > 1e-4 {
                    actions.push(Action::Pan(dx));
                }
                if old_dist >= MIN_PINCH_DISTANCE && new_dist >= MIN_PINCH_DISTANCE {
                    let factor = new_dist / old_dist;
                    if factor.is_finite() && (factor - 1.0).abs() > 1e-4 {
                        actions.push(Action::Zoom {
                            at: new_mid,
                            factor,
                        });
                    }
                }
            }
        }
    }

    fn on_touch_end(&mut self, now_ms: f64, id: u64, pos: Point, actions: &mut Vec<Action>) {
        match &mut self.touch {
            TouchState::Idle => {}
            TouchState::Pending {
                id: pending_id,
                start_pos,
                start_ms,
                max_travel,
                ..
            } => {
                if *pending_id != id {
                    return;
                }
                let travel = max_travel.max(distance(pos, *start_pos));
                let elapsed = now_ms - *start_ms;
                if elapsed < LONG_PRESS_DURATION_MS && travel < HORIZONTAL_CLAIM_THRESHOLD {
                    actions.push(Action::Tap(pos));
                }
                self.touch = TouchState::Idle;
                self.claim = Claim::Undecided;
            }
            TouchState::Panning {
                id: pan_id,
                last_pos,
                samples,
            } => {
                if *pan_id != id {
                    return;
                }
                let dx = pos.x - last_pos.x;
                if dx != 0.0 {
                    actions.push(Action::Pan(dx));
                    push_sample(samples, now_ms, pos.x);
                }
                if let Some(velocity) = compute_fling_velocity(samples, now_ms) {
                    actions.push(Action::Fling(velocity));
                }
                self.touch = TouchState::Idle;
                self.claim = Claim::Undecided;
            }
            TouchState::LongPress { id: lp_id, .. } => {
                if *lp_id != id {
                    return;
                }
                self.crosshair_visible = false;
                actions.push(Action::Crosshair(None));
                self.touch = TouchState::Idle;
                self.claim = Claim::Undecided;
            }
            TouchState::Pinch { f1, f2 } => {
                let remaining = if f1.0 == id {
                    Some(*f2)
                } else if f2.0 == id {
                    Some(*f1)
                } else {
                    None
                };
                if let Some((rem_id, rem_pos)) = remaining {
                    self.touch = TouchState::Panning {
                        id: rem_id,
                        last_pos: rem_pos,
                        samples: VecDeque::new(),
                    };
                    self.claim = Claim::Horizontal;
                }
            }
            TouchState::Released { ids } => {
                ids.retain(|&x| x != id);
                if ids.is_empty() {
                    self.touch = TouchState::Idle;
                    self.claim = Claim::Undecided;
                }
            }
        }
    }

    fn on_touch_cancel(&mut self, id: u64, actions: &mut Vec<Action>) {
        match &mut self.touch {
            TouchState::Idle => {}
            TouchState::Pending { id: active_id, .. }
            | TouchState::Panning { id: active_id, .. } => {
                if *active_id == id {
                    self.touch = TouchState::Idle;
                    self.claim = Claim::Undecided;
                }
            }
            TouchState::LongPress { id: lp_id, .. } => {
                if *lp_id == id {
                    self.crosshair_visible = false;
                    actions.push(Action::Crosshair(None));
                    self.touch = TouchState::Idle;
                    self.claim = Claim::Undecided;
                }
            }
            TouchState::Pinch { f1, f2 } => {
                if f1.0 == id || f2.0 == id {
                    self.touch = TouchState::Idle;
                    self.claim = Claim::Undecided;
                }
            }
            TouchState::Released { ids } => {
                ids.retain(|&x| x != id);
                if ids.is_empty() {
                    self.touch = TouchState::Idle;
                    self.claim = Claim::Undecided;
                }
            }
        }
    }
}

fn push_sample(samples: &mut VecDeque<(f64, f32)>, now_ms: f64, x: f32) {
    if samples.len() >= MAX_VELOCITY_SAMPLES {
        samples.pop_front();
    }
    samples.push_back((now_ms, x));
    let cutoff = now_ms - FLING_VELOCITY_WINDOW_MS;
    while samples.len() > 2 && samples.front().is_some_and(|(t, _)| *t < cutoff) {
        samples.pop_front();
    }
}

fn compute_fling_velocity(samples: &VecDeque<(f64, f32)>, now_ms: f64) -> Option<f32> {
    let &(last_t, last_x) = samples.back()?;
    if now_ms - last_t > FLING_PAUSE_MS {
        return None;
    }
    let cutoff = now_ms - FLING_VELOCITY_WINDOW_MS;
    let &(first_t, first_x) = samples
        .iter()
        .find(|&&(t, _)| t >= cutoff)
        .or_else(|| samples.front())?;
    let dt_ms = last_t - first_t;
    if dt_ms < 1.0 {
        return None;
    }
    let velocity = (last_x - first_x) / (dt_ms as f32 / 1000.0);
    (velocity.is_finite() && velocity.abs() >= FLING_MIN_VELOCITY).then_some(velocity)
}

fn distance(a: Point, b: Point) -> f32 {
    (a.x - b.x).hypot(a.y - b.y)
}

fn midpoint(a: Point, b: Point) -> Point {
    Point {
        x: (a.x + b.x) * 0.5,
        y: (a.y + b.y) * 0.5,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pt(x: f32, y: f32) -> Point {
        Point { x, y }
    }

    #[test]
    fn mouse_hover_drag_leave_and_click() {
        let mut g = GestureRecognizer::new();

        let out = g.handle(
            0.0,
            InputEvent::MouseMove {
                pos: pt(50.0, 40.0),
            },
        );
        assert_eq!(out.actions, vec![Action::Crosshair(Some(pt(50.0, 40.0)))]);

        // Mouse drag hides crosshair on drag start and emits Pan deltas.
        assert!(
            g.handle(
                10.0,
                InputEvent::MouseDown {
                    pos: pt(50.0, 40.0)
                }
            )
            .actions
            .is_empty()
        );
        let drag = g.handle(
            20.0,
            InputEvent::MouseMove {
                pos: pt(75.0, 40.0),
            },
        );
        assert_eq!(
            drag.actions,
            vec![Action::Crosshair(None), Action::Pan(25.0)]
        );
        assert!(
            g.handle(
                30.0,
                InputEvent::MouseUp {
                    pos: pt(75.0, 40.0)
                }
            )
            .actions
            .is_empty()
        );

        // Short mouse click emits Tap.
        g.handle(
            100.0,
            InputEvent::MouseDown {
                pos: pt(60.0, 40.0),
            },
        );
        let click = g.handle(
            180.0,
            InputEvent::MouseUp {
                pos: pt(61.0, 40.0),
            },
        );
        assert_eq!(click.actions, vec![Action::Tap(pt(61.0, 40.0))]);

        // MouseLeave clears crosshair.
        let leave = g.handle(200.0, InputEvent::MouseLeave);
        assert_eq!(leave.actions, vec![Action::Crosshair(None)]);
    }

    #[test]
    fn wheel_and_trackpad_pinch_rules() {
        let mut g = GestureRecognizer::new();
        let at = pt(120.0, 80.0);

        // Dominant |dy| zooms at pointer (dy < 0 zooms in, dy > 0 zooms out).
        let zoom_in = g.handle(
            0.0,
            InputEvent::Wheel {
                dx: 2.0,
                dy: -50.0,
                ctrl: false,
                at,
            },
        );
        match zoom_in.actions.as_slice() {
            [Action::Zoom { at: a, factor }] => {
                assert_eq!(*a, at);
                assert!(*factor > 1.0);
            }
            other => panic!("expected Zoom, got {other:?}"),
        }

        // Dominant |dx| without ctrl pans horizontally.
        let pan = g.handle(
            10.0,
            InputEvent::Wheel {
                dx: -30.0,
                dy: 5.0,
                ctrl: false,
                at,
            },
        );
        assert_eq!(pan.actions, vec![Action::Pan(-30.0)]);

        // Ctrl-wheel always zooms even if |dx| > |dy|.
        let ctrl_zoom = g.handle(
            20.0,
            InputEvent::Wheel {
                dx: 100.0,
                dy: 40.0,
                ctrl: true,
                at,
            },
        );
        match ctrl_zoom.actions.as_slice() {
            [Action::Zoom { at: a, factor }] => {
                assert_eq!(*a, at);
                assert!(*factor < 1.0);
            }
            other => panic!("expected Zoom, got {other:?}"),
        }

        // Trackpad Pinch zooms at focal point.
        let pinch = g.handle(30.0, InputEvent::Pinch { delta: 0.2, at });
        match pinch.actions.as_slice() {
            [Action::Zoom { at: a, factor }] => {
                assert_eq!(*a, at);
                assert!((*factor - 0.2_f32.exp()).abs() < 1e-5);
            }
            other => panic!("expected Zoom, got {other:?}"),
        }
    }

    #[test]
    fn keyboard_navigation_and_zoom() {
        let mut g = GestureRecognizer::new();
        g.set_default_anchor(pt(200.0, 100.0));

        assert_eq!(
            g.handle(0.0, InputEvent::KeyDown(Key::Left)).actions,
            vec![Action::StepCrosshair(-1)]
        );
        assert_eq!(
            g.handle(1.0, InputEvent::KeyDown(Key::Right)).actions,
            vec![Action::StepCrosshair(1)]
        );
        assert_eq!(
            g.handle(2.0, InputEvent::KeyDown(Key::Home)).actions,
            vec![Action::JumpStart]
        );
        assert_eq!(
            g.handle(3.0, InputEvent::KeyDown(Key::End)).actions,
            vec![Action::JumpEnd]
        );
        assert_eq!(
            g.handle(4.0, InputEvent::KeyDown(Key::ZoomIn)).actions,
            vec![Action::Zoom {
                at: pt(200.0, 100.0),
                factor: KEY_ZOOM_FACTOR
            }]
        );
        assert_eq!(
            g.handle(5.0, InputEvent::KeyDown(Key::ZoomOut)).actions,
            vec![Action::Zoom {
                at: pt(200.0, 100.0),
                factor: 1.0 / KEY_ZOOM_FACTOR
            }]
        );
        assert_eq!(
            g.handle(6.0, InputEvent::KeyDown(Key::Escape)).actions,
            vec![Action::Crosshair(None)]
        );
    }

    #[test]
    fn touch_vertical_scroll_releases_to_list() {
        let mut g = GestureRecognizer::new();

        let s = g.handle(
            0.0,
            InputEvent::TouchStart {
                id: 1,
                pos: pt(100.0, 100.0),
            },
        );
        assert_eq!(s.claim, Claim::Undecided);

        // Travel 5 pt (< 8 pt): still undecided.
        let m1 = g.handle(
            16.0,
            InputEvent::TouchMove {
                id: 1,
                pos: pt(101.0, 105.0),
            },
        );
        assert_eq!(m1.claim, Claim::Undecided);
        assert!(m1.actions.is_empty());

        // Travel 10 pt mostly vertically: releases to parent vertical list.
        let m2 = g.handle(
            32.0,
            InputEvent::TouchMove {
                id: 1,
                pos: pt(102.0, 110.0),
            },
        );
        assert_eq!(m2.claim, Claim::Released);
        assert!(m2.actions.is_empty());

        // Subsequent moves stay released and emit no pan.
        let m3 = g.handle(
            48.0,
            InputEvent::TouchMove {
                id: 1,
                pos: pt(140.0, 112.0),
            },
        );
        assert_eq!(m3.claim, Claim::Released);
        assert!(m3.actions.is_empty());

        // Lifting resets back to Undecided without tap/fling.
        let e = g.handle(
            64.0,
            InputEvent::TouchEnd {
                id: 1,
                pos: pt(140.0, 112.0),
            },
        );
        assert_eq!(e.claim, Claim::Undecided);
        assert!(e.actions.is_empty());
    }

    #[test]
    fn touch_horizontal_pan_and_fast_release_fling() {
        let mut g = GestureRecognizer::new();

        g.handle(
            0.0,
            InputEvent::TouchStart {
                id: 1,
                pos: pt(100.0, 100.0),
            },
        );
        // Move 12 pt horizontally -> claims Horizontal and emits Pan(12).
        let claim = g.handle(
            20.0,
            InputEvent::TouchMove {
                id: 1,
                pos: pt(112.0, 102.0),
            },
        );
        assert_eq!(claim.claim, Claim::Horizontal);
        assert_eq!(claim.actions, vec![Action::Pan(12.0)]);

        // Continue moving quickly rightward (60 pt in 40 ms => 1500 pt/s).
        let m2 = g.handle(
            40.0,
            InputEvent::TouchMove {
                id: 1,
                pos: pt(142.0, 102.0),
            },
        );
        assert_eq!(m2.actions, vec![Action::Pan(30.0)]);
        let m3 = g.handle(
            60.0,
            InputEvent::TouchMove {
                id: 1,
                pos: pt(172.0, 102.0),
            },
        );
        assert_eq!(m3.actions, vec![Action::Pan(30.0)]);

        // Lift immediately -> emits positive Fling velocity.
        let end = g.handle(
            65.0,
            InputEvent::TouchEnd {
                id: 1,
                pos: pt(172.0, 102.0),
            },
        );
        assert_eq!(end.claim, Claim::Undecided);
        match end.actions.as_slice() {
            [Action::Fling(v)] => assert!(*v > 1000.0, "expected fast positive fling, got {v}"),
            other => panic!("expected Fling, got {other:?}"),
        }

        // Slow pause before lift emits no fling.
        g.handle(
            200.0,
            InputEvent::TouchStart {
                id: 2,
                pos: pt(100.0, 100.0),
            },
        );
        g.handle(
            220.0,
            InputEvent::TouchMove {
                id: 2,
                pos: pt(130.0, 100.0),
            },
        );
        let paused = g.handle(
            400.0,
            InputEvent::TouchEnd {
                id: 2,
                pos: pt(130.0, 100.0),
            },
        );
        assert!(paused.actions.is_empty());
    }

    #[test]
    fn touch_long_press_moves_crosshair_without_panning_and_hides_on_lift() {
        let mut g = GestureRecognizer::new();

        g.handle(
            100.0,
            InputEvent::TouchStart {
                id: 7,
                pos: pt(80.0, 60.0),
            },
        );
        assert_eq!(g.next_deadline_ms(), Some(550.0));

        // Slight jitter (< 8 pt) before 450 ms does not trigger yet.
        g.handle(
            300.0,
            InputEvent::TouchMove {
                id: 7,
                pos: pt(83.0, 62.0),
            },
        );
        assert!(g.tick(549.0).actions.is_empty());

        // At 450 ms, long press activates and shows crosshair.
        let lp = g.tick(550.0);
        assert_eq!(lp.claim, Claim::Horizontal);
        assert_eq!(lp.actions, vec![Action::Crosshair(Some(pt(83.0, 62.0)))]);
        assert_eq!(g.next_deadline_ms(), None);

        // Dragging finger now moves crosshair ONLY (never emits Pan).
        let drag = g.handle(
            600.0,
            InputEvent::TouchMove {
                id: 7,
                pos: pt(180.0, 65.0),
            },
        );
        assert_eq!(drag.claim, Claim::Horizontal);
        assert_eq!(drag.actions, vec![Action::Crosshair(Some(pt(180.0, 65.0)))]);

        // Lifting finger hides crosshair and emits no Tap/Fling.
        let up = g.handle(
            650.0,
            InputEvent::TouchEnd {
                id: 7,
                pos: pt(180.0, 65.0),
            },
        );
        assert_eq!(up.claim, Claim::Undecided);
        assert_eq!(up.actions, vec![Action::Crosshair(None)]);
    }

    #[test]
    fn touch_two_finger_pinch_zooms_at_midpoint_and_pans_with_it() {
        let mut g = GestureRecognizer::new();

        g.handle(
            0.0,
            InputEvent::TouchStart {
                id: 1,
                pos: pt(100.0, 100.0),
            },
        );
        g.handle(
            5.0,
            InputEvent::TouchStart {
                id: 2,
                pos: pt(200.0, 100.0),
            },
        );
        assert_eq!(g.claim(), Claim::Horizontal);

        // Move finger 2 from x=200 to x=300: midpoint shifts 150 -> 200 (+50 pt), distance 100 -> 200 (2x zoom).
        let out = g.handle(
            20.0,
            InputEvent::TouchMove {
                id: 2,
                pos: pt(300.0, 100.0),
            },
        );
        assert_eq!(out.claim, Claim::Horizontal);
        assert_eq!(
            out.actions,
            vec![
                Action::Pan(50.0),
                Action::Zoom {
                    at: pt(200.0, 100.0),
                    factor: 2.0
                }
            ]
        );

        // Lifting one finger then the other finishes cleanly with no spurious fling or tap.
        assert!(
            g.handle(
                30.0,
                InputEvent::TouchEnd {
                    id: 2,
                    pos: pt(300.0, 100.0)
                }
            )
            .actions
            .is_empty()
        );
        let done = g.handle(
            40.0,
            InputEvent::TouchEnd {
                id: 1,
                pos: pt(100.0, 100.0),
            },
        );
        assert_eq!(done.claim, Claim::Undecided);
        assert!(done.actions.is_empty());
    }

    #[test]
    fn touch_short_tap_emits_tap() {
        let mut g = GestureRecognizer::new();

        g.handle(
            0.0,
            InputEvent::TouchStart {
                id: 1,
                pos: pt(50.0, 50.0),
            },
        );
        g.handle(
            40.0,
            InputEvent::TouchMove {
                id: 1,
                pos: pt(52.0, 51.0),
            },
        );
        let out = g.handle(
            120.0,
            InputEvent::TouchEnd {
                id: 1,
                pos: pt(52.0, 51.0),
            },
        );
        assert_eq!(out.claim, Claim::Undecided);
        assert_eq!(out.actions, vec![Action::Tap(pt(52.0, 51.0))]);
    }

    #[test]
    fn touch_cancel_clears_long_press_and_aborts_pan_without_fling() {
        let mut g = GestureRecognizer::new();

        // Cancel during long press hides crosshair.
        g.handle(
            0.0,
            InputEvent::TouchStart {
                id: 1,
                pos: pt(40.0, 40.0),
            },
        );
        assert_eq!(
            g.tick(450.0).actions,
            vec![Action::Crosshair(Some(pt(40.0, 40.0)))]
        );
        let cancel_lp = g.handle(
            500.0,
            InputEvent::TouchCancel {
                id: 1,
                pos: pt(40.0, 40.0),
            },
        );
        assert_eq!(cancel_lp.claim, Claim::Undecided);
        assert_eq!(cancel_lp.actions, vec![Action::Crosshair(None)]);

        // Cancel during fast pan does not emit Fling.
        g.handle(
            600.0,
            InputEvent::TouchStart {
                id: 2,
                pos: pt(100.0, 50.0),
            },
        );
        g.handle(
            610.0,
            InputEvent::TouchMove {
                id: 2,
                pos: pt(130.0, 50.0),
            },
        );
        let cancel_pan = g.handle(
            615.0,
            InputEvent::TouchCancel {
                id: 2,
                pos: pt(130.0, 50.0),
            },
        );
        assert_eq!(cancel_pan.claim, Claim::Undecided);
        assert!(cancel_pan.actions.is_empty());
    }
}
