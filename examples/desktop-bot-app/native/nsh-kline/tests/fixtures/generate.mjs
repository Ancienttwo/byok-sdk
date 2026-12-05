#!/usr/bin/env node
/**
 * Generates golden indicator fixtures in `tests/fixtures/indicators.json` by running
 * KLineChart 10.1.1's own built-in indicator `calc` functions on a deterministic 120-bar series.
 *
 * Usage:
 *   node tests/fixtures/generate.mjs [path/to/klinecharts.js]
 *
 * When no path argument is supplied, packs and unpacks `klinecharts@10.1.1` into a temporary
 * directory and removes it on exit.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const KLINECHARTS_VERSION = "10.1.1";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT_PATH = path.join(__dirname, "indicators.json");

/** Mulberry32 deterministic PRNG so the fixture series is 100% reproducible. */
function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Formats `count` weekday-only ISO dates starting from `startIso` (YYYY-MM-DD). */
function generateTradingDates(startIso, count) {
  const [y, m, d] = startIso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dates = [];
  while (dates.length < count) {
    const day = dt.getUTCDay();
    if (day !== 0 && day !== 6) {
      dates.push(dt.toISOString().slice(0, 10));
    }
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  return dates;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

/** Builds a deterministic 120-bar series containing trends, pullbacks, a flat stretch, close-only bars, and null volumes. */
function buildSeries() {
  const count = 120;
  const rng = makeRng(2788_2026);
  const dates = generateTradingDates("2025-10-01", count);
  const closeOnlyIndices = new Set([5, 22, 45, 46, 88, 110]);
  const nullVolumeIndices = new Set([2, 5, 19, 46, 73, 99]);

  const bars = [];
  let price = 100.0;

  for (let i = 0; i < count; i++) {
    // Exercise distinct market regimes + a 4-bar flat stretch (indices 60..63) for flat-price edge cases.
    let close;
    if (i >= 60 && i <= 63) {
      close = price;
    } else {
      const drift =
        i < 30 ? 0.35 : i < 55 ? -0.45 : i < 85 ? 0.55 : i < 105 ? -0.25 : 0.2;
      const shock = (rng() - 0.5) * 4.2;
      close = round2(Math.max(10.0, price + drift + shock));
    }

    const volume = nullVolumeIndices.has(i)
      ? null
      : Math.round(50_000 + rng() * 450_000);

    if (closeOnlyIndices.has(i)) {
      bars.push({
        date: dates[i],
        open: null,
        high: null,
        low: null,
        close,
        volume,
      });
    } else if (i >= 60 && i <= 63) {
      bars.push({
        date: dates[i],
        open: close,
        high: close,
        low: close,
        close,
        volume,
      });
    } else {
      const open = round2(Math.max(10.0, price + (rng() - 0.5) * 1.6));
      const wickUp = round2(rng() * 2.1);
      const wickDown = round2(rng() * 2.1);
      const high = round2(Math.max(open, close) + wickUp);
      const low = round2(Math.max(1.0, Math.min(open, close) - wickDown));
      bars.push({
        date: dates[i],
        open,
        high,
        low,
        close,
        volume,
      });
    }

    price = close;
  }

  return bars;
}

/** Loads KLineChart's UMD bundle in an isolated VM context and exposes its internal `getIndicatorClass`. */
function loadKLineChart(umdPath) {
  const raw = fs.readFileSync(umdPath, "utf8");
  const marker = "exports.getSupportedIndicators = getSupportedIndicators;";
  if (!raw.includes(marker)) {
    throw new Error(`Unexpected klinecharts bundle format at ${umdPath}`);
  }
  const patched = raw.replace(
    marker,
    `${marker}\n    exports.getIndicatorClass = getIndicatorClass;`
  );
  const mod = { exports: {} };
  const ctx = vm.createContext({
    window: { navigator: { userAgent: "" } },
    module: mod,
    exports: mod.exports,
    console,
  });
  vm.runInContext(patched, ctx);
  return mod.exports;
}

function resolveUmdBundle(explicitPath) {
  if (explicitPath) {
    const stat = fs.statSync(explicitPath);
    const umdPath = stat.isDirectory()
      ? path.join(explicitPath, "dist", "umd", "klinecharts.js")
      : explicitPath;
    return { umdPath, cleanup: () => {} };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nsh-kline-kc-"));
  const tarball = execFileSync("npm", ["pack", `klinecharts@${KLINECHARTS_VERSION}`], {
    cwd: tmpDir,
    encoding: "utf8",
  }).trim().split(/\r?\n/).pop();
  execFileSync("tar", ["-xzf", tarball], { cwd: tmpDir });
  return {
    umdPath: path.join(tmpDir, "package", "dist", "umd", "klinecharts.js"),
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

function runIndicator(kc, name, calcParams, klineData) {
  const Cls = kc.getIndicatorClass(name);
  if (!Cls) {
    throw new Error(`Indicator ${name} not found in klinecharts`);
  }
  const inst = new Cls();
  if (calcParams) {
    inst.override({ calcParams });
  }
  return inst.calc(klineData, inst);
}

function pickField(rows, key) {
  return rows.map((row) => (typeof row?.[key] === "number" ? row[key] : null));
}

function main() {
  const { umdPath, cleanup } = resolveUmdBundle(process.argv[2]);
  try {
    const kc = loadKLineChart(umdPath);
    const bars = buildSeries();

    // Adapt close-only bars to KLineChart's required numeric KLineData { open, high, low, close } contract,
    // while leaving null volumes undefined so KLineChart exercises its `volume ?? 0` path.
    const klineData = bars.map((b) => {
      const entry = {
        timestamp: Date.parse(`${b.date}T00:00:00Z`),
        open: b.open ?? b.close,
        high: b.high ?? b.close,
        low: b.low ?? b.close,
        close: b.close,
      };
      if (b.volume !== null) {
        entry.volume = b.volume;
      }
      return entry;
    });

    const maRows = runIndicator(kc, "MA", [5, 10, 20, 60], klineData);
    const emaRows = runIndicator(kc, "EMA", [6, 12, 20], klineData);
    const bollRows = runIndicator(kc, "BOLL", [20, 2], klineData);
    const macdRows = runIndicator(kc, "MACD", [12, 26, 9], klineData);
    const rsiRows = runIndicator(kc, "RSI", [6, 12, 24], klineData);
    const kdjRows = runIndicator(kc, "KDJ", [9, 3, 3], klineData);
    const volRows = runIndicator(kc, "VOL", [5, 10], klineData);

    const fixture = {
      source: `klinecharts@${KLINECHARTS_VERSION}`,
      bars,
      expected: {
        MA5: pickField(maRows, "ma1"),
        MA10: pickField(maRows, "ma2"),
        MA20: pickField(maRows, "ma3"),
        MA60: pickField(maRows, "ma4"),
        EMA6: pickField(emaRows, "ema1"),
        EMA12: pickField(emaRows, "ema2"),
        EMA20: pickField(emaRows, "ema3"),
        BOLL_UP: pickField(bollRows, "up"),
        BOLL_MID: pickField(bollRows, "mid"),
        BOLL_DN: pickField(bollRows, "dn"),
        MACD_DIF: pickField(macdRows, "dif"),
        MACD_DEA: pickField(macdRows, "dea"),
        MACD_HIST: pickField(macdRows, "macd"),
        RSI6: pickField(rsiRows, "rsi1"),
        RSI12: pickField(rsiRows, "rsi2"),
        RSI24: pickField(rsiRows, "rsi3"),
        KDJ_K: pickField(kdjRows, "k"),
        KDJ_D: pickField(kdjRows, "d"),
        KDJ_J: pickField(kdjRows, "j"),
        VOL_MA5: pickField(volRows, "ma1"),
        VOL_MA10: pickField(volRows, "ma2"),
      },
    };

    fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(fixture, null, 2)}\n`, "utf8");
    console.log(
      `Wrote ${OUTPUT_PATH} (${bars.length} bars, ${Object.keys(fixture.expected).length} series from ${fixture.source})`
    );
  } finally {
    cleanup();
  }
}

main();
