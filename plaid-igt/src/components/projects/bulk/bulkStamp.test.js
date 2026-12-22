import { describe, it, expect } from 'vitest';
import { writerPolicy } from '@larc-iu/plaid-client';
import { IgtDocument } from '../../../domain/IgtDocument.js';
import { buildRawDoc, everyTokenId, makeFakeClient } from '../../../domain/test-helpers.js';
import { buildReplacer, collectFieldRows, collectRespellRows } from './bulkPlan.js';
import { applyField, applyRespell } from './bulkRunner.js';

// A field replace is a person's edit of every value it changes, so each value
// carries the writer's stamp in the same entry, as a typed edit does: a
// verifier's makes machine work theirs, every provenance key gone, and a
// contributor's marks it contributed, with provProb the producer's
// probability for the new value, none when it never weighed it.

const MACHINE = { prov: 'inferred', provSource: 'service:m', provProb: 0.6 };

// A replace of every value the pattern can have found.
const fieldRows = (doc, target, apply) =>
  collectFieldRows(doc, target, { action: 'replace', apply }, everyTokenId(doc));

const strictMode = () => ({
  documentVersions: {},
  enterStrictMode() {},
  exitStrictMode() {},
});

const docWithMachineWork = () => {
  const raw = buildRawDoc({ body: 'the cats' });
  raw.textLayers[0].tokenLayers[1].spanLayers[0].spans = [
    { id: 'sp-1', tokens: ['w-1'], value: 'DOG', metadata: { ...MACHINE } },
  ];
  raw.textLayers[0].tokenLayers[2].tokens[1].metadata = { form: 'DOG', ...MACHINE };
  return new IgtDocument({ raw, client: makeFakeClient() });
};
const wordTarget = { kind: 'span', scope: 'word', field: 'POS', layerId: 'wsl-0' };

const run = async (target, writer) => {
  const doc = docWithMachineWork();
  const rows = fieldRows(doc, target, buildReplacer('DOG', 'exact', 'dog').apply);
  const client = Object.assign(makeFakeClient(), strictMode());
  await applyField(client, { rows, versions: { [doc.id]: 1 } }, { writer, label: 'Replace' });
  return client;
};
const sent = (client, kind) =>
  client.calls.filter((c) => c.kind === kind).flatMap((c) => c.args[0]);

describe('Bulk Edit replace stamps through the writer', () => {
  it("a verifier's replace of a machine value makes it plain", async () => {
    const client = await run(wordTarget, writerPolicy(null));
    expect(sent(client, 'spans.bulkUpdate')).toEqual([
      {
        id: 'sp-1',
        value: 'dog',
        metadata: [
          { op: 'delete', path: ['prov'] },
          { op: 'delete', path: ['provSource'] },
          { op: 'delete', path: ['provProb'] },
        ],
      },
    ]);
  });

  it("a contributor's replace marks the value contributed", async () => {
    const client = await run(wordTarget, writerPolicy('ann@x.com'));
    const [entry] = sent(client, 'spans.bulkUpdate');
    expect(entry.metadata).toEqual([
      { op: 'set', path: ['prov'], value: 'contributed' },
      { op: 'set', path: ['provSource'], value: 'user:ann@x.com' },
      { op: 'delete', path: ['provConfirmed'] },
      { op: 'delete', path: ['provProb'] },
    ]);
  });

  it('a morpheme form replace carries the stamp beside the form', async () => {
    const client = await run({ kind: 'morpheme' }, writerPolicy(null));
    expect(sent(client, 'tokens.bulkUpdate')).toEqual([
      {
        id: 'm-2',
        metadata: [
          { op: 'set', path: ['form'], value: 'dog' },
          { op: 'delete', path: ['prov'] },
          { op: 'delete', path: ['provSource'] },
          { op: 'delete', path: ['provProb'] },
        ],
      },
    ]);
  });

  it("a person's own value is replaced with no stamp", async () => {
    const doc = docWithMachineWork();
    doc._raw.textLayers[0].tokenLayers[1].spanLayers[0].spans[0].metadata = {};
    const rows = fieldRows(doc, wordTarget, buildReplacer('DOG', 'exact', 'dog').apply);
    const client = Object.assign(makeFakeClient(), strictMode());
    await applyField(
      client,
      { rows, versions: { [doc.id]: 1 } },
      { writer: writerPolicy(null), label: 'Replace' },
    );
    expect(sent(client, 'spans.bulkUpdate')).toEqual([{ id: 'sp-1', value: 'dog' }]);
  });
});

