// The layers of a UD project, op by op: the same whether the project is made
// here or was another app's with no layers in it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adoptSubstrate, createUdProject } from '../src/domain/udProjectSetup.js';

const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// A client that records the ops queued in its batches, each minted id written
// as the name of the layer made under it.
function recorder() {
  const ops = [];
  const names = new Map([['P', 'P']]);
  const plain = (x) => {
    if (typeof x === 'string') return names.get(x) ?? (UUIDV7.test(x) ? `unknown ${x}` : x);
    if (Array.isArray(x)) return x.map(plain);
    if (x && typeof x === 'object')
      return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, plain(v)]));
    return x;
  };
  const b = new Proxy(
    {},
    {
      get: (_, bundle) =>
        new Proxy(
          {},
          {
            get:
              (_b, op) =>
              (...args) => {
                if (op === 'create') names.set(args.at(-1).id, args[1]);
                ops.push([`${bundle}.${op}`, ...plain(args).filter((a) => a !== undefined)]);
              },
          },
        ),
    },
  );
  const client = {
    withOperation: (_label, fn) => fn(),
    batched: async (fn) => fn(b),
    projects: {
      create: async (_name, _audit, { id }) => {
        names.set(id, 'P');
        return { id };
      },
      get: async () => ({ id: 'P', textLayers: [], documents: [] }),
      listDocuments: async () => ({ entries: [] }),
    },
  };
  return { client, ops };
}

const shown = (ops) =>
  ops.map((op) => op.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));

test('a new UD project and an empty project set up for UD get the same layers', async () => {
  const made = recorder();
  await createUdProject(made.client, 'New');
  const adopted = recorder();
  await adoptSubstrate(adopted.client, { id: 'P' });
  assert.deepEqual(shown(adopted.ops), shown(made.ops));
  assert.deepEqual(shown(made.ops), [
    'textLayers.create P Text {"id":"Text"}',
    'textLayers.setConfig Text plaid role baseline',
    'tokenLayers.create Text Sentences partitioning {"id":"Sentences"}',
    'tokenLayers.setConfig Sentences plaid role sentence',
    'tokenLayers.setConfig Sentences plaid preserveOnSplit ["prov","provSource","provConfirmed","provProb","provDetail"]',
    'tokenLayers.create Text Tokens non-overlapping Sentences {"id":"Tokens"}',
    'tokenLayers.setConfig Tokens plaid role word',
    'tokenLayers.setConfig Tokens plaid preserveOnSplit ["prov","provSource","provConfirmed","provProb","provDetail"]',
    'tokenLayers.setConfig Tokens plaid splitOnSpace true',
    'tokenLayers.create Text Words any Tokens {"id":"Words"}',
    'tokenLayers.setConfig Words plaid role syntactic-word',
    'tokenLayers.setConfig Words plaid preserveOnSplit ["prov","provSource","provConfirmed","provProb","provDetail"]',
    'spanLayers.create Words Form {"id":"Form"}',
    'spanLayers.setConfig Form ud form true',
    'spanLayers.create Words Lemma {"id":"Lemma"}',
    'spanLayers.setConfig Lemma ud lemma true',
    'spanLayers.create Words UPOS {"id":"UPOS"}',
    'spanLayers.setConfig UPOS ud upos true',
    'spanLayers.create Words XPOS {"id":"XPOS"}',
    'spanLayers.setConfig XPOS ud xpos true',
    'spanLayers.create Words Features {"id":"Features"}',
    'spanLayers.setConfig Features ud features true',
    'relationLayers.create Lemma Dependency Relations {"id":"Dependency Relations"}',
    'relationLayers.setConfig Dependency Relations ud dependency true',
    'relationLayers.create Lemma Enhanced Dependencies {"id":"Enhanced Dependencies"}',
    'relationLayers.setConfig Enhanced Dependencies ud enhancedDependency true',
    'tokenLayers.setConstraints Words ud [{"type":"coextensive"}] {"expected":null}',
    'spanLayers.setConstraints Form ud [{"type":"single-span"}] {"expected":null}',
    'spanLayers.setConstraints Lemma ud [{"type":"single-span"}] {"expected":null}',
    'spanLayers.setConstraints UPOS ud [{"type":"single-span"}] {"expected":null}',
    'spanLayers.setConstraints XPOS ud [{"type":"single-span"}] {"expected":null}',
    'relationLayers.setConstraints Dependency Relations ud [{"type":"acyclic","selfLoops":true},{"type":"max-in-degree","max":1},{"type":"same-ancestor","tokenLayer":"Sentences"}] {"expected":null}',
    'relationLayers.setConstraints Enhanced Dependencies ud [{"type":"same-ancestor","tokenLayer":"Sentences"}] {"expected":null}',
  ]);
});
