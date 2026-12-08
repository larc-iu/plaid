// A FLEx plan as the sending code sends it: a borrowed lexicon cut across
// requests, what a refusal of the borrowed lexicon leaves, and the import
// record's count of the entries added when a later request fails.
import { describe, it, expect } from 'vitest';
import { fakeClient, refusal } from '../../../../plaid-client-js/src/testing.js';
import { splitForIngest } from '../ingest.js';
import { runPlannedImport } from '../runProjectImport.js';
import { readFlexFiles, buildFlexDocuments } from './choices.js';
import { flexOperation, planFlexProject } from './plan.js';
import { flexRefusal } from './run.js';
import { fwbackup } from '../../../../plaid-convert/test/fixtures.js';

const bytesOf = (v) => new TextEncoder().encode(JSON.stringify(v)).length;

/**
 * The made-up backup added to a borrowed lexicon that holds none of its
 * senses (every entry new), with each entry padded, and the request size
 * that cuts its entries across several requests.
 */
const borrowed = async () => {
  const file = fwbackup('Lake.fwbackup');
  const read = await readFlexFiles('fwbackup', [new File([file.bytes], file.name)]);
  const source = {
    format: 'fwbackup',
    ir: read.ir,
    build: buildFlexDocuments('fwbackup', read.ir),
  };
  const plan = planFlexProject(source, {
    projectName: 'Lake again',
    lexicon: {
      existing: {
        id: '00000000-0000-7000-8000-00000000beef',
        timeModified: '2026-12-08T00:00:00Z',
        config: {},
        items: [],
      },
    },
  });
  for (const it of plan.project.vocabs[0].items) it.metadata.padding = 'x'.repeat(1500);
  const [vocab] = plan.project.vocabs;
  const head = { project: { ...plan.project, vocabs: [{ ...vocab, items: [] }] } };
  const maxBytes = Math.max(bytesOf(head), bytesOf(plan.documents[0])) + 3500;
  return { plan, vocab, maxBytes };
};

// The parts that write to the borrowed lexicon.
const lexiconParts = (parts, id) => parts.filter((p) => p.project.vocabs?.some((v) => v.id === id));

describe('a borrowed lexicon cut across requests', () => {
  // Each later request keeps `link` (REV-PURE-NATIVE S1), so core does not
  // read the lexicon's later entries as this project's.
  it('stays borrowed in every request', async () => {
    const { plan, vocab, maxBytes } = await borrowed();
    const parts = lexiconParts(splitForIngest(plan, { maxBytes }), vocab.id);
    expect(parts.length).toBeGreaterThan(2);
    for (const p of parts) {
      expect(p.project.vocabs.find((v) => v.id === vocab.id).link).toBe(true);
    }
  });

  it('counts on the record only the entries the requests that landed added', async () => {
    const { plan, vocab, maxBytes } = await borrowed();
    const parts = splitForIngest(plan, { maxBytes });
    const withEntries = parts
      .map((p, i) => [i, p.project.vocabs?.find((v) => v.id === vocab.id)?.items?.length ?? 0])
      .filter(([, n]) => n);
    expect(withEntries.length).toBeGreaterThan(1);
    // The request after the first one that adds entries fails.
    const failAt = withEntries[1][0] + 1;
    let sent = 0;
    const client = fakeClient({
      answer: ({ kind }) => {
        if (kind !== 'imports.ingest') return undefined;
        sent += 1;
        if (sent === failAt) throw refusal(500, { error: 'down' });
        return undefined;
      },
    });
    await expect(
      runPlannedImport({
        client,
        kind: 'FLEx',
        structure: plan,
        operation: flexOperation('fwbackup'),
        limits: { maxBytes },
      }),
    ).rejects.toThrow('down');
    const landed = withEntries
      .filter(([i]) => i < failAt - 1)
      .reduce((n, [, count]) => n + count, 0);
    const records = client.calls
      .filter((c) => c.kind === 'projects.setConfig' && c.args[2] === 'import')
      .map((c) => c.args[3]);
    const first = client.calls.find((c) => c.kind === 'imports.ingest').args[0];
    const written = [first.project.config.igt.import, ...records].at(-1);
    expect(written.entriesAdded?.[vocab.id] ?? 0).toBe(landed);
    expect(landed).toBeLessThan(plan.results.entriesAdded[vocab.id]);
  });
});

describe('a borrowed lexicon changed since the run read it', () => {
  it('leaves nothing and says so in its own words', async () => {
    const { plan } = await borrowed();
    let created = null;
    const client = fakeClient({
      answer: ({ kind }) => {
        if (kind === 'imports.ingest') {
          throw refusal(409, {
            error: 'This vocabulary was changed by someone else since it was read.',
            at: 'project.vocabs[0]',
          });
        }
        return undefined;
      },
    });
    const error = await runPlannedImport({
      client,
      kind: 'FLEx',
      structure: plan,
      operation: flexOperation('fwbackup'),
      onProjectCreated: (id) => {
        created = id;
      },
    }).catch((e) => e);
    expect(created).toBeNull();
    // One request refused, nothing else written after it.
    expect(client.calls.filter((c) => c.kind !== 'beginOperation').map((c) => c.kind)).toEqual([
      'imports.ingest',
    ]);
    expect(flexRefusal(error)).toBe(
      'The lexicon was changed by someone else since the import started. Nothing was imported. Start the import again.',
    );
  });

  it("names only a refusal of the plan's lexicon, by its status and the part refused", () => {
    expect(flexRefusal(refusal(409, { at: 'project.vocabs[0].set-config[0]' }))).not.toBeNull();
    expect(flexRefusal(refusal(409, { at: 'documents[0].text' }))).toBeNull();
    expect(flexRefusal(refusal(422, { at: 'project.vocabs[0]' }))).toBeNull();
    // The server's words are not read.
    expect(flexRefusal(refusal(409, { error: 'vocabulary changed' }))).toBeNull();
  });
});
