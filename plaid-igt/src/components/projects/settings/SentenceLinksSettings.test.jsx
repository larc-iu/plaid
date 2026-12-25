import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { fakeClient, refusal } from '../../../../../plaid-client-js/src/testing.js';
import { buildRawDoc } from '@/domain/test-helpers.js';
import { DEFAULT_LINK_LABELS } from '@/domain/sentenceLinks';

// Settings → Annotation → Sentence links: the labels a link between two
// sentences may take. A project made before sentence links shows the default
// list and writes nothing until a maintainer presses Set up. Each change is
// one batch: the list and the rule that holds the links to it.

const notifyError = vi.fn();
vi.mock('@/utils/feedback', () => ({
  notifySuccess: vi.fn(),
  notifyError: (...args) => notifyError(...args),
  notifyInfo: vi.fn(),
  humanizeError: (e) => String(e),
}));
const { SentenceLinksSettings } = await import('./SentenceLinksSettings.jsx');

beforeEach(() => notifyError.mockReset());

// A project read: buildRawDoc's layers are the shape a project read gives.
const projectWith = (links) => {
  const doc = buildRawDoc({ links });
  return { id: 'proj-1', config: {}, textLayers: doc.textLayers };
};

const open = async (project, answer) => {
  const client = fakeClient({ answer });
  const onProjectUpdate = vi.fn();
  const view = await renderComponent(
    <SentenceLinksSettings
      project={project}
      projectId="proj-1"
      client={client}
      onProjectUpdate={onProjectUpdate}
    />,
  );
  return { client, view, onProjectUpdate };
};

const rows = (c) => [...c.querySelectorAll('[data-link-label]')].map((r) => r.dataset.linkLabel);
const button = (c, text) =>
  [...c.querySelectorAll('button')].find((b) => b.textContent.includes(text));
const writes = (client) =>
  client.calls.filter((c) => !['beginOperation', 'batch.submit'].includes(c.kind));
const type = (input, value) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('a project made before sentence links', () => {
  it('shows the default labels, writes nothing on its own, and makes the layers with its first change', async () => {
    const { client, view } = await open(projectWith(undefined));
    expect(rows(view.container)).toEqual([...DEFAULT_LINK_LABELS]);
    expect(writes(client)).toEqual([]);
    expect(view.container.textContent).not.toMatch(/set up/i);
    await view.step(() => type(view.container.querySelector('input'), 'echo of'));
    await view.step(() => button(view.container, 'Add label').click());
    expect(writes(client).map((c) => c.kind)).toEqual([
      'spanLayers.create',
      'spanLayers.setConfig',
      'spanLayers.setConstraints',
      'relationLayers.create',
      'relationLayers.setConfig',
      'relationLayers.setConfig',
      'relationLayers.setConstraints',
    ]);
    expect(writes(client)[0].args[0]).toBe('sentL');
    expect(writes(client)[5].args[3]).toEqual([...DEFAULT_LINK_LABELS, 'echo of']);
    expect(client.calls.filter((c) => c.kind === 'batch.submit')).toHaveLength(1);
  });
});

