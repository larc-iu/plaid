import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderComponent, all, byText } from '../../test/renderComponent.jsx';
import { hasUnsavedDraft } from '../../hooks/useUnsavedDraft.js';
import { ServiceDefaultsSettings } from './ServiceDefaultsSettings.jsx';

const { toast } = vi.hoisted(() => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));
vi.mock('sonner', () => ({ toast }));

const SPOTS = [
  { key: 'tokenize', label: 'Tokenize', description: 'Splits text.', builtins: [] },
  {
    key: 'analyze',
    label: 'Analyze',
    description: 'Glosses words.',
    builtins: [{ name: 'builtin-a', label: 'Built in' }],
  },
];

const SERVICE = {
  serviceId: 's1',
  serviceName: 'Punkt',
  online: false,
  lastSeenAt: '2026-09-01T00:00:00Z',
  extras: { tasks: ['tokenize'] },
};

const STRAY = {
  serviceId: 's2',
  serviceName: 'Something else',
  online: true,
  extras: { tasks: ['translate'] },
};

// `batched` hands the page a batch whose writes are the client's own
// setConfig, sent when the batch is: each Save is one request.
const makeClient = (over = {}) => {
  const client = {
    projects: {
      get: async () => ({ id: 'p1', config: {} }),
      setConfig: vi.fn(async () => {}),
    },
    messages: {
      discoverServices: async () => [SERVICE, STRAY],
      discardService: vi.fn(async () => {}),
    },
    ...over,
  };
  client.withOperation = async (_label, fn) => fn();
  client.batched = vi.fn(async (fn) => {
    const queued = [];
    await fn({ projects: { setConfig: (...args) => queued.push(args) } });
    for (const args of queued) await client.projects.setConfig(...args);
  });
  return client;
};

const mount = (props = {}) => {
  const client = props.client || makeClient();
  return renderComponent(
    <ServiceDefaultsSettings projectId="p1" spots={SPOTS} {...props} client={client} />,
  ).then((view) => ({ ...view, client }));
};

