# nsh-kline

A candlestick (K-line) stock chart for [Native Shell (NSH)](https://github.com/longbridge/nsh) apps. The chart is
drawn on NSH's native canvas and its gestures are handled in Rust, so no JavaScript runs per frame. It runs on macOS,
Windows, Linux, iOS and Android.

```sh
nsh add nsh-kline
```

```tsx
import { KLine } from "nsh-kline";

<KLine data={bars} class="h-80" />;
```

Each row of `data` is one trading session, oldest first: `{ date: "2026-12-04", open, high, low, close, volume }`.
`open`, `high`, `low` and `volume` may be `null`; a session without them draws its close only.

Status: in development ([byok-sdk#2788](https://github.com/Ancienttwo/byok-sdk/issues/2788)). v1 adds volume and
indicator panes, zoom and pan, a crosshair, touch gestures, theming and accessibility.

## Layout

- `src/core`: plain Rust with no NSH dependency. It holds bars, viewport, scales, indicators, hit testing, gestures and
  geometry, and is covered by `cargo test`.
- `src/view.rs`: the `KLine` component. It paints `core`'s geometry on `canvas()` and turns events into `core` calls.

## License

MIT
