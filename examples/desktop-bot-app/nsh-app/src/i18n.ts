import { batch, locale, localeSettings, signal, Storage } from "nsh";
import { addTranslations, availableLocales, setLocale, t as translate } from "nsh/i18n";
import type { RoleLocale } from "../../src/host/conversation/catalog.ts";
import brandEn from "../brand/locales/en.json";
import brandZhHans from "../brand/locales/zh-Hans.json";
import brandZhHant from "../brand/locales/zh-Hant.json";
import type { PriceConvention } from "./components/price.ts";

const STORAGE_KEY = "language";
export const APP_LOCALES: readonly RoleLocale[] = ["en", "zh-Hans", "zh-Hant"];

// Merge fork-owned brand wording overlays over the upstream dictionaries at startup; brand values win.
addTranslations({
  en: brandEn as Record<string, string>,
  "zh-Hans": brandZhHans as Record<string, string>,
  "zh-Hant": brandZhHant as Record<string, string>,
});

type LanguagePreference = "system" | RoleLocale;
const preference = signal<LanguagePreference | undefined>(undefined);
export const languagePreference = () => preference();

function isAppLocale(value: string | null): value is RoleLocale {
  return value !== null && (APP_LOCALES as readonly string[]).includes(value);
}

export function languageOptions() {
  return [
    { value: "system", title: t("language.system") },
    ...availableLocales()
      .filter(isAppLocale)
      .map((value) => ({ value, title: lookup("language.name", { locale: value }) })),
  ];
}

export async function loadLanguagePreference(): Promise<void> {
  const saved = await Storage.getItem(STORAGE_KEY);
  applyLanguage(isAppLocale(saved) ? saved : "system");
}

export async function saveLanguagePreference(value: string | null): Promise<void> {
  if (value !== "system" && !isAppLocale(value)) return;
  await Storage.setItem(STORAGE_KEY, value);
  applyLanguage(value);
}

function applyLanguage(value: LanguagePreference): void {
  batch(() => {
    preference.set(value);
    setLocale(value === "system" ? null : value);
  });
}

/** `system` keeps the app language's up and down colors (ADR-053 D1). */
type PriceConventionPreference = "system" | PriceConvention;

const PRICE_CONVENTION_KEY = "priceConvention";
const PRICE_CONVENTION_LABELS: Record<PriceConventionPreference, string> = {
  system: "priceConvention.system",
  green_up: "priceConvention.greenUp",
  red_up: "priceConvention.redUp",
};

const pricePreference = signal<PriceConventionPreference | undefined>(undefined);
export const priceConventionPreference = () => pricePreference();

/** The user's override of the language's price colors, for `priceClass`. */
export function priceConventionOverride(): PriceConvention | undefined {
  const selected = pricePreference();
  return selected === undefined || selected === "system" ? undefined : selected;
}

function isPriceConventionPreference(value: string | null): value is PriceConventionPreference {
  return value !== null && Object.hasOwn(PRICE_CONVENTION_LABELS, value);
}

export function priceConventionOptions() {
  return (Object.keys(PRICE_CONVENTION_LABELS) as PriceConventionPreference[]).map((value) => ({
    value,
    title: t(PRICE_CONVENTION_LABELS[value]),
  }));
}

export async function loadPriceConventionPreference(): Promise<void> {
  const saved = await Storage.getItem(PRICE_CONVENTION_KEY);
  pricePreference.set(isPriceConventionPreference(saved) ? saved : "system");
}

export async function savePriceConventionPreference(value: string | null): Promise<void> {
  if (!isPriceConventionPreference(value)) return;
  await Storage.setItem(PRICE_CONVENTION_KEY, value);
  pricePreference.set(value);
}

/** NSH trims subtags during lookup, so regional Chinese tags also need a script match. */
function supportedLanguage(tag: string): RoleLocale | undefined {
  const [language, ...subtags] = tag.split("-");
  if (language === "en") return "en";
  if (language !== "zh") return undefined;
  if (subtags[0] === "Hant") return "zh-Hant";
  if (subtags[0] === "Hans") return "zh-Hans";
  return subtags.some((part) => part === "TW" || part === "HK" || part === "MO") ? "zh-Hant" : "zh-Hans";
}

export function appLocale(): RoleLocale {
  const selected = preference();
  if (selected !== undefined && selected !== "system") return selected;
  for (const tag of localeSettings().languages) {
    const supported = supportedLanguage(tag);
    if (supported !== undefined) return supported;
  }
  return supportedLanguage(locale()) ?? "en";
}

/**
 * `nsh/i18n`'s `t` read by plain string. The app's keys are not only `locales/`'s, which NSH types: the Gallery adds its
 * own with `addTranslations` and `tCount` composes `.one` / `.other`, so the app's `t` is the one lookup and keeps an
 * unknown key visible in development instead.
 */
export const lookup = translate as (key: string, options: { locale: string; [name: string]: string }) => string;

export function t(key: string, args?: Record<string, string>): string {
  const language = appLocale();
  const text = lookup(key, { ...args, locale: language });
  return process.env.NODE_ENV === "production" && text === `${language}.${key}`
    ? lookup("common.unavailable", { locale: "en" })
    : text;
}

/**
 * The text of `key.one` for a count of 1, else of `key.other`, its `%{count}` the formatted count. NSH ships no
 * `Intl.PluralRules` (its `website/modules/globals.md`); the app's languages need only these two forms (CLDR: English
 * one / other, Chinese other alone), so every locale carries both keys. `args` fills the text's other placeholders.
 */
export function tCount(key: string, count: number, args?: Record<string, string>): string {
  return t(`${key}.${count === 1 ? "one" : "other"}`, { ...args, count: formatNumber(count) });
}

export function formattingLocale(): string {
  const selected = appLocale();
  const regional = locale();
  return supportedLanguage(regional) === selected ? regional : selected;
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(formattingLocale(), options).format(value);
}

/** Names as one list in the current language: "A, B and C", "A、B 和 C". */
export function formatNames(names: readonly string[]): string {
  return new Intl.ListFormat(formattingLocale(), { type: "conjunction" }).format(names);
}

/** A list row's time (#2698 D1): the time of day for today, else the short date. */
export function formatListTime(at: number, now: number = Date.now()): string {
  const day = (value: number) => new Date(value).toDateString();
  const options: Intl.DateTimeFormatOptions = day(at) === day(now) ? { timeStyle: "short" } : { dateStyle: "short" };
  return new Intl.DateTimeFormat(formattingLocale(), options).format(new Date(at));
}

/** How long ago, as a thread row writes it (the Claude app's "now", "12m", "10h", "3d"), in the app's language. */
export function formatAgo(at: number, now: number = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return t("time.now");
  if (minutes < 60) return durationPart(minutes, "minute");
  if (minutes < 24 * 60) return durationPart(Math.floor(minutes / 60), "hour");
  return durationPart(Math.floor(minutes / (24 * 60)), "day");
}

export function formatDate(value: number | string): string {
  return new Intl.DateTimeFormat(formattingLocale(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

const durationPart = (value: number, unit: "day" | "hour" | "minute" | "second") =>
  formatNumber(value, { style: "unit", unit, unitDisplay: "narrow" });

/** A running task's elapsed time (#2697): `42s`, `3m 5s`, `1h 2m`, in the app's language. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return t("time.pair", { first: durationPart(hours, "hour"), second: durationPart(minutes, "minute") });
  if (minutes > 0) return t("time.pair", { first: durationPart(minutes, "minute"), second: durationPart(seconds, "second") });
  return durationPart(seconds, "second");
}