const radios = (container) => all(container, 'input[type="radio"]');

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('ServiceDefaultsSettings', () => {
  it('offers one card per spot, and says when a spot has nothing at all', async () => {
    const { container, unmount } = await mount();
    expect(container.textContent).toContain('Tokenize');
    expect(container.textContent).toContain('Analyze');
    // Tokenize has Punkt; Analyze has only a built-in, so neither card is empty.
    expect(container.textContent).not.toContain('has connected to this project. Start one');
    await unmount();
  });

  it('says when a service was last seen, and offers to forget it', async () => {
    const { container, unmount } = await mount();
    expect(container.textContent).toContain('offline');
    expect(container.textContent).toContain('last seen');
    expect(container.querySelector('button[aria-label="Forget Punkt"]')).not.toBe(null);
    await unmount();
  });

  it('lists a service no spot claims, so it can still be forgotten', async () => {
    const { container, unmount } = await mount();
    expect(container.textContent).toContain('Other services');
    expect(container.textContent).toContain('Something else');
    await unmount();
  });

  it('writes the chosen default under the app’s own config namespace', async () => {
    const { container, client, step, unmount } = await mount();

    const punkt = radios(container).find((r) => r.id.includes('s1'));
    await step(() => punkt.click());
    await step(async () => {
      byText(container, 'button', 'Save defaults').click();
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(client.projects.setConfig).toHaveBeenCalledWith(
      'p1',
      'igt', // the test run configures the package as plaid-igt
      'serviceDefaults',
      expect.objectContaining({ tokenize: expect.anything() }),
      undefined,
      // What the page read: nothing stored yet.
      { expected: undefined },
    );
    expect(toast.success).toHaveBeenCalled();
    await unmount();
  });

  // A page opened before another maintainer saved wrote its whole copy over
  // that save, and a return to the tab threw an unsaved choice away (V6).
  it('keeps an unsaved choice when the tab comes back', async () => {
    const { container, step, unmount } = await mount();
    const punkt = radios(container).find((r) => r.id.includes('s1'));
    await step(() => punkt.click());
    expect(punkt.checked).toBe(true);
    await step(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(radios(container).find((r) => r.id.includes('s1')).checked).toBe(true);
    await unmount();
  });

  // x-two-tabs-r6#1: whether to keep a choice was decided when the read
  // started, so one made while it was out was put back.
  it('keeps a choice made while the page is reading again', async () => {
    let answer = Promise.resolve();
    const client = makeClient({
      projects: {
        get: async () => {
          await answer;
          return { id: 'p1', config: {} };
        },
        setConfig: vi.fn(async () => {}),
      },
    });
    const { container, step, unmount } = await mount({ client });
    let release;
    answer = new Promise((r) => (release = r));
    await step(() => document.dispatchEvent(new Event('visibilitychange')));
    const punkt = () => radios(container).find((r) => r.id.includes('s1'));
    await step(() => punkt().click());
    await step(async () => {
      release();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(punkt().checked).toBe(true);
    expect(byText(container, 'button', 'Save defaults').disabled).toBe(false);
    await unmount();
  });

  // ui-shared-r5#2
  it('asks before a change is left behind, and not once it is saved', async () => {
    const { container, step, unmount } = await mount();
    expect(hasUnsavedDraft()).toBe(null);
    await step(() =>
      radios(container)
        .find((r) => r.id.includes('s1'))
        .click(),
    );
    expect(hasUnsavedDraft()).not.toBe(null);
    await step(async () => {
      byText(container, 'button', 'Save defaults').click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(hasUnsavedDraft()).toBe(null);
    await unmount();
  });

  it('is not changed at rest by a stored threshold between two percentages', async () => {
    const get = async () => ({
      id: 'p1',
      config: { plaid: { confidence: { threshold: 0.375 } } },
    });
    const client = makeClient({ projects: { get, setConfig: vi.fn() } });
    const { container, unmount } = await mount({ client, showConfidence: true });
    expect(container.querySelector('#confidence-threshold').value).toBe('38');
    expect(hasUnsavedDraft()).toBe(null);
    await unmount();
  });

  // igt-services-jobs-r3#2
  it('lists a service of a task with no default to choose under that task', async () => {
    const { container, unmount } = await mount({
      spotsWithoutDefault: [{ key: 'translate', label: 'Translation', description: 'Each runs.' }],
    });
    expect(container.textContent).toContain('Each runs.');
    expect(container.textContent).toContain('Something else');
    expect(container.textContent).not.toContain('not used by any task here');
    await unmount();
  });

  it('reads the settings again when someone else saved them since', async () => {
    const stored = { analyze: { builtin: 'builtin-a' } };
    const get = vi.fn(async () => ({ id: 'p1', config: { igt: { serviceDefaults: stored } } }));
    const setConfig = vi.fn(async () => {
      throw Object.assign(new Error('HTTP 409 changed'), { status: 409 });
    });
    const client = makeClient({
      projects: { get, setConfig },
    });
    const { container, step, unmount } = await mount({ client });
    const punkt = radios(container).find((r) => r.id.includes('s1'));
    await step(() => punkt.click());
    await step(async () => {
      byText(container, 'button', 'Save defaults').click();
      for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    });
    expect(setConfig.mock.calls[0][5]).toEqual({ expected: stored });
    expect(toast.error).toHaveBeenCalled();
    expect(get).toHaveBeenCalledTimes(2);
    await unmount();
  });

  it('offers the threshold only where the app asks for it', async () => {
    const { container, unmount } = await mount();
    expect(container.querySelector('#confidence-threshold')).toBe(null);
    await unmount();
  });

  it('counts typing the stored threshold back as no change', async () => {
    const { container, step, unmount } = await mount({ showConfidence: true });
    const field = container.querySelector('#confidence-threshold');
    const type = (value) =>
      step(() => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        set.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await type('60');
    await type('50');
    expect(byText(container, 'button', 'Save defaults').disabled).toBe(true);
    await unmount();
  });

  it('shows the project threshold and saves a new one under plaid', async () => {
    const get = vi.fn(async () => ({
      id: 'p1',
      config: { plaid: { confidence: { threshold: 0.4 } } },
    }));
    const client = makeClient({ projects: { get, setConfig: vi.fn(async () => {}) } });
    const { container, step, unmount } = await mount({ client, showConfidence: true });
    const field = container.querySelector('#confidence-threshold');
    expect(field.value).toBe('40');
    const type = (value) =>
      step(() => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        set.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    await type('120');
    expect(container.textContent).toContain('Enter a whole number from 0 to 100.');
    expect(byText(container, 'button', 'Save defaults').disabled).toBe(true);
    await type('65');
    await step(async () => {
      byText(container, 'button', 'Save defaults').click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(client.projects.setConfig).toHaveBeenCalledTimes(1);
    expect(client.projects.setConfig).toHaveBeenCalledWith(
      'p1',
      'plaid',
      'confidence',
      { threshold: 0.65 },
      undefined,
      { expected: { threshold: 0.4 } },
    );
    await unmount();
  });

  // Two writes, the defaults and the threshold: a refusal of the second said
  // the Save failed though the first had landed. One batch lands both or
  // neither.
  it('sends the defaults and the threshold as one request, and writes neither when it is refused', async () => {
    const client = makeClient();
    const sent = [];
    client.batched = vi.fn(async (fn) => {
      const queued = [];
      await fn({ projects: { setConfig: (...args) => queued.push(args) } });
      sent.push(queued.map((args) => args[2]));
      throw Object.assign(new Error('HTTP 409 changed'), { status: 409 });
    });
    const { container, step, unmount } = await mount({ client, showConfidence: true });
    const punkt = radios(container).find((r) => r.id.includes('s1'));
    await step(() => punkt.click());
    const field = container.querySelector('#confidence-threshold');
    await step(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(field, '65');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await step(async () => {
      byText(container, 'button', 'Save defaults').click();
      for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    });
    expect(sent).toEqual([['serviceDefaults', 'confidence']]);
    expect(client.projects.setConfig).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalled();
    await unmount();
  });

  it('offers nothing to change to a reader', async () => {
    const { container, unmount } = await mount({ canManage: false });
    expect(container.textContent).toContain('Read-only');
    expect(radios(container).every((r) => r.disabled)).toBe(true);
    expect(byText(container, 'button', 'Save defaults')).toBe(null);
    expect(container.querySelector('button[aria-label="Forget Punkt"]')).toBe(null);
    await unmount();
  });

  it('forgets a service and reads the registry again', async () => {
    const { container, client, step, unmount } = await mount();

    await step(async () => {
      container.querySelector('button[aria-label="Forget Punkt"]').click();
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(client.messages.discardService).toHaveBeenCalledWith('p1', 's1');
    await unmount();
  });

  it('describes a failed read rather than showing an empty registry', async () => {
    const client = makeClient({
      projects: {
        get: async () => {
          throw Object.assign(new Error('HTTP 503 at http://localhost:8085/api/v1'), {
            status: 503,
          });
        },
        setConfig: vi.fn(),
      },
    });
    const { unmount } = await mount({ client });

    expect(toast.error).toHaveBeenCalledWith('Failed to load the services', {
      description: 'Failed to reach the server. Check your connection and try again.',
    });
    await unmount();
  });
});

describe('ServiceDefaultsSettings, a field parameter', () => {
  it('shows the field holding its role, as the run dialog fills it, never the schema default', async () => {
    const analyzer = {
      serviceId: 's3',
      serviceName: 'Glosser',
      online: true,
      extras: {
        tasks: ['analyze'],
        parameters: [
          {
            key: 'gloss_field',
            label: 'Gloss field',
            type: 'field',
            scope: 'Morpheme',
            role: 'gloss',
            default: 'Gloss',
          },
        ],
      },
    };
    const client = makeClient({
      messages: { discoverServices: async () => [analyzer], discardService: vi.fn() },
    });
    const { container, step, unmount } = await mount({
      client,
      fieldsOf: () => ({ Morpheme: ['Gloss', 'Meaning'] }),
      fieldRolesOf: () => ({ Morpheme: { Meaning: 'gloss' } }),
      fieldIdsOf: () => ({ Morpheme: { Gloss: 'id-gloss', Meaning: 'id-meaning' } }),
    });
    const glosser = radios(container).find((r) => r.id.includes('s3'));
    await step(() => glosser.click());
    const trigger = container.querySelector('[role="combobox"]');
    expect(trigger?.textContent).toContain('Meaning');
    await unmount();
  });

  it("shows the task's stored default fields with no service chosen, and keeps them when one is", async () => {
    const analyzer = (id) => ({
      serviceId: id,
      serviceName: id,
      online: true,
      extras: {
        tasks: ['analyze'],
        parameters: [
          {
            key: 'gloss_field',
            label: 'Gloss field',
            type: 'field',
            scope: 'Morpheme',
            role: 'gloss',
          },
        ],
      },
    });
    const stored = { analyze: { fieldParams: { gloss_field: 'id-glosa' } } };
    const client = makeClient({
      projects: {
        get: async () => ({ id: 'p1', config: { igt: { serviceDefaults: stored } } }),
        setConfig: vi.fn(async () => {}),
      },
      messages: {
        discoverServices: async () => [analyzer('s4'), analyzer('s5')],
        discardService: vi.fn(),
      },
    });
    const { container, step, unmount } = await mount({
      client,
      fieldsOf: () => ({ Morpheme: ['Gloss', 'Glosa'] }),
      fieldRolesOf: () => ({ Morpheme: { Gloss: 'gloss' } }),
      fieldIdsOf: () => ({ Morpheme: { Gloss: 'id-gloss', Glosa: 'id-glosa' } }),
    });
    expect(container.textContent).toContain('Default fields');
    expect(container.querySelector('[role="combobox"]')?.textContent).toContain('Glosa');
    const s4 = radios(container).find((r) => r.id.includes('s4'));
    await step(() => s4.click());
    await step(async () => {
      byText(container, 'button', 'Save defaults').click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(client.projects.setConfig).toHaveBeenCalledWith(
      'p1',
      'igt',
      'serviceDefaults',
      {
        analyze: {
          service: { serviceId: 's4' },
          params: {},
          fieldParams: { gloss_field: 'id-glosa' },
        },
      },
      undefined,
      expect.anything(),
    );
    await unmount();
  });

  it('saves a service option without a field named in its params', async () => {
    const svc = {
      serviceId: 's7',
      serviceName: 's7',
      online: true,
      extras: {
        tasks: ['analyze'],
        parameters: [
          { key: 'language', label: 'Language', type: 'string', default: '' },
          {
            key: 'gloss_field',
            label: 'Gloss field',
            type: 'field',
            scope: 'Morpheme',
            role: 'gloss',
          },
        ],
      },
    };
    const stored = {
      analyze: { service: { serviceId: 's7' }, params: { language: 'tr', gloss_field: 'Gloss' } },
    };
    const client = makeClient({
      projects: {
        get: async () => ({ id: 'p1', config: { igt: { serviceDefaults: stored } } }),
        setConfig: vi.fn(async () => {}),
      },
      messages: { discoverServices: async () => [svc], discardService: vi.fn() },
    });
    const { container, step, unmount } = await mount({
      client,
      fieldsOf: () => ({ Morpheme: ['Gloss'] }),
      fieldIdsOf: () => ({ Morpheme: { Gloss: 'id-gloss' } }),
    });
    const input = [...container.querySelectorAll('input')].find((i) => i.value === 'tr');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    await step(() => {
      setter.call(input, 'az');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await step(async () => {
      byText(container, 'button', 'Save defaults').click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(client.projects.setConfig).toHaveBeenCalledWith(
      'p1',
      'igt',
      'serviceDefaults',
      { analyze: { service: { serviceId: 's7' }, params: { language: 'az' } } },
      undefined,
      expect.anything(),
    );
    await unmount();
  });

  it('shows no Default fields where the app cannot store them', async () => {
    const svc = {
      serviceId: 's8',
      serviceName: 's8',
      online: true,
      extras: {
        tasks: ['analyze'],
        parameters: [
          { key: 'gloss_field', label: 'Gloss field', type: 'field', scope: 'Morpheme' },
        ],
      },
    };
    const client = makeClient({
      messages: { discoverServices: async () => [svc], discardService: vi.fn() },
    });
    const { container, unmount } = await mount({
      client,
      fieldsOf: () => ({ Morpheme: ['Gloss'] }),
    });
    expect(container.textContent).not.toContain('Default fields');
    await unmount();
  });
});
