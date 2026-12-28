import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent, texts } from '@ui/test/renderComponent.jsx';
import { AdminProjects } from './AdminProjects';

// The Shape column is the only place on the server that says which app owns a
// project, and getting it wrong sends an admin to the wrong app: which, for a
// project this one did not set up, means its setup wizard, pointed at somebody
// else's corpus. So: what each shape reads off, and that another app's project
// name leaves this app rather than linking inside it.

const client = (projects) => ({
  projects: { list: vi.fn(async () => projects) },
});

const udProject = (over = {}) => ({
  id: 'p-ud',
  name: 'Treebank',
  config: {},
  textLayers: [
    {
      config: { plaid: { role: 'baseline' } },
      tokenLayers: [
        {
          config: { plaid: { role: 'syntactic-word' } },
          spanLayers: [{ config: { ud: { upos: true } } }],
        },
      ],
    },
  ],
  ...over,
});

const umrProject = (over = {}) => ({
  id: 'p-umr',
  name: 'Meaning',
  config: {},
  textLayers: [
    {
      config: { plaid: { role: 'baseline' } },
      tokenLayers: [
        { config: { plaid: { role: 'word' } }, spanLayers: [] },
        { config: { umr: { nodes: true } }, spanLayers: [{ config: { umr: { concepts: true } } }] },
      ],
    },
  ],
  ...over,
});

const render = async (projects) => {
  const view = await renderComponent(
    <MemoryRouter>
      <AdminProjects client={client(projects)} currentUser={{ id: 'a@b.com' }} />
    </MemoryRouter>,
  );
  // The list arrives from an async effect, so let that promise land.
  await view.step(async () => {});
  return view;
};

describe('AdminProjects', () => {
  it('sorts by name in number order', async () => {
    localStorage.clear();
    const view = await render(
      ['(10) Ten', '(2) Two', '(1) One'].map((name, i) => ({
        id: `p${i}`,
        name,
        config: { igt: { initialized: true } },
        textLayers: [],
      })),
    );
    const header = [...view.container.querySelectorAll('thead button')].find((b) =>
      b.textContent.startsWith('Name'),
    );
    // The list opens newest first. One click orders it by name, ascending.
    await view.step(() => header.click());
    expect(texts(view.container, 'tbody tr td:first-child')).toEqual([
      '(1) One',
      '(2) Two',
      '(10) Ten',
    ]);
  });

  it('labels a UD project UD, and an IGT one IGT', async () => {
    const view = await render([
      udProject(),
      { id: 'p-igt', name: 'Glossed', config: { igt: { initialized: true } }, textLayers: [] },
    ]);
    const shapes = texts(view.container, 'tbody tr td:nth-child(2)');
    expect(shapes).toContain('UD');
    expect(shapes).toContain('IGT');
  });

  it('does not call a project UD on its syntactic-word role alone', async () => {
    // plaid-igt tags a morpheme layer and can carry syntactic-word too. Only
    // the `ud` namespace on the span layers is UD's, and this is the case that
    // used to read as "Other app" and would read as UD if the role were enough.
    const view = await render([
      udProject({
        textLayers: [
          {
            config: { plaid: { role: 'baseline' } },
            tokenLayers: [
              {
                config: { plaid: { role: 'syntactic-word' } },
                spanLayers: [{ config: { igt: { gloss: true } } }],
              },
            ],
          },
        ],
      }),
    ]);
    expect(texts(view.container, 'tbody tr td:nth-child(2)')).toEqual(['Other app']);
  });

  it("sends a UD project's name to the UD app, not into this one", async () => {
    const view = await render([udProject()]);
    const link = view.container.querySelector('tbody tr a');
    // A full page load: the other app is a different document with its own
    // bundle and its own hash router.
    expect(link.getAttribute('href')).toMatch(/\/#\/projects\/p-ud\/documents$/);
    expect(link.getAttribute('href')).not.toMatch(/^\/projects/);
  });

  it('labels a UMR project UMR and sends its name to the UMR app', async () => {
    const view = await render([umrProject()]);
    expect(texts(view.container, 'tbody tr td:nth-child(2)')).toEqual(['UMR']);
    const link = view.container.querySelector('tbody tr a');
    expect(link.getAttribute('href')).toBe('/umr/#/projects/p-umr/documents');
  });

  it('does not call a project UMR on a substrate it shares', async () => {
    // UMR builds on whatever substrate is there, so the roles say nothing.
    // Only the node layer's own flag does.
    const view = await render([
      umrProject({
        textLayers: [
          {
            config: { plaid: { role: 'baseline' } },
            tokenLayers: [{ config: { plaid: { role: 'word' } }, spanLayers: [] }],
          },
        ],
      }),
    ]);
    expect(texts(view.container, 'tbody tr td:nth-child(2)')).toEqual(['Other app']);
  });

  // A project with only lexicon work read "Never" under "Last change", which
  // counts document changes alone. The heading says so.
  it('names its last-change column for what it counts', async () => {
    const view = await render([udProject()]);
    const heads = texts(view.container, 'thead th');
    expect(heads).toContain('Last document change');
    expect(heads).not.toContain('Last change');
  });

  it("shows how much each project's files take, of its limit where it has one", async () => {
    const usage = (usedBytes, maxBytes) => ({ fileUsage: { usedBytes, maxBytes } });
    const view = await render([
      udProject({ id: 'a', ...usage(1_240_000_000, 5_000_000_000) }),
      udProject({ id: 'b', ...usage(300_000, null) }),
    ]);
    const at = texts(view.container, 'thead th').indexOf('Files') + 1;
    expect(texts(view.container, `tbody tr td:nth-child(${at})`).sort()).toEqual([
      '1.2 GB of 5 GB',
      '300 KB',
    ]);
  });
});
