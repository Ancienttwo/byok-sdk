import { formatNumber, formattingLocale, t } from "../../i18n.ts";
import type { RoutineView } from "../../../../src/host/routines/view.ts";

type RoutineScheduleFields = RoutineView["schedule"];

/** 2024-01-01 is a Monday: the reference week for weekday names, ISO order. */
const MONDAY = Date.UTC(2024, 0, 1, 12);
const DAY_INDEX = { mon: 0, tue: 1, wed: 2, thu: 3, fri: 4, sat: 5, sun: 6 } as const;

/** The schedule's wall time (`09:00`) in the app's language. */
function wallTime(hour: number, minute: number): string {
  return new Intl.DateTimeFormat(formattingLocale(), { hour: "numeric", minute: "2-digit", timeZone: "UTC" })
    .format(new Date(Date.UTC(2024, 0, 1, hour, minute)));
}

const list = (values: readonly string[]) => new Intl.ListFormat(formattingLocale(), { style: "short", type: "conjunction" }).format(values);

/**
 * A routine's schedule in words (#2713): `Every day at 9:00`, `Weekdays at 9:00`, `Weekends at 9:00`, `Mon and Wed at 9:00`, `Day 1 of every month at 9:00`,
 * `1 Mar every year at 9:00`, with its time zone after it. The words come from the frozen schedule fields only.
 */
export function scheduleText(schedule: RoutineScheduleFields): string {
  const time = wallTime(schedule.hour, schedule.minute);
  let when: string;
  const days = "daysOfWeek" in schedule ? [...new Set(schedule.daysOfWeek)].sort((a, b) => DAY_INDEX[a] - DAY_INDEX[b]).join(",") : null;
  if (days === "mon,tue,wed,thu,fri,sat,sun") {
    when = t("routines.schedule.daily", { time });
  } else if (days === "mon,tue,wed,thu,fri") {
    when = t("routines.schedule.weekdays", { time });
  } else if (days === "sat,sun") {
    when = t("routines.schedule.weekends", { time });
  } else if ("daysOfWeek" in schedule) {
    const weekday = new Intl.DateTimeFormat(formattingLocale(), { weekday: "short", timeZone: "UTC" });
    const names = [...schedule.daysOfWeek].sort((a, b) => DAY_INDEX[a] - DAY_INDEX[b])
      .map((day) => weekday.format(new Date(MONDAY + DAY_INDEX[day] * 86_400_000)));
    when = t("routines.schedule.weekly", { days: list(names), time });
  } else if ("dayOfMonth" in schedule) {
    when = schedule.month === undefined
      ? t("routines.schedule.monthly", { day: formatNumber(schedule.dayOfMonth), time })
      : t("routines.schedule.yearly", {
          date: new Intl.DateTimeFormat(formattingLocale(), { month: "short", day: "numeric", timeZone: "UTC" })
            .format(new Date(Date.UTC(2024, schedule.month - 1, schedule.dayOfMonth, 12))),
          time,
        });
  } else {
    when = t("routines.schedule.daily", { time });
  }
  return t("routines.schedule.zone", { schedule: when, zone: schedule.tz });
}