// REV-PROV-1: a respelled morpheme form is the same value change as a field
// replace of it, so it carries the same stamp.
describe('Bulk Edit Respell stamps the morpheme forms it respells', () => {
  const respell = async (writer) => {
    const raw = buildRawDoc({ body: 'the cat' });
    raw.textLayers[0].tokenLayers[2].tokens[1].metadata = { form: 'cat', ...MACHINE };
    const doc = new IgtDocument({ raw, client: makeFakeClient() });
    const rows = collectRespellRows(doc, buildReplacer('cat', 'exact', 'dog').apply);
    const client = Object.assign(makeFakeClient(), strictMode());
    await applyRespell(
      client,
      { rows, lexiconRows: [], versions: { [doc.id]: 1 } },
      { writer, includeMorphemes: true, label: 'Respell' },
    );
    return client;
  };

  it("a verifier's respell makes a machine form plain", async () => {
    const client = await respell(writerPolicy(null));
    expect(sent(client, 'tokens.bulkUpdate')).toEqual([
      {
        id: 'm-2',
        metadata: [
          { op: 'set', path: ['form'], value: 'dog' },
          { op: 'delete', path: ['prov'] },
          { op: 'delete', path: ['provSource'] },
          { op: 'delete', path: ['provProb'] },
        ],
      },
    ]);
  });

  it("a contributor's respell marks the form contributed", async () => {
    const client = await respell(writerPolicy('ann@x.com'));
    const [entry] = sent(client, 'tokens.bulkUpdate');
    expect(entry.metadata).toEqual([
      { op: 'set', path: ['form'], value: 'dog' },
      { op: 'set', path: ['prov'], value: 'contributed' },
      { op: 'set', path: ['provSource'], value: 'user:ann@x.com' },
      { op: 'delete', path: ['provConfirmed'] },
      { op: 'delete', path: ['provProb'] },
    ]);
  });
});

// R5: provProb is the producer's probability for the value now held, so a
// contributor's replace or respell to a value the producer weighed carries
// its number. A verifier's carries none (above).
describe('Bulk Edit carries the probability of a value the producer weighed', () => {
  const WEIGHED = {
    ...MACHINE,
    provDetail: { valueProbs: { DOG: 0.6, dog: 0.3 }, formProbs: { DOG: 0.6, dog: 0.25 } },
  };
  const weighedDoc = () => {
    const doc = docWithMachineWork();
    doc._raw.textLayers[0].tokenLayers[1].spanLayers[0].spans[0].metadata = { ...WEIGHED };
    doc._raw.textLayers[0].tokenLayers[2].tokens[1].metadata = { form: 'DOG', ...WEIGHED };
    return doc;
  };
  const replace = async (target) => {
    const doc = weighedDoc();
    const rows = fieldRows(doc, target, buildReplacer('DOG', 'exact', 'dog').apply);
    const client = Object.assign(makeFakeClient(), strictMode());
    await applyField(
      client,
      { rows, versions: { [doc.id]: 1 } },
      { writer: writerPolicy('ann@x.com'), label: 'Replace' },
    );
    return client;
  };
  const CONTRIB = [
    { op: 'set', path: ['prov'], value: 'contributed' },
    { op: 'set', path: ['provSource'], value: 'user:ann@x.com' },
    { op: 'delete', path: ['provConfirmed'] },
  ];

  it('a field replace reads valueProbs', async () => {
    const [entry] = sent(await replace(wordTarget), 'spans.bulkUpdate');
    expect(entry.metadata).toEqual([...CONTRIB, { op: 'set', path: ['provProb'], value: 0.3 }]);
  });

  it('a morpheme form replace reads formProbs', async () => {
    const [entry] = sent(await replace({ kind: 'morpheme' }), 'tokens.bulkUpdate');
    expect(entry.metadata).toEqual([
      { op: 'set', path: ['form'], value: 'dog' },
      ...CONTRIB,
      { op: 'set', path: ['provProb'], value: 0.25 },
    ]);
  });

  it('a respelled form reads formProbs', async () => {
    const raw = buildRawDoc({ body: 'the cat' });
    raw.textLayers[0].tokenLayers[2].tokens[1].metadata = {
      form: 'cat',
      ...MACHINE,
      provDetail: { formProbs: { cat: 0.6, dog: 0.1 } },
    };
    const doc = new IgtDocument({ raw, client: makeFakeClient() });
    const rows = collectRespellRows(doc, buildReplacer('cat', 'exact', 'dog').apply);
    const client = Object.assign(makeFakeClient(), strictMode());
    await applyRespell(
      client,
      { rows, lexiconRows: [], versions: { [doc.id]: 1 } },
      { writer: writerPolicy('ann@x.com'), includeMorphemes: true, label: 'Respell' },
    );
    const [entry] = sent(client, 'tokens.bulkUpdate');
    expect(entry.metadata).toEqual([
      { op: 'set', path: ['form'], value: 'dog' },
      ...CONTRIB,
      { op: 'set', path: ['provProb'], value: 0.1 },
    ]);
  });
});

