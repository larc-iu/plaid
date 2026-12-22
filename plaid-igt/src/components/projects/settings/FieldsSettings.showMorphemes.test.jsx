import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';

// "Enable morphemes", a switch under the Annotation fields table: read off
// the morpheme layer, saved there at once, put back when refused, held on
// while the project has a morpheme field, and not drawn for a project with no
// morpheme layer or in the setup wizard.

vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  humanizeError: (e) => String(e),
}));

const { notifyError } = await import('@/utils/feedback');
const { FieldsSettings } = await import('./FieldsSettings.jsx');
const { FieldsManager } = await import('./FieldsManager.jsx');

const role = (r) => ({ plaid: { role: r } });
const morphField = { id: 'gloss', name: 'Gloss', config: { igt: { scope: 'Morpheme' } } };
const project = ({ morpheme = true, morphConfig = {}, morphFields = [] } = {}) => ({
  id: 'p1',
  config: {},
  vocabs: [],
  textLayers: [
    {
      id: 'text',
      config: role('baseline'),
      tokenLayers: [
        { id: 'sent', config: role('sentence'), spanLayers: [] },
        {
          id: 'word',
          config: role('word'),
          spanLayers: [{ id: 'pos', name: 'POS', config: { igt: { scope: 'Word' } } }],
        },
        ...(morpheme
          ? [
              {
                id: 'morph',
                config: { ...role('morpheme'), ...morphConfig },
                spanLayers: morphFields,
              },
            ]
          : []),
      ],
    },
  ],
});

const fakeClient = ({ refuse = false } = {}) => {
  const writes = [];
  return {
    writes,
    projects: { get: async () => project() },
    tokenLayers: {
      setConfig: async (...a) => {
        writes.push(a);
        if (refuse) throw Object.assign(new Error('HTTP 409 Changed elsewhere'), { status: 409 });
      },
    },
    withOperation: async (_label, fn) => fn(),
    batched: async () => [],
    query: async () => ({ results: [[0]] }),
  };
};

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

// The switch, found by the label that names it.
const toggle = (c = document.body) => {
  const label = all(c, 'label').find((l) => l.textContent === 'Enable morphemes');
  return label ? document.getElementById(label.htmlFor) : undefined;
};
const isOn = (el) => el.getAttribute('aria-checked') === 'true';

afterEach(() => vi.clearAllMocks());

