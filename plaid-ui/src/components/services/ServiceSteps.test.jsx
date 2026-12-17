import { describe, it, expect, vi } from 'vitest';
import { renderComponent } from '../../test/renderComponent.jsx';
import { ServiceSteps } from './ServiceSteps.jsx';

// The steps of a run of several, one line each (Auto-analyze, Speech-to-text):
// ids under the caller's prefix, a step that cannot run says why in its
// method's place, one step's Options open at a time, a required option not
// set said under its step while closed, and `overwrite` a switch of its own
// only for a step that says what it replaces.

const OVERWRITE = { key: 'overwrite', label: 'Overwrite', type: 'boolean', default: false };
const LANGUAGE = { key: 'language', label: 'Language', type: 'string', default: '' };

const spot = (schema, errors = {}) => ({
  options: [{ value: 'service:x', label: 'Model X' }],
  selection: 'service:x',
  choose: () => {},
  service: null,
  builtin: null,
  params: {
    schema,
    values: {},
    errors,
    setParam: vi.fn(),
    isDirty: false,
    reset: () => {},
    disarm: () => {},
  },
  fields: null,
});

const lines = (over = {}) => [
  {
    stepKey: 'one',
    label: 'First',
    on: true,
    spot: spot([OVERWRITE, LANGUAGE]),
    help: 'Does the first thing.',
    replace: 'Replace what a person made',
    replaces: 'Replaces what a person made.',
  },
  {
    stepKey: 'two',
    label: 'Second',
    on: true,
    spot: spot([OVERWRITE]),
    help: 'Does the second thing.',
  },
  { stepKey: 'three', label: 'Third', on: false, disabled: true, unavailable: 'Not here.' },
  ...(over.extra ?? []),
];

const optionsOf = (container, name) =>
  [...container.querySelector(`[aria-label="${name}"]`).querySelectorAll('button')].find(
    (b) => b.textContent.trim() === 'Options',
  );

describe('ServiceSteps', () => {
  it('draws each step under the prefix, and a step that cannot run says why', async () => {
    const onToggle = vi.fn();
    const view = await renderComponent(
      <ServiceSteps lines={lines()} onToggle={onToggle} idPrefix="demo" />,
    );
    const box = view.container.querySelector('#demo-step-three');
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(false);
    expect(view.container.querySelector('[aria-label="Third"]').textContent).toContain('Not here.');
    expect(view.container.querySelector('[aria-label="First"]').textContent).toContain('Model X');
    await view.step(() => view.container.querySelector('#demo-step-one').click());
    expect(onToggle).toHaveBeenCalledWith('one', false);
    await view.unmount();
  });

  it('a step with a note says it under its line and keeps its method picker usable', async () => {
    const view = await renderComponent(
      <ServiceSteps
        lines={[
          {
            stepKey: 'four',
            label: 'Fourth',
            on: false,
            disabled: true,
            spot: {
              ...spot([]),
              options: [
                { value: 'service:x', label: 'Model X' },
                { value: 'service:y', label: 'Model Y' },
              ],
            },
            note: 'Needs another step.',
            help: 'Does the fourth thing.',
          },
        ]}
        onToggle={() => {}}
        idPrefix="demo"
      />,
    );
    const group = view.container.querySelector('[aria-label="Fourth"]');
    expect(group.textContent).toContain('Needs another step.');
    expect(group.textContent).toContain('Model X');
    expect(view.container.querySelector('#demo-step-four').disabled).toBe(true);
    const picker = group.querySelector('[aria-label="Method"]');
    expect(picker).not.toBe(null);
    expect(picker.disabled).toBe(false);
    // Usable, so not drawn dimmed.
    expect(picker.closest('.min-w-0').className).not.toContain('opacity-60');
    await view.unmount();
  });

  it('opens one step’s options at a time, none to begin with', async () => {
    const view = await renderComponent(
      <ServiceSteps lines={lines()} onToggle={() => {}} idPrefix="demo" />,
    );
    expect(view.container.querySelector('#demo-options-one')).toBe(null);
    await view.step(() => optionsOf(view.container, 'First').click());
    expect(view.container.querySelector('#demo-options-one')).not.toBe(null);
    await view.step(() => optionsOf(view.container, 'Second').click());
    expect(view.container.querySelector('#demo-options-one')).toBe(null);
    expect(view.container.querySelector('#demo-options-two')).not.toBe(null);
    await view.unmount();
  });

  it('draws overwrite as a replace switch only for a step that names what it replaces', async () => {
    const view = await renderComponent(
      <ServiceSteps lines={lines()} onToggle={() => {}} idPrefix="demo" />,
    );
    await view.step(() => optionsOf(view.container, 'First').click());
    expect(view.container.querySelector('#demo-one-overwrite')).not.toBe(null);
    expect(view.container.textContent).toContain('Replace what a person made');
    await view.step(() => optionsOf(view.container, 'Second').click());
    // The method's own option, under the method's own label.
    const second = view.container.querySelector('[aria-label="Second"]').textContent;
    expect(second).toContain('Overwrite');
    expect(second).not.toContain('Replace what a person made');
    await view.unmount();
  });

  it('says a required option not set under its step while Options is closed', async () => {
    const extra = [
      {
        stepKey: 'four',
        label: 'Fourth',
        on: true,
        spot: spot([LANGUAGE], { language: 'Language is required.' }),
        help: 'Does the fourth thing.',
      },
    ];
    const view = await renderComponent(
      <ServiceSteps lines={lines({ extra })} onToggle={() => {}} idPrefix="demo" />,
    );
    const fourth = () => view.container.querySelector('[aria-label="Fourth"]');
    expect(fourth().textContent).toContain('Language is required.');
    await view.unmount();
  });

  it('turns a step’s one-run opt-ins off when its line gains a method after it was shown', async () => {
    const held = { stepKey: 'five', label: 'Fifth', on: true, unavailable: 'By the same method.' };
    const freed = spot([OVERWRITE]);
    freed.params.disarm = vi.fn();
    const view = await renderComponent(
      <ServiceSteps lines={[held]} onToggle={() => {}} idPrefix="demo" />,
    );
    await view.rerender(
      <ServiceSteps
        lines={[{ ...held, unavailable: null, spot: freed }]}
        onToggle={() => {}}
        idPrefix="demo"
      />,
    );
    expect(freed.params.disarm).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});
