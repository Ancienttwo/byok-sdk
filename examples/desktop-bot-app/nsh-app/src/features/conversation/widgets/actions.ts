import type { ActionSpec, BasePropsMap, FormField } from "../../../../../src/widgets/spec.ts";
import { t } from "../../../i18n.ts";
import { toned, type ActionItem } from "./catalog.ts";

type Select = Extract<FormField, { type: "select" }>;
type Toggle = Extract<FormField, { type: "toggle" }>;

/**
 * What the reader changed: `true` or `false` by option id in a `choice`, the value by field id in a `form`. It starts
 * as `{}`. A field that is not in it has its spec default, and an entry that the current rev does not allow is ignored.
 */
export type WidgetDraft = Readonly<Record<string, string | boolean>>;

/** Only `acceptedActions` says that a submission was accepted, so no status does (ADR-053 D7.5). */
export type SubmissionStatus =
  | { readonly state: "idle" }
  | { readonly state: "running" }
  /** `message` is already in the app's language. */
  | { readonly state: "failed"; readonly message: string };

/** The `action` and `values` of a `thread.act` call. */
export interface WidgetSubmission {
  readonly action: string;
  readonly values: Readonly<Record<string, string | boolean | readonly string[]>>;
}

/** The one action, of one widget at one rev, that a confirmation is for. */
export interface ConfirmationRequest {
  readonly widgetId: string;
  readonly rev: number;
  readonly actionId: string;
}

/** The draft value that leaves an optional select out. No option has it: an identifier is never empty. */
export const NO_VALUE = "";

/** Ids can be any string, such as `__proto__`, so a draft is read and built by own keys only. */
const own = (draft: WidgetDraft, id: string) => (Object.hasOwn(draft, id) ? draft[id] : undefined);

export const withValue = (draft: WidgetDraft, id: string, value: string | boolean): WidgetDraft =>
  Object.fromEntries([...Object.entries(draft), [id, value]]);

export function chosenIds(props: BasePropsMap["choice"], draft: WidgetDraft): string[] {
  return props.options.map((option) => option.id).filter((id) => own(draft, id) === true);
}

/** The one chosen option of a single choice. */
export function singleChoice(props: BasePropsMap["choice"], draft: WidgetDraft): string | undefined {
  const ids = chosenIds(props, draft);
  return ids.length === 1 ? ids[0] : undefined;
}

export const choiceRange = (props: BasePropsMap["choice"]) => ({ min: props.min ?? 1, max: props.max ?? props.options.length });

export function toggleValue(field: Toggle, draft: WidgetDraft): boolean {
  const value = own(draft, field.id);
  return typeof value === "boolean" ? value : (field.default ?? false);
}

export function selectValue(field: Select, draft: WidgetDraft): string | undefined {
  const value = own(draft, field.id);
  if (value === NO_VALUE && !field.required) return undefined;
  return field.options.find((option) => option.value === value)?.value ?? field.default;
}

/** The values to submit, or `null` while they are not valid (ADR-053 D7.5). */
export function submittedValues(item: ActionItem, draft: WidgetDraft): WidgetSubmission["values"] | null {
  switch (item.component) {
    case "choice": {
      if (item.props.mode === "single") {
        const choice = singleChoice(item.props, draft);
        return choice === undefined ? null : { choice };
      }
      const choices = chosenIds(item.props, draft);
      const { min, max } = choiceRange(item.props);
      return choices.length >= min && choices.length <= max ? { choices } : null;
    }
    case "form": {
      const entries: [string, string | boolean][] = [];
      for (const field of item.props.fields) {
        const value = field.type === "toggle" ? toggleValue(field, draft) : selectValue(field, draft);
        if (value !== undefined) entries.push([field.id, value]);
        else if (field.type === "select" && field.required) return null;
      }
      return Object.fromEntries(entries);
    }
    case "confirm_action":
      return {};
  }
}

export const actionOf = (item: ActionItem): ActionSpec =>
  item.component === "confirm_action" ? item.props.action : item.props.submit;

const isAccepted = (item: ActionItem) => item.acceptedActions?.includes(actionOf(item).actionId) ?? false;

export const isLocked = (item: ActionItem, status: SubmissionStatus) => isAccepted(item) || status.state === "running";

/** What a submission sends now, or `null` when nothing may be sent. Submit and the confirmation both ask this. */
export function submissionOf(item: ActionItem, draft: WidgetDraft, status: SubmissionStatus): WidgetSubmission | null {
  const values = isLocked(item, status) ? null : submittedValues(item, draft);
  return values && { action: actionOf(item).actionId, values };
}

/** `confirm_action` counts as destructive, whatever its spec says (ADR-053 D4, D7.5). */
export const isDestructive = (item: ActionItem) => item.component === "confirm_action" || actionOf(item).destructive === true;

export const needsConfirmation = (item: ActionItem) => isDestructive(item) || actionOf(item).confirm !== undefined;

/** The text of the confirmation. The spec's own text is optional, and can be empty. */
export function confirmationText(item: ActionItem) {
  const { label, confirm } = actionOf(item);
  const description = item.component === "confirm_action" ? item.props.description : "";
  return {
    title: confirm?.title || t("widget.confirm.title"),
    body: confirm?.body || description || t("widget.confirm.body", { action: label }),
    confirmLabel: confirm?.confirmLabel || label,
    cancelLabel: confirm?.cancelLabel || t("common.cancel"),
  };
}

export interface SubmissionNotice {
  readonly text: string;
  readonly failed: boolean;
}

/** A refusal stays visible on a locked card: the accepted submission can be an earlier one. */
export function submissionNotice(item: ActionItem, status: SubmissionStatus): SubmissionNotice {
  const accepted = isAccepted(item) && toned(t("widget.notice.submitted"), "positive");
  const error = status.state === "failed" && toned(status.message, "negative");
  const running = !accepted && status.state === "running" && t("widget.notice.submitting");
  return { text: [accepted, error, running].filter(Boolean).join(" · "), failed: !accepted && status.state === "failed" };
}
