import { Text, View } from "nsh";
import type { BasePropsMap, FormField } from "../../../../../src/widgets/spec.ts";
import type { HostItem } from "../../../../../src/widgets/types.ts";
import { formatNumber, t } from "../../../i18n.ts";
import { Button, Checkbox, Dialog, Field, Select, Switch } from "../../../ui/index.ts";
import {
  actionOf, choiceRange, chosenIds, confirmationText, isDestructive, isLocked, needsConfirmation, NO_VALUE, selectValue,
  singleChoice, submissionNotice, submissionOf, toggleValue, withValue,
  type SubmissionStatus, type WidgetDraft, type WidgetSubmission,
} from "./actions.ts";
import { isAction, isDrawn, type ActionItem } from "./catalog.ts";
import { dataTables } from "./data.ts";
import { WidgetShell } from "./WidgetShell.tsx";

/** The owner keeps all of this by widget id: a recycled List cell loses its signals (ADR-053 D2). */
export interface ActionProps {
  /** `{}` until the reader changes something. */
  draft: WidgetDraft;
  status: SubmissionStatus;
  onDraftChange: (draft: WidgetDraft) => void;
  /** Submit needs a confirmation first. The owner keeps this rev and passes it to `WidgetConfirmation`. */
  onConfirm: (rev: number) => void;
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
            <Text class="text-xs text-muted-foreground">{rangeText()}</Text>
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
          onChange={(id) => props.onDraftChange(id === null ? {} : withValue({}, id, true))}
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
                <Field label={select().label} required={select().required}>
                  <Select
                    accessibilityLabel={select().label}
                    items={[
                      ...(select().required ? [] : [{ value: NO_VALUE, title: t("widget.noSelection") }]),
                      ...select().options.map((option) => ({ value: option.value, title: option.label })),
                    ]}
                    value={selectValue(select(), props.draft) ?? null}
                    disabled={props.disabled}
                    onChange={(value) => change(select().id, value ?? NO_VALUE)}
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
  const submission = () => submissionOf(props.item, props.draft, props.status);
  const press = () => {
    const current = submission();
    if (current === null) return;
    if (needsConfirmation(props.item)) props.onConfirm(props.item.rev);
    else props.onSubmit(current);
  };
  return (
    <Button
      testID={`widget-${props.item.id}-submit`}
      variant={isDestructive(props.item) ? "danger" : "primary"}
      disabled={submission() === null}
      loading={props.status.state === "running"}
      onPress={press}
    >
      {actionOf(props.item).label}
    </Button>
  );
}

/** A `choice`, `form` or `confirm_action` card. It keeps no state and sends nothing itself. */
export function ActionCard(props: ActionProps & { item: ActionItem; onExpand: () => void }) {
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
  /** The rev from `onConfirm`, or `null`. A newer rev can change the action, so it closes the dialog. */
  rev: number | null;
  /** Clears `rev`. It runs on every way out, and before `onSubmit` when the reader confirms. */
  onClose: () => void;
}

/** The confirmation of one widget's action. The owner mounts it outside the List, like `WidgetPanel`. */
export function WidgetConfirmation(props: WidgetConfirmationProps) {
  return (
    <If when={actionItem(props.item)}>
      {(item) => {
        const pending = () => (props.rev === item().rev ? submissionOf(item(), props.draft, props.status) : null);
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
            title={text().title}
            description={text().body}
            onOpenChange={(open) => {
              if (!open) props.onClose();
            }}
            footer={
              <View class="flex-row items-center gap-2">
                <Button testID="widget-confirmation-cancel" variant="outline" size="sm" onPress={props.onClose}>
                  {text().cancelLabel}
                </Button>
                <Button
                  testID="widget-confirmation-submit"
                  variant={isDestructive(item()) ? "danger" : "primary"}
                  size="sm"
                  onPress={confirm}
                >
                  {text().confirmLabel}
                </Button>
              </View>
            }
          />
        );
      }}
    </If>
  );
}