describe('a project with sentence links', () => {
  const labels = ['ungrammatical form of', 'paraphrase of'];
  const project = () => projectWith({ labels });

  it('adds a label, saving the list and its rule in one batch over what it read', async () => {
    const { client, view, onProjectUpdate } = await open(project());
    expect(rows(view.container)).toEqual(labels);
    const input = view.container.querySelector('input');
    await view.step(() => type(input, 'response to'));
    await view.step(() => button(view.container, 'Add label').click());
    const [config, rules] = writes(client);
    expect(config.kind).toBe('relationLayers.setConfig');
    expect(config.args.slice(0, 4)).toEqual([
      'links-1',
      'igt',
      'labels',
      [...labels, 'response to'],
    ]);
    expect(config.args[5]).toEqual({ expected: labels });
    expect(rules.kind).toBe('relationLayers.setConstraints');
    expect(rules.args[2]).toEqual([{ type: 'value-set', values: [...labels, 'response to'] }]);
    expect(client.calls.filter((c) => c.kind === 'batch.submit')).toHaveLength(1);
    expect(onProjectUpdate).toHaveBeenCalled();
  });

  it('adds labels typed one after another, each while the one before is being saved', async () => {
    let stored = labels;
    const client = fakeClient({
      answer: ({ kind, args }) => {
        if (kind === 'relationLayers.setConfig') stored = args[3];
        return undefined;
      },
    });
    const Page = () => {
      const [read, setRead] = useState(labels);
      return (
        <SentenceLinksSettings
          project={projectWith({ labels: read })}
          projectId="proj-1"
          client={client}
          onProjectUpdate={async () => {
            await new Promise((resolve) => setTimeout(resolve, 30));
            setRead(stored);
          }}
        />
      );
    };
    const view = await renderComponent(<Page />);
    const input = view.container.querySelector('input');
    for (const label of ['one', 'two', 'three']) {
      await view.step(() => type(input, input.value + label));
      await view.step(() =>
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
      );
    }
    // Each step draws what came back in it.
    for (let i = 0; i < 8; i++) {
      await view.step(() => new Promise((resolve) => setTimeout(resolve, 40)));
    }
    expect(rows(view.container)).toEqual([...labels, 'one', 'two', 'three']);
    expect(stored).toEqual([...labels, 'one', 'two', 'three']);
    expect(input.value).toBe('');
  });

  it('does not add a label listed already, whatever its case', async () => {
    const { client, view } = await open(project());
    await view.step(() => type(view.container.querySelector('input'), 'Paraphrase Of'));
    expect(button(view.container, 'Add label').disabled).toBe(true);
    expect(view.container.textContent).toContain('This label is listed already.');
    expect(writes(client)).toEqual([]);
  });

  it('moves a label down', async () => {
    const { client, view } = await open(project());
    await view.step(() =>
      view.container.querySelector('[aria-label="Move ungrammatical form of down"]').click(),
    );
    expect(writes(client)[0].args[3]).toEqual(['paraphrase of', 'ungrammatical form of']);
  });

  it('says how many links use a label the server refuses to take away', async () => {
    const { view } = await open(project(), ({ kind }) => {
      if (kind === 'relationLayers.setConstraints') {
        throw refusal(422, {
          error: 'refused',
          violations: [{ constraint: 'value-set', value: 'paraphrase of' }],
          'violation-count': 3,
        });
      }
      return undefined;
    });
    await view.step(() =>
      view.container.querySelector('[aria-label="Remove paraphrase of"]').click(),
    );
    expect(notifyError).toHaveBeenCalledWith('3 links use “paraphrase of”.', 'Labels not saved');
  });
});

