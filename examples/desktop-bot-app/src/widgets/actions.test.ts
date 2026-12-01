import { describe, expect, it } from 'vitest';
import { checkWidgetAction, widgetActionText, type ActionWidget } from './actions.ts';
import type { ActionSpec, BasePropsMap } from './spec.ts';

const submit: ActionSpec = { actionId: 'submit', label: 'Submit' };
const single: BasePropsMap['choice'] = {
  prompt: 'Pick an option', mode: 'single', submit,
  options: [{ id: 'b', label: 'B' }, { id: 'a', label: 'A' }, { id: 'c', label: 'C' }],
};
const multi: BasePropsMap['choice'] = { ...single, mode: 'multi' };
const form: BasePropsMap['form'] = {
  submit,
  fields: [
    { id: 'enabled', type: 'toggle', label: 'Enabled', default: true },
    { id: 'region', type: 'select', label: 'Region', options: [{ value: 'a', label: 'A' }], required: true, default: 'a' },
    { id: '__proto__', type: 'select', label: 'Mode', options: [{ value: 'b', label: 'B' }], default: 'b' },
    { id: 'constructor', type: 'select', label: 'Category', options: [{ value: 'c', label: 'C' }] },
  ],
};
const confirm: BasePropsMap['confirm_action'] = { description: 'Confirm the change', action: submit };

function expectRefused(result: ReturnType<typeof checkWidgetAction>): void {
  expect(result).toEqual({ ok: false, message: expect.any(String) });
}

describe('widget action text', () => {
  const project = (widget: ActionWidget, values: unknown): string => {
    const checked = checkWidgetAction(widget, submit.actionId, values);
    if (!checked.ok) throw new Error(checked.message);
    return widgetActionText(widget, checked.values);
  };

  it('names the selected single option and quotes embedded line breaks', () => {
    const props = { ...single, prompt: 'Pick\none', options: [{ id: 'a', label: 'An "option"' }] };
    expect(project({ component: 'choice', props }, { choice: 'a' })).toBe([
      'Widget action "Submit" ("submit")', 'Prompt: "Pick\\none"', 'Selected "An \\"option\\"" ("a")',
    ].join('\n'));
  });

  it('names all selected options in widget order', () => {
    expect(project({ component: 'choice', props: multi }, { choices: ['b', 'a'] })).toBe([
      'Widget action "Submit" ("submit")', 'Prompt: "Pick an option"', 'Selected "B" ("b")', 'Selected "A" ("a")',
    ].join('\n'));
  });

  it('names only submitted form fields in spec order', () => {
    const widget = { component: 'form', props: form } as const;
    const expected = [
      'Widget action "Submit" ("submit")', '"Enabled" ("enabled"): false', '"Region" ("region"): "A" ("a")',
      '"Category" ("constructor"): "C" ("c")',
    ].join('\n');
    expect(project(widget, { constructor: 'c', region: 'a', enabled: false })).toBe(expected);
    expect(project(widget, { enabled: false, region: 'a', constructor: 'c' })).toBe(expected);
  });

  it('states that the action description was confirmed', () => {
    expect(project({ component: 'confirm_action', props: confirm }, {}))
      .toBe('Widget action "Submit" ("submit")\nConfirmed: "Confirm the change"');
  });
});

describe('widget actions', () => {
  it('refuses an action on a component with no action', () => {
    expectRefused(checkWidgetAction({ component: 'text', props: { markdown: 'Read this' } }, 'submit', {}));
  });

  it.each([
    { component: 'choice', props: single },
    { component: 'form', props: form },
    { component: 'confirm_action', props: confirm },
  ] as const)('refuses an undeclared action on $component', widget => {
    expectRefused(checkWidgetAction(widget, 'Submit', {}));
  });

  it('refuses values outside the object shape', () => {
    expectRefused(checkWidgetAction({ component: 'confirm_action', props: confirm }, 'submit', []));
  });

  it('accepts an empty confirmation', () => {
    expect(checkWidgetAction({ component: 'confirm_action', props: confirm }, 'submit', {}))
      .toEqual({ ok: true, values: {} });
  });

  it('refuses a confirmation with a member', () => {
    expectRefused(checkWidgetAction({ component: 'confirm_action', props: confirm }, 'submit', { confirmed: true }));
  });
});

