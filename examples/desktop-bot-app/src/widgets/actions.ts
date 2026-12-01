import { isPlainObject, type BasePropsMap, type FormField } from './spec.ts';
import type { HostItem } from './types.ts';

// Pick from each member so the component still narrows its props.
type ActionWidget<T extends HostItem = HostItem> = T extends HostItem ? Pick<T, 'component' | 'props'> : never;
type ActionValues = { choice: string } | { choices: string[] } | Record<string, string | boolean>;
type ActionFailure = { ok: false; message: string };
type ActionResult = { ok: true; values: ActionValues } | ActionFailure;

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
  for (const key of Reflect.ownKeys(values)) {
    const field = fields.find(field => field.id === key);
    if (!field) return refuse('Form values must contain only declared fields');

    const value = ownValue(values, key);
    if (field.type === 'toggle') {
      if (typeof value !== 'boolean') return refuse(`Form field ${JSON.stringify(field.id)} must be a boolean`);
    } else if (typeof value !== 'string' || !field.options.some((option: SelectOption) => option.value === value)) {
      return refuse(`Form field ${JSON.stringify(field.id)} must be a declared option value`);
    }
    entries.push([field.id, value]);
  }

  for (const field of fields) {
    if ((field.type === 'toggle' || field.required) && !Object.hasOwn(values, field.id)) {
      return refuse(`Form field ${JSON.stringify(field.id)} is required`);
    }
  }

  // fromEntries creates own data properties for field IDs such as __proto__.
  return { ok: true, values: Object.fromEntries(entries) };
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