describe('Settings > Fields > Enable morphemes', () => {
  it('is a switch, on by default, under the fields table', async () => {
    const view = await renderComponent(
      <FieldsSettings project={project()} projectId="p1" client={fakeClient()} />,
    );
    await view.step(async () => {});
    const box = toggle();
    expect(box.getAttribute('role')).toBe('switch');
    expect(isOn(box)).toBe(true);
    expect(box.disabled).toBe(false);
    expect(document.body.textContent).not.toContain('already made');
    // Between the table and Add field.
    const table = document.querySelector('table');
    const addField = all(document.body, 'p').find((p) => p.textContent === 'Add field');
    const follows = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(table, box)).toBe(true);
    expect(follows(box, addField)).toBe(true);
    await view.unmount();
  });

  it('shows what the morpheme layer says', async () => {
    const view = await renderComponent(
      <FieldsSettings
        project={project({ morphConfig: { igt: { showInAnalyze: false } } })}
        projectId="p1"
        client={fakeClient()}
      />,
    );
    await view.step(async () => {});
    expect(isOn(toggle())).toBe(false);
    await view.unmount();
  });

  it('is held on, with the reason, while the project has a morpheme field', async () => {
    const client = fakeClient();
    const view = await renderComponent(
      <FieldsSettings
        project={project({
          morphConfig: { igt: { showInAnalyze: false } },
          morphFields: [morphField],
        })}
        projectId="p1"
        client={client}
      />,
    );
    await view.step(async () => {});
    const box = toggle();
    expect(isOn(box)).toBe(true);
    expect(box.disabled).toBe(true);
    expect(box.title).toBe('The project has morpheme fields');
    await view.step(async () => {
      box.click();
      await settle();
    });
    expect(client.writes).toEqual([]);
    await view.unmount();
  });

  it('is not drawn for a project with no morpheme layer', async () => {
    const view = await renderComponent(
      <FieldsSettings
        project={project({ morpheme: false })}
        projectId="p1"
        client={fakeClient()}
      />,
    );
    await view.step(async () => {});
    expect(document.body.textContent).toContain('Annotation fields');
    expect(toggle()).toBeUndefined();
    await view.unmount();
  });

  it('saves a change at once on the morpheme layer, over what the page read', async () => {
    const client = fakeClient();
    const onProjectUpdate = vi.fn();
    const view = await renderComponent(
      <FieldsSettings
        project={project()}
        projectId="p1"
        client={client}
        onProjectUpdate={onProjectUpdate}
      />,
    );
    await view.step(async () => {});
    await view.step(async () => {
      toggle().click();
      await settle();
    });
    expect(client.writes).toEqual([
      [
        'morph',
        'igt',
        'showInAnalyze',
        false,
        'Turn off “Enable morphemes”',
        { expected: undefined },
      ],
    ]);
    expect(onProjectUpdate).toHaveBeenCalled();
    await view.unmount();
  });

  it('puts the box back and says so when the save is refused', async () => {
    const client = fakeClient({ refuse: true });
    const view = await renderComponent(
      <FieldsSettings project={project()} projectId="p1" client={client} />,
    );
    await view.step(async () => {});
    await view.step(async () => {
      toggle().click();
      await settle();
    });
    expect(client.writes).toHaveLength(1);
    expect(isOn(toggle())).toBe(true);
    expect(notifyError).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it('shows the change at once, before the save lands', async () => {
    let land;
    const onShowMorphemesChange = vi.fn(
      () =>
        new Promise((resolve) => {
          land = resolve;
        }),
    );
    const view = await renderComponent(
      <FieldsManager
        initialData={{ fields: [{ name: 'POS', scope: 'Word', isCustom: false }] }}
        onSaveChanges={vi.fn(async () => {})}
        projectId="p1"
        showMorphemes
        onShowMorphemesChange={onShowMorphemesChange}
      />,
    );
    await view.step(async () => toggle(view.container).click());
    expect(onShowMorphemesChange).toHaveBeenCalledWith(false);
    expect(isOn(toggle(view.container))).toBe(false);
    await view.step(async () => land());
    await view.unmount();
  });

  // REV-MORPH NOTE-5: the last morpheme field held the switch on. With the
  // stored value off, its delete confirm says Analyze will hide morphemes.
  it('says so when deleting the last morpheme field while the switch is off', async () => {
    const mountWith = async ({ showMorphemes, fields }) => {
      const view = await renderComponent(
        <FieldsManager
          initialData={{ fields }}
          onSaveChanges={vi.fn(async () => {})}
          projectId="p1"
          showMorphemes={showMorphemes}
          onShowMorphemesChange={vi.fn(async () => {})}
          onCountFieldUsage={async () => 0}
        />,
      );
      await view.step(async () => {});
      const remove = all(view.container, 'button').find(
        (b) => b.getAttribute('aria-label') === 'Remove Morpheme Gloss',
      );
      await view.step(async () => {
        remove.click();
        await settle();
      });
      return view;
    };
    const clause = 'Enable morphemes is off, so Analyze will no longer show morphemes.';
    const gloss = { name: 'Gloss', scope: 'Morpheme', isCustom: true };
    const pos = { name: 'POS', scope: 'Word', isCustom: false };

    let view = await mountWith({ showMorphemes: false, fields: [pos, gloss] });
    expect(document.body.textContent).toContain('Delete field “Gloss”?');
    expect(document.body.textContent).toContain(clause);
    await view.unmount();

    // Another morpheme field still holds the switch on.
    const lemma = { name: 'Lemma', scope: 'Morpheme', isCustom: true };
    view = await mountWith({ showMorphemes: false, fields: [pos, gloss, lemma] });
    expect(document.body.textContent).toContain('Delete field “Gloss”?');
    expect(document.body.textContent).not.toContain(clause);
    await view.unmount();

    // The switch is on, so nothing is hidden.
    view = await mountWith({ showMorphemes: true, fields: [pos, gloss] });
    expect(document.body.textContent).toContain('Delete field “Gloss”?');
    expect(document.body.textContent).not.toContain(clause);
    await view.unmount();
  });

  it('is not offered in the setup wizard, which has no save for it', async () => {
    const view = await renderComponent(
      <FieldsManager initialData={null} onSaveChanges={vi.fn(async () => {})} projectId="p1" />,
    );
    await view.step(async () => {});
    expect(toggle(view.container)).toBeUndefined();
    await view.unmount();
  });
});