describe('choice actions', () => {
  it('accepts a declared single option ID', () => {
    expect(checkWidgetAction({ component: 'choice', props: single }, 'submit', { choice: 'a' }))
      .toEqual({ ok: true, values: { choice: 'a' } });
  });

  it.each([
    { name: 'a missing choice key', values: {} },
    { name: 'an extra key', values: { choice: 'a', other: 'b' } },
    { name: 'an undeclared option ID', values: { choice: 'other' } },
  ])('refuses $name for a single choice', ({ values }) => {
    expectRefused(checkWidgetAction({ component: 'choice', props: single }, 'submit', values));
  });

  it.each([
    { bound: 'minimum', choices: ['a'] },
    { bound: 'maximum', choices: ['b', 'a', 'c'] },
  ])('accepts the default $bound in widget option order', ({ choices }) => {
    const values = { choices };
    expect(checkWidgetAction({ component: 'choice', props: multi }, 'submit', values)).toEqual({ ok: true, values });
  });

  it.each([
    { name: 'single-choice shape', values: { choice: 'b' }, props: multi },
    { name: 'a scalar', values: { choices: 'b' }, props: multi },
    { name: 'fewer than the default minimum', values: { choices: [] }, props: multi },
    { name: 'more than the default maximum', values: { choices: ['b', 'a', 'c', 'other'] }, props: multi },
    { name: 'fewer than the explicit minimum', values: { choices: ['b'] }, props: { ...multi, min: 2 } },
    { name: 'more than the explicit maximum', values: { choices: ['b', 'a'] }, props: { ...multi, max: 1 } },
    { name: 'an undeclared option ID', values: { choices: ['other'] }, props: multi },
    { name: 'a duplicate option', values: { choices: ['b', 'b'] }, props: multi },
    { name: 'options out of order', values: { choices: ['a', 'b'] }, props: multi },
    { name: 'an empty array slot', values: { choices: Array<string>(1) }, props: multi },
    { name: 'an extra array property', values: { choices: Object.assign(['b'], { other: 'a' }) }, props: multi },
  ])('refuses $name for a multi choice', ({ values, props }) => {
    expectRefused(checkWidgetAction({ component: 'choice', props }, 'submit', values));
  });
});

describe('form actions', () => {
  it('refuses an unsupported field kind even when it is omitted', () => {
    const props = { submit, fields: [{ id: 'unsupported', type: 'unknown', label: 'Unsupported' }] } as unknown as BasePropsMap['form'];
    expectRefused(checkWidgetAction({ component: 'form', props }, 'submit', {}));
  });

  it('keeps submitted prototype-named fields as own values', () => {
    const values = { enabled: false, region: 'a', ['__proto__']: 'b', constructor: 'c' };
    const result = checkWidgetAction({ component: 'form', props: form }, 'submit', values);
    expect(result).toEqual({ ok: true, values });
    if (result.ok) {
      expect(Object.hasOwn(result.values, '__proto__')).toBe(true);
      expect(Object.hasOwn(result.values, 'constructor')).toBe(true);
    }
  });

  it('accepts omitted optional selects, including one with a default', () => {
    const values = { enabled: false, region: 'a' };
    expect(checkWidgetAction({ component: 'form', props: form }, 'submit', values)).toEqual({ ok: true, values });
  });

  const invalidForms: { name: string; values: Record<string, unknown> }[] = [
    { name: 'a missing toggle with a default', values: { region: 'a' } },
    { name: 'a non-boolean toggle', values: { enabled: 'true', region: 'a' } },
    { name: 'a missing required select with a default', values: { enabled: false } },
    { name: 'an unlisted select value', values: { enabled: false, region: 'other' } },
    { name: 'an extra key', values: { enabled: false, region: 'a', toString: true } },
  ];
  it.each(invalidForms)('refuses $name in a form', ({ values }) => {
    expectRefused(checkWidgetAction({ component: 'form', props: form }, 'submit', values));
  });
});
