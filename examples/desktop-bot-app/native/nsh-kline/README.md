# nsh-kline

A candlestick (K-line) stock chart for [Native Shell (NSH)](https://github.com/longbridge/nsh) apps. The chart is
drawn on NSH's native canvas and its gestures are handled in Rust, so no JavaScript runs per frame. It runs on macOS,
Windows, Linux, iOS and Android.

```sh
nsh add nsh-kline
```

```tsx
import { KLine } from "nsh-kline";

<KLine
  data={bars}
  overlay="ma"
  indicator="macd"
  upClass="fill-emerald-500 stroke-emerald-500"
  downClass="fill-red-500 stroke-red-500"
  flatClass="fill-muted-foreground stroke-muted-foreground"
  seriesClasses={["stroke-amber-500", "stroke-sky-500", "stroke-violet-500", "stroke-pink-500"]}
  gridClass="stroke-border"
  crosshairClass="stroke-muted-foreground"
  labelClass="text-muted-foreground"
  tagClass="rounded-sm bg-muted px-1"
  accessibilityLabel="02513.HK daily candlestick chart"
  class="h-80"
/>;
```

Each row of `data` is one trading session, oldest first: `{ date: "2026-12-04", open, high, low, close, volume }`.
`open`, `high`, `low` and `volume` may be `null`; a session without them draws its close only.

| Prop | Values | Default |
| --- | --- | --- |
| `overlay` | `"ma"` (5/10/20/60), `"ema"` (6/12/20), `"boll"` (20, 2), `"none"` | `"ma"` |
| `indicator` | `"none"`, `"macd"` (12/26/9), `"rsi"` (6/12/24), `"kdj"` (9/3/3) | `"none"` |
| `volume` | show the volume pane with VOL MA 5/10 | `true` |
| `*Class` | Tailwind classes; the chart takes fill and stroke colors from them, so it follows your theme | none |

Indicator values match [KLineChart](https://github.com/klinecharts/KLineChart) 10.1.1. The golden fixtures live in the [source repository](https://github.com/Ancienttwo/byok-sdk/tree/main/examples/desktop-bot-app/native/nsh-kline/tests) and are not part of the published crate.

## Interaction

- Mouse and trackpad: hover for the crosshair, drag to pan, wheel or pinch to zoom, release a drag to fling.
- Touch (iOS, Android): one-finger horizontal pan (vertical drags still scroll the list around the chart), pinch to
  zoom, long-press for the crosshair, tap to pin or unpin it.
- Keyboard, when focused: `←`/`→` move the crosshair, `Home`/`End` jump, `+`/`-` zoom, `Esc` clears.
- Screen readers read the label and the focused session's figures. Flings respect reduced motion.

Status: v1 in development ([byok-sdk#2788](https://github.com/Ancienttwo/byok-sdk/issues/2788)).

## Layout

- `src/core`: plain Rust with no NSH dependency. It holds bars, viewport, scales, indicators, hit testing, gestures and
  geometry, and is covered by `cargo test`.
- `src/view.rs`: the `KLine` component. It paints `core`'s geometry on `canvas()` and turns events into `core` calls.

## License

MIT
