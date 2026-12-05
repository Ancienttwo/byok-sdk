import { cleanup, effect, Text, untracked, View, type ViewRef } from "nsh";
import type { BasePropsMap, FormField } from "../../../../../src/widgets/spec.ts";
import type { HostItem } from "../../../../../src/widgets/types.ts";
import { formatNumber, t } from "../../../i18n.ts";
import {
  actionOf, choiceRange, chosenIds, confirmationText, isDestructive, isLocked, needsConfirmation, NO_VALUE, selectValue,
  singleChoice, submissionNotice, submissionOf, toggleValue, withValue,
  type ConfirmationRequest, type SubmissionStatus, type WidgetDraft, type WidgetSubmission,
} from "./actions.ts";
import { isAction, isDrawn, type ActionItem } from "./catalog.ts";
import { dataTables } from "./data.ts";
import { WidgetShell, type ExpandPanel } from "./WidgetShell.tsx";
import { Button, Checkbox, Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, FieldLabel, Select, Switch, cn } from "../../../ui/index.ts";

/** The owner keeps the draft and the status by widget id: a recycled List cell loses its signals (ADR-053 D2). */
export interface ActionProps {
  /** `{}` until the reader changes something. */
  draft: WidgetDraft;
  status: SubmissionStatus;
  onDraftChange: (draft: WidgetDraft) => void;
  /** Submit needs a confirmation first. The owner keeps this request for `WidgetConfirmation`. */
  onConfirm: (request: ConfirmationRequest, restoreFocus?: () => void) => void;
  onSubmit: (submission: WidgetSubmission) => void;
}

interface ControlProps<T> {
  value: T;
  draft: WidgetDraft;
  disabled: boolean;
  onDraftChange: (draft: WidgetDraft) => void;
}

function ChoiceBody(props: ControlProps<BasePropsMap["choice"]>) {
  const rangeText = () => {
    const { min, max } = choiceRange(props.value);
    return min === max
      ? t("widget.choose.exact", { count: formatNumber(min) })
      : t("widget.choose.range", { min: formatNumber(min), max: formatNumber(max) });
  };
  return (
    <View class="gap-2">
      <Text class="text-sm font-medium text-foreground">{props.value.prompt}</Text>
      <If
        when={props.value.mode === "single"}
        else={
          <View role="group" accessibilityLabel={props.value.prompt} class="items-start gap-2">
            <Text class={cn("text-xs", "text-muted-foreground")}>{rangeText()}</Text>
            <Each of={props.value.options} key="index">
              {(option) => (
                <Checkbox
                  label={option().label}
                  checked={chosenIds(props.value, props.draft).includes(option().id)}
                  disabled={props.disabled}
                  onChange={(checked) => props.onDraftChange(withValue(props.draft, option().id, checked))}
                />
              )}
            </Each>
          </View>
        }
      >
        <Select
          accessibilityLabel={props.value.prompt}
          items={props.value.options.map((option) => ({ value: option.id, title: option.label }))}
          value={singleChoice(props.value, props.draft) ?? null}
          disabled={props.disabled}
          onValueChange={(id) => props.onDraftChange(id === null ? {} : withValue({}, id, true))}
        />
      </If>
    </View>
  );
}

const selectField = (field: FormField) => (field.type === "select" ? field : null);
const toggleField = (field: FormField) => (field.type === "toggle" ? field : null);

