// What this builder writes has to stay recognisable to the predicate that
// reads it: if createUdProject starts writing a shape isUdProject does not
// read, plaid-igt's admin quietly stops labelling this app's projects and
// nothing else complains.
//
// The predicate's own cases live with it, in plaid-ui. This one is here
// because it needs THIS app's builder, which the shared package must not reach
// into. It runs under vitest rather than `node --test` because the shared
// package's own imports resolve through vite's aliases.
import { describe, expect, it } from 'vitest';
import { isUdProject } from '@ui/domain/udProject';
import { createUdProject } from './udProjectSetup.js';

// The project createUdProject's batch makes, from its create and setConfig
// calls: a layer's parent is the first argument of its create.
async function builtProject() {
  const project = {};
  const byId = new Map();
  const LISTS = ['textLayers', 'tokenLayers', 'spanLayers', 'relationLayers'];
  const bundle = (list) => ({
    create: (parentId, name, ...rest) => {
      const layer = { id: rest.at(-1).id, name, config: {} };
      byId.set(layer.id, layer);
      (byId.get(parentId)[list] ??= []).push(layer);
    },
    setConfig: (id, namespace, key, value) => {
      (byId.get(id).config[namespace] ??= {})[key] = value;
    },
    setConstraints: () => {},
  });
  await createUdProject(
    {
      withOperation: (_label, fn) => fn(),
      projects: {
        create: async (_name, _audit, { id }) => {
          byId.set(id, Object.assign(project, { id }));
          return project;
        },
      },
      batched: async (fn) => fn(Object.fromEntries(LISTS.map((list) => [list, bundle(list)]))),
    },
    'New',
  );
  return project;
}

describe('createUdProject and isUdProject', () => {
  it('builds a project the predicate recognises', async () => {
    const project = await builtProject();
    expect(isUdProject(project)).toBe(true);
    const words = project.textLayers[0].tokenLayers.at(-1);
    words.spanLayers = [];
    expect(isUdProject(project)).toBe(false);
  });
});
