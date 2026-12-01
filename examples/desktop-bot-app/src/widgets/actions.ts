import { isPlainObject, type BasePropsMap, type FormField } from './spec.ts';
import type { HostItem } from './types.ts';

// Pick from each member so the component still narrows its props.
export type ActionWidget<T extends HostItem = HostItem> = T extends HostItem ? Pick<T, 'component' | 'props'> : never;
export type ActionValues = { choice: string } | { choices: string[] } | Record<string, string | boolean>;
type ActionFailure = { ok: false; message: string };
export type ActionResult = { ok: true; values: ActionValues } | ActionFailure;

function refuse(message: string): ActionFailure {
  return { ok: false, message };
}

function ownValue(input: Record<string, unknown> | readonly unknown[], key: PropertyKey) {
  const descriptor: TypedPropertyDescriptor<unknown> | undefined = Object.getOwnPropertyDescriptor(input, key);
  return descriptor?.value;
}

function checkChoice(props: BasePropsMap['choice'], values: Record<string, unknown>): ActionResult {
  const options: ReadonlyArray<BasePropsMap['choice']['options'][number]> = props.options;
  const key = props.mode === 'single' ? 'choice' : 'choices';
  if (Reflect.ownKeys(values).length !== 1 || !Object.hasOwn(values, key)) {
    return refuse(`Widget action values must contain only ${key}`);
  }

  const selection = ownValue(values, key);
  if (key === 'choice') {
    if (typeof selection !== 'string' || !options.some(option => option.id === selection)) {
      return refuse('choice must be a declared option ID');
    }
    return { ok: true, values: { choice: selection } };
  }

  if (!Array.isArray(selection)) return refuse('choices must be an array of option IDs');
  const min = props.min ?? 1;
  const max = props.max ?? options.length;
  if (selection.length < min || selection.length > max) {
    return refuse(`choices must contain between ${min} and ${max} option IDs`);
  }

  const choices: string[] = [];
  let previous = -1;
  for (let index = 0; index < selection.length; index++) {
    const id = ownValue(selection, index);
    const position = options.findIndex(option => option.id === id);
    if (typeof id !== 'string' || position < 0) return refuse('Each choice must be a declared option ID');
    if (position <= previous) return refuse('choices must be unique and follow the widget option order');
    choices.push(id);
    previous = position;
  }
  if (Reflect.ownKeys(selection).length !== selection.length + 1) {
    return refuse('choices must contain only option IDs');
  }
  return { ok: true, values: { choices } };
}

type SelectOption = Extract<FormField, { type: 'select' }>['options'][number];

function checkForm(props: BasePropsMap['form'], values: Record<string, unknown>): ActionResult {
  const fields: readonly FormField[] = props.fields;
  const entries: [string, string | boolean][] = [];
  for (const field of fields) {
    if (field.type !== 'toggle' && field.type !== 'select') return refuse('Widget form has an unsupported field type');
    if (!Object.hasOwn(values, field.id)) {
      if (field.type === 'toggle' || field.required) return refuse(`Form field ${JSON.stringify(field.id)} is required`);
      continue;
    }

    const value = ownValue(values, field.id);
    if (field.type === 'toggle') {
      if (typeof value !== 'boolean') return refuse(`Form field ${JSON.stringify(field.id)} must be a boolean`);
    } else if (typeof value !== 'string' || !field.options.some((option: SelectOption) => option.value === value)) {
      return refuse(`Form field ${JSON.stringify(field.id)} must be a declared option value`);
    }
    entries.push([field.id, value]);
  }
  if (entries.length !== Reflect.ownKeys(values).length) return refuse('Form values must contain only declared fields');

  // fromEntries creates own data properties for field IDs such as __proto__.
  return { ok: true, values: Object.fromEntries(entries) };
}

type InteractiveWidget = Extract<ActionWidget, { component: 'choice' | 'form' | 'confirm_action' }>;

/** Projects a successful check with the same widget. Quoting keeps labels and IDs on their own lines. */
export function widgetActionText(widget: ActionWidget, values: ActionValues): string {
  // A successful check picks an interactive component and its matching value shape.
  const { component, props } = widget as InteractiveWidget;
  const spec = component === 'confirm_action' ? props.action : props.submit;
  const quote = JSON.stringify;
  const labelAndId = (label: string, id: string) => `${quote(label)} (${quote(id)})`;
  const lines = [`Widget action ${labelAndId(spec.label, spec.actionId)}`];

  if (component === 'confirm_action') {
    lines.push(`Confirmed: ${quote(props.description)}`);
  } else if (component === 'choice') {
    const ids = props.mode === 'single' ? [(values as { choice: string }).choice] : (values as { choices: string[] }).choices;
    lines.push(`Prompt: ${quote(props.prompt)}`);
    for (const option of props.options) {
      if (ids.includes(option.id)) lines.push(`Selected ${labelAndId(option.label, option.id)}`);
    }
  } else {
    const submitted = values as Record<string, string | boolean>;
    for (const field of props.fields) {
      if (!Object.hasOwn(submitted, field.id)) continue;
      const value = submitted[field.id];
      const heading = labelAndId(field.label, field.id);
      if (field.type === 'toggle') {
        lines.push(`${heading}: ${value}`);
      } else {
        const option = field.options.find((candidate: SelectOption) => candidate.value === value)!;
        lines.push(`${heading}: ${labelAndId(option.label, option.value)}`);
      }
    }
  }
  return lines.join('\n');
}

/** Checks a new submission against the already validated props of the current widget (ADR-053 D7.5, step 3). */
export function checkWidgetAction({ component, props }: ActionWidget, action: string, values: unknown): ActionResult {
  if (component !== 'choice' && component !== 'form' && component !== 'confirm_action') {
    return refuse('This widget component has no action');
  }
  const spec = component === 'confirm_action' ? props.action : props.submit;
  if (action !== spec.actionId) return refuse('Action does not match the action ID declared by this widget');
  if (!isPlainObject(values)) return refuse('Widget action values must be an object');

  if (component === 'choice') return checkChoice(props, values);
  if (component === 'form') return checkForm(props, values);
  if (Reflect.ownKeys(values).length !== 0) return refuse('Confirmation action values must be an empty object');
  return { ok: true, values: {} };
}