// Core stores every string composed (NFC), so a replace that only decomposes
// the value held changes nothing, and a verifier's confirms it (REV-PROVEDIT-1).
describe('Bulk Edit takes the same value in another Unicode form as no change', () => {
  it("a verifier's replace of NFC with NFD confirms, it does not clear", async () => {
    const NFC = 'caf' + String.fromCodePoint(0xe9);
    const NFD = 'cafe' + String.fromCodePoint(0x301);
    const doc = docWithMachineWork();
    doc._raw.textLayers[0].tokenLayers[1].spanLayers[0].spans[0].value = NFC;
    const rows = fieldRows(doc, wordTarget, (v) => (v === NFC ? NFD : null));
    expect(rows.map((r) => [r.old, r.new])).toEqual([[NFC, NFD]]);
    const client = Object.assign(makeFakeClient(), strictMode());
    await applyField(
      client,
      { rows, versions: { [doc.id]: 1 } },
      { writer: writerPolicy(null), label: 'Replace' },
    );
    expect(sent(client, 'spans.bulkUpdate')).toEqual([
      { id: 'sp-1', value: NFD, metadata: [{ op: 'set', path: ['provConfirmed'], value: true }] },
    ]);
  });
});

// A respelling changes the text of the segment the word lies in, and a
// person's change of a segment's text counts it as checked: it is stamped
// as a Baseline save stamps it, so a re-run of Transcribe keeps it.
describe('Bulk Edit Respell stamps the segment whose text it changes', () => {
  const respell = async (writer) => {
    const raw = buildRawDoc({
      body: 'the cat sat',
      alignmentTokens: [
        { id: 'a-1', text: 'text-1', begin: 0, end: 7, metadata: { ...MACHINE } },
        { id: 'a-2', text: 'text-1', begin: 8, end: 11, metadata: { ...MACHINE } },
      ],
    });
    const doc = new IgtDocument({ raw, client: makeFakeClient() });
    const rows = collectRespellRows(doc, buildReplacer('cat', 'exact', 'dog').apply);
    const client = Object.assign(makeFakeClient(), strictMode());
    await applyRespell(
      client,
      { rows, lexiconRows: [], versions: { [doc.id]: 1 } },
      { writer, includeMorphemes: false, label: 'Respell' },
    );
    return sent(client, 'tokens.bulkUpdate');
  };

  it("a verifier's respell makes the machine segment theirs and leaves the next alone", async () => {
    expect(await respell(writerPolicy(null))).toEqual([
      {
        id: 'a-1',
        metadata: [
          { op: 'delete', path: ['prov'] },
          { op: 'delete', path: ['provSource'] },
          { op: 'delete', path: ['provProb'] },
        ],
      },
    ]);
  });

  it("a contributor's respell marks the segment contributed", async () => {
    const [patch] = await respell(writerPolicy('ann@x.com'));
    expect(patch.id).toBe('a-1');
    expect(patch.metadata).toContainEqual({ op: 'set', path: ['prov'], value: 'contributed' });
    expect(patch.metadata).toContainEqual({
      op: 'set',
      path: ['provSource'],
      value: 'user:ann@x.com',
    });
  });
});