/** Preset options only: a form has no typed input (ADR-053 D8). */
function FormBody(props: ControlProps<BasePropsMap["form"]>) {
  const change = (id: string, value: string | boolean) => props.onDraftChange(withValue(props.draft, id, value));
  return (
    <View class="gap-3">
      <Each of={props.value.fields} key="index">
        {(field) => (
          <View>
            <If when={selectField(field())}>
              {(select) => (
                <Field>
                  <FieldLabel required={select().required}>{select().label}</FieldLabel>
                  <Select
                    accessibilityLabel={select().label}
                    items={[
                      ...(select().required ? [] : [{ value: NO_VALUE, title: t("widget.noSelection") }]),
                      ...select().options.map((option) => ({ value: option.value, title: option.label })),
                    ]}
                    value={selectValue(select(), props.draft) ?? null}
                    disabled={props.disabled}
                    onValueChange={(value) => change(select().id, value ?? NO_VALUE)}
                  />
                </Field>
              )}
            </If>
            <If when={toggleField(field())}>
              {(toggle) => (
                <View class="items-start">
                  <Switch
                    label={toggle().label}
                    checked={toggleValue(toggle(), props.draft)}
                    disabled={props.disabled}
                    onChange={(checked) => change(toggle().id, checked)}
                  />
                </View>
              )}
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}

/** A widget never changes its component, so the branch is chosen once. */
function ActionBody(props: { item: ActionItem; draft: WidgetDraft; disabled: boolean; onDraftChange: (draft: WidgetDraft) => void }) {
  switch (props.item.component) {
    case "choice":
      return <ChoiceBody value={props.item.props} draft={props.draft} disabled={props.disabled} onDraftChange={props.onDraftChange} />;
    case "form":
      return <FormBody value={props.item.props} draft={props.draft} disabled={props.disabled} onDraftChange={props.onDraftChange} />;
    case "confirm_action":
      return <Text class="text-sm text-foreground">{props.item.props.description}</Text>;
  }
}

function SubmitButton(props: Omit<ActionProps, "onDraftChange"> & { item: ActionItem }) {
  let buttonRef: ViewRef | undefined;
  cleanup(() => {
    buttonRef = undefined;
  });
  const submission = () => submissionOf(props.item, props.draft, props.status);
  const press = () => {
    const current = submission();
    if (current === null) return;
    if (needsConfirmation(props.item)) {
      props.onConfirm({ widgetId: props.item.id, rev: props.item.rev, actionId: current.action }, () => buttonRef?.focus());
    } else {
      props.onSubmit(current);
    }
  };
  return (
    <Button
      testID={`widget-${props.item.id}-submit`}
      variant={isDestructive(props.item) ? "destructive" : "default"}
      disabled={submission() === null}
      loading={props.status.state === "running"}
      ref={(node) => {
        buttonRef = node;
      }}
      onPress={press}
    >
      {actionOf(props.item).label}
    </Button>
  );
}

/** A `choice`, `form` or `confirm_action` card. It keeps no state and sends nothing itself. */
export function ActionCard(props: ActionProps & { item: ActionItem; onExpand: ExpandPanel }) {
  return (
    <WidgetShell
      item={props.item}
      tables={dataTables}
      onExpand={props.onExpand}
      notice={(item) => submissionNotice(item, props.status)}
      draw={(item) => (
        <ActionBody
          item={item()}
          draft={props.draft}
          disabled={isLocked(item(), props.status)}
          onDraftChange={props.onDraftChange}
        />
      )}
      action={(item) => (
        <SubmitButton
          item={item()}
          draft={props.draft}
          status={props.status}
          onConfirm={props.onConfirm}
          onSubmit={props.onSubmit}
        />
      )}
    />
  );
}

export const actionItem = (item: HostItem) => (isDrawn(item) && isAction(item) ? item : null);

export interface WidgetConfirmationProps extends Pick<ActionProps, "draft" | "status" | "onSubmit"> {
  item: HostItem;
  /**
   * The last request from `onConfirm`, or `null`. The dialog is open, and Confirm submits, only while it matches `item`
   * and its action can be submitted. The owner keeps one request, not one per widget, and passes it whatever `item` is,
   * so that a change of `item` closes it for good.
   */
  request: ConfirmationRequest | null;
  /**
   * The owner sets `request` to `null` at once. This runs on every way out, before `onSubmit` when the reader confirms,
   * and as soon as `request` no longer matches or its action cannot be submitted. The owner also sets it to `null` when
   * this unmounts.
   */
  onClose: () => void;
  /** Optional focus-return callback used when the dialog closes while still mounted. */
  onReturnFocus?: () => void;
}

/**
 * The confirmation of one widget's action. The owner mounts it outside the List, like `WidgetDetailSheet`, and only once: a
 * second one with another item would clear the request.
 */
export function WidgetConfirmation(props: WidgetConfirmationProps) {
  let cancelButton: ViewRef | undefined;
  cleanup(() => {
    cancelButton = undefined;
  });
  const pending = () => {
    const item = actionItem(props.item);
    const request = props.request;
    if (item === null || request === null || request.widgetId !== item.id || request.rev !== item.rev) return null;
    const submission = submissionOf(item, props.draft, props.status);
    return submission?.action === request.actionId ? submission : null;
  };
  // Clears a request that can no longer be confirmed, so that the dialog does not open again when the item or the
  // status changes back. It is outside the `If`, because an item that this renderer does not draw also closes it.
  effect(() => {
    if (props.request !== null && pending() === null) untracked(() => props.onClose());
  });
  return (
    <If when={actionItem(props.item)}>
      {(item) => {
        const text = () => confirmationText(item());
        const confirm = () => {
          const submission = pending();
          if (submission === null) return;
          props.onClose();
          props.onSubmit(submission);
        };
        return (
          <Dialog
            testID="widget-confirmation"
            role="alertdialog"
            open={pending() !== null}
            onOpenChange={(open) => {
              if (!open) props.onClose();
            }}
            initialFocusRef={() => cancelButton}
            onReturnFocus={props.onReturnFocus}
          >
            <DialogHeader>
              <DialogTitle>{text().title}</DialogTitle>
              <DialogDescription>{text().body}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                testID="widget-confirmation-cancel"
                variant="outline"
                ref={(node) => {
                  cancelButton = node;
                }}
                onPress={props.onClose}
              >
                {text().cancelLabel}
              </Button>
              <Button
                testID="widget-confirmation-submit"
                variant={isDestructive(item()) ? "destructive" : "default"}
                onPress={confirm}
              >
                {text().confirmLabel}
              </Button>
            </DialogFooter>
          </Dialog>
        );
      }}
    </If>
  );
}
