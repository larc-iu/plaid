import { describe, it, expect } from 'vitest';
import { buildProjectFile } from '../../export/nativeJson.js';
import { planNativeProject } from './plan.js';
import { uuidv7 } from '../../../client/ids.js';

// The native archive must bring a project back as it was. It carried no
// `plaid` settings at all, since that namespace holds whose work is reviewed,
// and so lost the tartan, the research opt-in and a shared word layer's
// splitOnSpace (H24-SETTINGS-1): after an export and import a typed space
// inside a word no longer split it. The review lists (people), the research
// telemetry opt-in (consent belongs to the project that collects, ruled
// 2026-10-02) and the layer roles (setup's) stay behind.

const role = (r, extra = {}) => ({ plaid: { role: r, ...extra } });
const layers = () => [
  {
    id: 'tx',
    name: 'Baseline',
    config: role('baseline'),
    tokenLayers: [
      { id: 'sent', name: 'Sentences', config: role('sentence'), spanLayers: [] },
      {
        id: 'word',
        name: 'Words',
        config: role('word', { splitOnSpace: true, preserveOnSplit: ['prov', 'ud'] }),
        spanLayers: [],
      },
      { id: 'morph', name: 'Morphemes', config: role('morpheme'), spanLayers: [] },
    ],
  },
];
const source = () => ({
  id: 'p1',
  name: 'Shared',
  config: {
    igt: { initialized: true },
    plaid: {
      tartan: false,
      research: { telemetry: true },
      review: { maintainer: ['someone@example.com'] },
    },
  },
  textLayers: layers(),
});

const archive = () =>
  buildProjectFile({ project: source(), documents: [], vocabularies: [], exportedAt: 'x' });

describe("the native archive and the project's plaid settings", () => {
  it('carries them, but not the review lists, the research opt-in or the layer roles', () => {
    const file = archive();
    expect(file.otherConfig).toEqual({ plaid: { tartan: false } });
    expect(file.otherLayers.config).toEqual({
      word: { plaid: { splitOnSpace: true, preserveOnSplit: ['prov', 'ud'] } },
    });
  });

  // The plan of an archive holding only these settings, as a new project.
  const planned = (manifest) =>
    planNativeProject(
      { manifest, vocabularies: [], documents: [] },
      { projectName: 'p2', mint: uuidv7 },
    ).project;
  const wordOf = (project) =>
    project.textLayers[0].tokenLayers.find((tl) => tl.config?.plaid?.role === 'word');

  it('writes them back on import, beside what setup writes', () => {
    const project = planned(archive());
    expect(project.config.plaid).toEqual({ tartan: false });
    expect(wordOf(project).config.plaid).toEqual({
      role: 'word',
      splitOnSpace: true,
      preserveOnSplit: ['prov', 'ud'],
    });
  });

  it('round-trips: the imported project exports the same settings', () => {
    const project = planned(archive());
    const again = buildProjectFile({ project, documents: [], vocabularies: [], exportedAt: 'x' });
    expect(again.otherConfig).toEqual(archive().otherConfig);
    // Setup's own keep-on-split on the other substrate layers is setup's.
    expect(again.otherLayers.config.word).toEqual(archive().otherLayers.config.word);
  });

  it('does not let an archive edited by hand write the review lists, the opt-in or a role', () => {
    const file = archive();
    file.otherConfig.plaid.review = { maintainer: ['intruder@example.com'] };
    file.otherConfig.plaid.research = { telemetry: true };
    file.otherLayers.config.word.plaid.role = 'sentence';
    const project = planned(file);
    expect(project.config.plaid).toEqual({ tartan: false });
    expect(wordOf(project).config.plaid.role).toBe('word');
  });
});
