import { t } from "../../i18n.ts";

/**
 * A missing value shows as nothing, in widget cards and in reports alike (ADR-056 O7, ADR-053 D7.2–D7.4): no dash that
 * could read as a value. Its accessibility label says so instead.
 */
export const NO_VALUE = "";

/** The accessibility label of a shown value: "No value" for a missing one, else none (the text itself is read). */
export const noValueLabel = (text: string): string | undefined => (text === NO_VALUE ? t("data.noValue") : undefined);
