import { describe, it, expect } from 'vitest';
import { uuidv7 } from '@larc-iu/plaid-client';
import { assertPlan, checkPlan } from './planShape.js';

// A small well-formed plan: a project with a sentence and a word layer, a
// field, a vocabulary with an entry, a guideline, and one document with a
// link and a comment.
function smallPlan() {
  const id = () => uuidv7();
  const [p, tl, sl, wl, gloss, v, e, g, d, txt, s1, w1, sp, l1, c1, c2] = Array.from(
    { length: 16 },
    id,
  );
  return {
    project: {
      id: p,
      name: 'P',
      config: { igt: { initialized: true } },
      textLayers: [
        {
          id: tl,
          name: 'Main Text',
          tokenLayers: [
            { id: sl, name: 'Sentences', overlapMode: 'partitioning' },
            {
              id: wl,
              name: 'Words',
              overlapMode: 'non-overlapping',
              parentTokenLayer: sl,
              spanLayers: [{ id: gloss, name: 'Gloss', config: { igt: { scope: 'Word' } } }],
            },
          ],
        },
      ],
      vocabs: [
        {
          id: v,
          name: 'Lexicon',
          items: [{ id: e, form: 'ab' }],
          comments: [{ id: c2, entityType: 'vocab-item', entityId: e, body: 'hm' }],
        },
      ],
      guidelines: [{ id: g, title: 'Glossing' }],
    },
    documents: [
      {
        id: d,
        name: 'D',
        textLayers: [
          {
            id: tl,
            text: { id: txt, body: 'ab' },
            tokenLayers: [
              { id: sl, tokens: [{ id: s1, begin: 0, end: 2 }] },
              {
                id: wl,
                tokens: [{ id: w1, begin: 0, end: 2 }],
                spanLayers: [{ id: gloss, spans: [{ id: sp, tokens: [w1], value: 'x' }] }],
              },
            ],
          },
        ],
        vocabLinks: [{ id: l1, vocabItem: e, tokens: [w1] }],
        comments: [{ id: c1, entityType: 'token', entityId: w1, body: 'see' }],
      },
    ],
    warnings: [],
    rulesAfter: { igt: { repair: true } },
  };
}

const errors = (plan) => checkPlan(plan).map((p) => `${p.at}: ${p.error}`);

describe('checkPlan', () => {
  it('passes a well-formed plan', () => {
    expect(checkPlan(smallPlan())).toEqual([]);
    expect(() => assertPlan(smallPlan())).not.toThrow();
  });

  it('names an unknown key where it is', () => {
    const plan = smallPlan();
    plan.documents[0].textLayers[0].tokenLayers[1].tokens[0].colour = 'red';
    expect(errors(plan)).toEqual([
      'documents[0].textLayers[0].tokenLayers[1].tokens[0]: unknown key "colour" (core refuses a key it does not read)',
    ]);
  });

  it('refuses an id that is not a UUIDv7, and one made twice', () => {
    const plan = smallPlan();
    plan.project.guidelines[0].id = 'g1';
    plan.documents[0].vocabLinks[0].id = plan.documents[0].id;
    const found = errors(plan);
    expect(found.some((e) => e.startsWith('project.guidelines[0]: id "g1" is not a UUIDv7'))).toBe(
      true,
    );
    expect(
      found.some((e) => e.startsWith('documents[0].vocabLinks[0]: id') && e.includes('made twice')),
    ).toBe(true);
  });

  it('refuses a span, link or comment on what its document does not hold', () => {
    const plan = smallPlan();
    const doc = plan.documents[0];
    doc.textLayers[0].tokenLayers[1].spanLayers[0].spans[0].tokens = [uuidv7()];
    doc.vocabLinks[0].tokens = [uuidv7()];
    doc.comments[0].entityId = uuidv7();
    const found = errors(plan);
    expect(found.filter((e) => e.includes('spans[0]'))).toHaveLength(1);
    expect(found.filter((e) => e.includes('vocabLinks[0]'))).toHaveLength(1);
    expect(found.filter((e) => e.includes('comments[0]'))).toHaveLength(1);
  });

  it('refuses a child layer before its parent, in the project and in a document', () => {
    const plan = smallPlan();
    plan.project.textLayers[0].tokenLayers.reverse();
    plan.documents[0].textLayers[0].tokenLayers.reverse();
    const found = errors(plan);
    expect(found.some((e) => e.startsWith('project.textLayers[0].tokenLayers[0]'))).toBe(true);
    expect(found.some((e) => e.includes("listed after its parent layer's"))).toBe(true);
  });

  it('refuses config on what exists, and a borrowed vocabulary with config', () => {
    const plan = smallPlan();
    delete plan.project.name;
    plan.project.vocabs.push({ id: uuidv7(), link: true, config: { igt: {} } });
    const found = errors(plan);
    expect(
      found.some((e) => e.startsWith('project: config is written only on what the plan makes')),
    ).toBe(true);
    expect(found.some((e) => e.startsWith('project.vocabs[1]: a borrowed vocabulary'))).toBe(true);
  });

  it('takes a borrowed vocabulary with entries to add and cells, and an addition read before', () => {
    const plan = smallPlan();
    plan.project.vocabs.push(
      {
        id: uuidv7(),
        link: true,
        items: [{ id: uuidv7(), form: 'cd' }],
        setConfig: [{ namespace: 'igt', key: 'fields', value: {}, expected: null }],
      },
      {
        id: uuidv7(),
        expected: { timeModified: null },
        setItemMetadata: [{ id: uuidv7(), metadata: { a: 1 } }],
      },
    );
    expect(checkPlan(plan)).toEqual([]);
  });

  it('checks a token layer order is of the layers listed', () => {
    const plan = smallPlan();
    const [s, w] = plan.project.textLayers[0].tokenLayers.map((l) => l.id);
    plan.project.textLayers[0].tokenLayerOrder = [w, s];
    expect(checkPlan(plan)).toEqual([]);
    plan.project.textLayers[0].tokenLayerOrder = [w];
    expect(errors(plan)).toEqual([
      'project.textLayers[0].tokenLayerOrder: lists each token layer of this text layer once',
    ]);
  });
});