describe('renaming a label', () => {
  const labels = ['ungrammatical form of', 'paraphrase of'];
  const project = () => projectWith({ labels });
  // The links the query finds with the old label, each with its document.
  const answer = ({ kind }) =>
    kind === 'query'
      ? {
          results: [
            ['r-1', 'd-1'],
            ['r-2', 'd-2'],
            ['r-3', 'd-1'],
          ],
          truncated: false,
        }
      : undefined;

  it('relabels every link with it, the list and the rule, in one batch and one operation', async () => {
    const { client, view, onProjectUpdate } = await open(project(), answer);
    await view.step(() =>
      view.container.querySelector('[aria-label="Rename “paraphrase of”"]').click(),
    );
    const input = view.container.querySelector('[aria-label="New name for “paraphrase of”"]');
    await view.step(() => type(input, 'restatement of'));
    await view.step(() => button(view.container, 'Rename').click());
    const w = writes(client).filter((c) => c.kind !== 'query');
    expect(w.map((c) => c.kind)).toEqual([
      'relations.bulkUpdate',
      'relations.bulkUpdate',
      'relationLayers.setConfig',
      'relationLayers.setConstraints',
    ]);
    // One write per document, so each one's change names its document.
    expect(w[0].args[0]).toEqual([
      { id: 'r-1', value: 'restatement of' },
      { id: 'r-3', value: 'restatement of' },
    ]);
    expect(w[1].args[0]).toEqual([{ id: 'r-2', value: 'restatement of' }]);
    expect(w[2].args[3]).toEqual(['ungrammatical form of', 'restatement of']);
    expect(w[2].args[5]).toEqual({ expected: labels });
    expect(w[3].args[2]).toEqual([
      { type: 'value-set', values: ['ungrammatical form of', 'restatement of'] },
    ]);
    expect(client.calls.filter((c) => c.kind === 'batch.submit')).toHaveLength(1);
    expect(client.operations.map((o) => o.message)).toEqual(['Rename a sentence link label']);
    expect(onProjectUpdate).toHaveBeenCalled();
  });

  it('refuses a name listed already, plainly, and writes nothing', async () => {
    const { client, view } = await open(project(), answer);
    await view.step(() =>
      view.container.querySelector('[aria-label="Rename “paraphrase of”"]').click(),
    );
    const input = view.container.querySelector('[aria-label="New name for “paraphrase of”"]');
    await view.step(() => type(input, 'Ungrammatical Form Of'));
    await view.step(() => button(view.container, 'Rename').click());
    expect(notifyError).toHaveBeenCalledWith('This label is listed already.', 'Label not renamed');
    expect(writes(client).filter((c) => c.kind !== 'query')).toEqual([]);
  });
});

describe('a rename refused', () => {
  const labels = ['ungrammatical form of', 'paraphrase of'];
  const startRename = async (view) => {
    await view.step(() =>
      view.container.querySelector('[aria-label="Rename “paraphrase of”"]').click(),
    );
    const input = view.container.querySelector('[aria-label="New name for “paraphrase of”"]');
    await view.step(() => type(input, 'restatement of'));
    await view.step(() => button(view.container, 'Rename').click());
  };

  it('says too many links plainly, and keeps the name in its box', async () => {
    const { view } = await open(projectWith({ labels }), ({ kind }) =>
      kind === 'query' ? { results: [], truncated: true } : undefined,
    );
    await startRename(view);
    expect(notifyError).toHaveBeenCalledWith(
      'Too many links use this label to rename it at once.',
      'Label not renamed',
    );
    expect(view.container.querySelector('[aria-label="New name for “paraphrase of”"]').value).toBe(
      'restatement of',
    );
  });

  it('says a link was made with the label meanwhile, from the violations', async () => {
    const { view } = await open(projectWith({ labels }), ({ kind }) => {
      if (kind === 'query') return { results: [['r-1', 'd-1']], truncated: false };
      if (kind === 'relationLayers.setConstraints') {
        throw refusal(422, {
          error: '"paraphrase of" is not in the list of values for "Sentence links".',
          violations: [{ constraint: 'value-set', value: 'paraphrase of' }],
          'violation-count': 1,
        });
      }
      return undefined;
    });
    await startRename(view);
    expect(notifyError).toHaveBeenCalledWith(
      'A link was made with this label meanwhile. Try again.',
      'Label not renamed',
    );
  });
});

describe('a label typed while another is saved', () => {
  it('stays in the box, and leaving asks about it', async () => {
    const { hasUnsavedDraft } = await import('@ui/hooks/useUnsavedDraft.js');
    let reloaded;
    const view = await renderComponent(
      <SentenceLinksSettings
        project={projectWith(undefined)}
        projectId="proj-1"
        client={fakeClient({})}
        onProjectUpdate={() => new Promise((r) => (reloaded = r))}
      />,
    );
    const box = () => view.container.querySelector('input');
    await view.step(() => type(box(), 'echo of'));
    await view.step(async () => button(view.container, 'Add label').click());
    expect(box().value).toBe('');
    await view.step(() => type(box(), 'answer to'));
    await view.step(async () => reloaded());
    expect(box().value).toBe('answer to');
    expect(hasUnsavedDraft()).toBe('Typed text here');
    await view.unmount();
  });
});
