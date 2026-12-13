import { describe, it, expect } from 'vitest';
import {
  anyTraining,
  controlServiceId,
  documentRows,
  findTraining,
  hasTrainedModels,
  heldOutDocumentIds,
  historyRows,
  humanizeCode,
  modelScore,
  modelTasks,
  nextTraining,
  overridesValue,
  readChannelDocuments,
  readSplit,
  readSplitOverrides,
  readTrainedModelsStatus,
  recipeGroups,
  reportMixUps,
  reportSentences,
  reportTsv,
  scoreMetrics,
  serviceLive,
  trainingEnabled,
  trainingSwitchValue,
} from './trainedModels.js';

// The trainer's status, version 2, as project config carries it.
const config = (status, igt = {}) => ({ igt: { trainedModelsStatus: status, ...igt } });
const v2 = (units, extra = {}) => ({ version: 2, serviceId: 'trained-models', units, ...extra });
const field = (id, name = id) => ({ id, name, config: { igt: { scope: 'Morpheme' } } });
const project = (status, fields = ['g'], igt = {}) => ({
  config: config(status, igt),
  textLayers: [
    {
      config: { plaid: { role: 'baseline' } },
      tokenLayers: [{ spanLayers: fields.map((f) => field(f, f === 'g' ? 'Gloss' : f)) }],
    },
  ],
});

describe('the status, version 2 only', () => {
  it('has a status only where the trainer wrote version 2', () => {
    expect(hasTrainedModels({})).toBe(false);
    expect(hasTrainedModels(undefined)).toBe(false);
    expect(hasTrainedModels(config({ version: 1, fields: {} }))).toBe(false);
    expect(hasTrainedModels(config({ version: 2 }))).toBe(false);
    expect(hasTrainedModels(config({ version: 2, units: [] }))).toBe(false);
    expect(hasTrainedModels(config(v2({})))).toBe(true);
    expect(controlServiceId(readTrainedModelsStatus(config(v2({}))))).toBe('trained-models');
    expect(controlServiceId({ serviceId: 7 })).toBe(null);
  });

  it('reads training as on only for enabled: true', () => {
    expect(trainingEnabled({})).toBe(false);
    expect(trainingEnabled({ igt: { trainedModels: { enabled: true } } })).toBe(true);
    expect(trainingEnabled({ igt: { trainedModels: { enabled: 'yes' } } })).toBe(false);
    expect(trainingSwitchValue(false)).toEqual({ enabled: false });
    expect(trainingSwitchValue(true)).toEqual({ enabled: true });
  });

  it('reads the split, and the held-out documents for the mark, from the top level', () => {
    const p = project(v2({}, { split: { unit: 'document', heldOutDocuments: ['d1', 3, 'd2'] } }));
    expect([...heldOutDocumentIds(p)]).toEqual(['d1', 'd2']);
    expect(readSplit(readTrainedModelsStatus(p.config)).unit).toBe('document');
    // Not a list, not an object, absent: nothing held out, no crash.
    for (const split of ['d1', { unit: 'x', heldOutDocuments: 'd1' }, undefined, []]) {
      const q = project(v2({}, { split }));
      expect(heldOutDocumentIds(q).size).toBe(0);
      expect(readSplit(readTrainedModelsStatus(q.config)).unit).toBe(null);
    }
    expect(heldOutDocumentIds({ config: {} }).size).toBe(0);
  });

  it('scores by correct words, and not at all when the counts do not add up', () => {
    expect(modelScore({ heldOutCorrectWords: 78, heldOutWords: 96 })).toEqual({
      right: 78,
      words: 96,
      share: 78 / 96,
    });
    for (const bad of [
      { heldOutWords: 96 },
      { heldOutCorrectWords: 97, heldOutWords: 96 },
      { heldOutCorrectWords: 1.5, heldOutWords: 96 },
      { heldOutCorrectWords: 0, heldOutWords: 0 },
      null,
    ])
      expect(modelScore(bad)).toBe(null);
  });
});

describe('tasks and units', () => {
  it('groups units by task in the page order, skips unknown tasks and gone fields', () => {
    const p = project(
      v2({
        u2: { task: 'gloss', layerId: 'h', state: 'ready', history: [] },
        u1: { task: 'gloss', layerId: 'g', state: 'training', history: [] },
        asr: { task: 'asr', state: 'ready', history: [] },
        gone: { task: 'gloss', layerId: 'nope', state: 'ready', history: [] },
        junk: 'x',
        nul: null,
      }),
      ['g', 'h'],
    );
    const tasks = modelTasks(p);
    expect(tasks.map((g) => g.task)).toEqual(['gloss']);
    expect(tasks[0].units.map((u) => [u.unitId, u.name])).toEqual([
      ['u1', 'Gloss'],
      ['u2', 'h'],
    ]);
    expect(anyTraining(tasks)).toBe(true);
    expect(modelTasks({ config: {} })).toEqual([]);
  });

  it('reads a malformed unit as nothing rather than crashing', () => {
    const [{ units }] = modelTasks(
      project(
        v2({
          g: {
            task: 'gloss',
            layerId: 'g',
            state: 'someday',
            eligibleSentences: 'x',
            minimumSentences: 0,
            nextTrainingSentences: -3,
            model: ['x'],
            history: { a: 1 },
          },
        }),
      ),
    );
    expect(units[0]).toMatchObject({
      state: null,
      eligibleSentences: null,
      minimumSentences: null,
      nextTrainingSentences: null,
      model: null,
      history: [],
    });
    expect(nextTraining(units[0])).toBe(null);
  });

  it('says what the next training waits for', () => {
    const unit = (eligibleSentences, nextTrainingSentences, minimumSentences = 10) => ({
      eligibleSentences,
      nextTrainingSentences,
      minimumSentences,
    });
    expect(nextTraining(unit(7, 10))).toEqual({ kind: 'minimum', n: 7, min: 10 });
    expect(nextTraining(unit(319, 403))).toEqual({ kind: 'more', n: 84 });
    expect(nextTraining(unit(500, 403))).toEqual({ kind: 'more', n: 0 });
    expect(nextTraining(unit(12, null))).toBe(null);
    expect(nextTraining(unit(null, 12))).toBe(null);
  });

  it('reads history entries, drops what is not one, and reads canUse and recipe', () => {
    const rows = historyRows({
      history: [
        {
          runId: 'r3',
          trigger: 'someday',
          outcome: 'kept-incumbent',
          heldOutWords: 10,
          heldOutCorrectWords: 7,
          incumbent: { heldOutWords: 10, heldOutCorrectWords: 8 },
          report: true,
        },
        { runId: 'r2', outcome: 'promoted', inUse: true, canUse: false, report: 'yes' },
        {
          runId: 'r1',
          outcome: 'promoted',
          canUse: true,
          recipe: true,
          trigger: 'held-out-changed',
        },
        { outcome: 'promoted' },
        'x',
        null,
      ],
    });
    expect(rows.map((e) => e.runId)).toEqual(['r3', 'r2', 'r1']);
    expect(rows[0]).toMatchObject({
      trigger: null,
      outcome: 'kept-incumbent',
      score: { right: 7, words: 10 },
      incumbent: { score: { right: 8, words: 10 } },
      report: true,
    });
    expect(rows[1]).toMatchObject({ inUse: true, report: false, incumbent: null });
    expect(rows.map((e) => [e.canUse, e.recipe])).toEqual([
      [false, false],
      [false, false],
      [true, true],
    ]);
    expect(historyRows({ history: 'x' })).toEqual([]);

    const tasks = [{ task: 'gloss', units: [{ unitId: 'g', history: rows }] }];
    expect(findTraining(tasks, 'r2').unit.unitId).toBe('g');
    expect(findTraining(tasks, 'nope')).toBe(null);
  });
});

describe('the split overrides', () => {
  it('reads only train and held-out, from an object', () => {
    const read = (v) => [...readSplitOverrides({ igt: { trainedModelsSplit: v } })];
    expect(read({ a: 'train', b: 'held-out', c: 'auto', d: 1 })).toEqual([
      ['a', 'train'],
      ['b', 'held-out'],
    ]);
    expect(read(['a'])).toEqual([]);
    expect(read('a')).toEqual([]);
    expect(read(undefined)).toEqual([]);
  });

  it('writes the whole key, removing an entry for automatic', () => {
    const now = new Map([
      ['b', 'train'],
      ['a', 'held-out'],
    ]);
    expect(overridesValue(now, [['c', 'train']])).toEqual({
      a: 'held-out',
      b: 'train',
      c: 'train',
    });
    expect(
      overridesValue(now, [
        ['a', 'auto'],
        ['b', 'auto'],
      ]),
    ).toEqual({});
  });

  it('builds the Documents rows from the channel, or from the status without it', () => {
    const status = { split: { unit: 'document', heldOutDocuments: ['d1'] } };
    const docs = [
      { id: 'd1', name: 'Frog' },
      { id: 'd2', name: 'Pear' },
      { id: 'd3', name: 'New' },
      'junk',
    ];
    const overrides = new Map([['d2', 'held-out']]);
    const offline = documentRows(docs, status, overrides, null);
    expect(offline.map((r) => [r.id, r.side, r.override, r.waiting, r.counts])).toEqual([
      ['d1', 'held-out', null, false, null],
      ['d2', null, 'held-out', false, null],
      ['d3', null, null, false, null],
    ]);

    const channel = readChannelDocuments({
      unit: 'document',
      updatedAt: '2026-12-13T00:39:24Z',
      documents: [
        {
          documentId: 'd1',
          side: 'held-out',
          override: null,
          eligibleSentences: [{ unitId: 'g', count: 2 }, { unitId: 'x' }, 'junk'],
        },
        { documentId: 'd2', side: 'train', override: null, eligibleSentences: 'x' },
        { side: 'train' },
      ],
    });
    const online = documentRows(docs, status, overrides, channel);
    expect(online.map((r) => [r.id, r.side, r.waiting, [...r.counts]])).toEqual([
      ['d1', 'held-out', false, [['g', 2]]],
      ['d2', 'train', true, []],
      ['d3', null, false, []],
    ]);
    expect(readChannelDocuments('x')).toBe(null);
    expect(readChannelDocuments({ documents: 'x' }).byId.size).toBe(0);
  });
});

describe('a report', () => {
  const page = {
    mixUps: [
      { expected: { morphemes: 'gel-iyor', glosses: 'come-PROG' }, predicted: null, count: 3 },
      { expected: 'x', count: 'many' },
    ],
    sentences: [
      {
        documentId: 'd0',
        sentenceId: 's0',
        words: [
          {
            form: 'ev',
            expected: { morphemes: 'ev', glosses: 'house' },
            predicted: { morphemes: 'ev', glosses: 'house' },
            correct: true,
          },
          {
            form: 'gel\tiyor',
            expected: { morphemes: 'gel-iyor', glosses: 'come-PROG' },
            predicted: null,
            correct: false,
          },
          'junk',
        ],
      },
      { documentId: 5, words: 'x' },
    ],
  };

  it('reads sentences and mix-ups, nothing malformed', () => {
    const sentences = reportSentences(page);
    expect(sentences).toHaveLength(2);
    expect(sentences[0].words).toHaveLength(2);
    expect(sentences[1]).toEqual({ documentId: null, sentenceId: null, words: [] });
    expect(reportMixUps(page)).toEqual([
      { expected: { morphemes: 'gel-iyor', glosses: 'come-PROG' }, predicted: null, count: 3 },
    ]);
    expect(reportSentences({ sentences: 'x' })).toEqual([]);
    expect(reportMixUps(null)).toEqual([]);
  });

  it('copies one line per word after an English header', () => {
    const tsv = reportTsv(reportSentences(page), (id) => (id === 'd0' ? 'Frog story' : ''));
    expect(tsv).toBe(
      [
        'document\tsentence\tform\tchecked morphemes\tchecked glosses\tmodel morphemes\tmodel glosses\twrong',
        'Frog story\t1\tev\tev\thouse\tev\thouse\t',
        'Frog story\t1\tgel iyor\tgel-iyor\tcome-PROG\t\t\twrong',
        '',
      ].join('\n'),
    );
  });

  it('lists the scores present, in order, with counts out of their whole', () => {
    const entry = {
      heldOutWords: 56,
      heldOutCorrectWords: 11,
      segmentationCorrectWords: 20,
      glossCorrectAmongSegmentedWords: 12,
      glossMer: 1.3,
      segmentationF1: 0.48,
    };
    expect(scoreMetrics(entry, { heldOutWords: 56, segmentationCorrectWords: 18 })).toEqual([
      { key: 'heldOutCorrectWords', kind: 'count', value: 11, of: 56, incumbent: null },
      {
        key: 'segmentationCorrectWords',
        kind: 'count',
        value: 20,
        of: 56,
        incumbent: { value: 18, of: 56 },
      },
      { key: 'glossCorrectAmongSegmentedWords', kind: 'count', value: 12, of: 20, incumbent: null },
      { key: 'glossMer', kind: 'rate', value: 1.3, of: null, incumbent: null },
      { key: 'segmentationF1', kind: 'share', value: 0.48, of: null, incumbent: null },
    ]);
    // A run scored before these keys, nulls, and nonsense show nothing.
    expect(scoreMetrics({ heldOutWords: 56 }, null)).toEqual([]);
    expect(
      scoreMetrics({
        heldOutWords: 5,
        heldOutCorrectWords: 6,
        segmentationCorrectWords: 9,
        glossMer: null,
        segmentationF1: 1.5,
      }),
    ).toEqual([]);
    expect(scoreMetrics('x')).toEqual([]);
  });
});

describe('a recipe', () => {
  it('groups the rows in the order given, dropping what is not a row', () => {
    expect(
      recipeGroups({
        rows: [
          { group: 'run', key: 'status', value: 'trained' },
          { group: 'code', key: 'plaidModels', value: null },
          { group: 'run', key: 'trigger', value: { x: 1 } },
          { group: 'settings', key: 'history_length', value: 10 },
          { group: 'code', key: 'plaidModelsChanged', value: true },
          { key: 'orphan', value: 1 },
          null,
        ],
      }),
    ).toEqual([
      {
        group: 'run',
        rows: [
          { key: 'status', value: 'trained' },
          { key: 'trigger', value: null },
        ],
      },
      {
        group: 'code',
        rows: [
          { key: 'plaidModels', value: null },
          { key: 'plaidModelsChanged', value: true },
        ],
      },
      { group: 'settings', rows: [{ key: 'history_length', value: 10 }] },
    ]);
    expect(recipeGroups({})).toEqual([]);
  });

  it('makes codes readable by one rule, and leaves ids alone', () => {
    expect(
      [
        'run',
        'heldOutShare',
        'stage.train_retrieval',
        'cwomp.calibration_share',
        'plaidModels',
      ].map(humanizeCode),
    ).toEqual([
      'Run',
      'Held out share',
      'Stage train retrieval',
      'Cwomp calibration share',
      'Plaid models',
    ]);
    expect(['d2', '0f3a-77', 'a-b'].map(humanizeCode)).toEqual(['d2', '0f3a-77', 'a-b']);
  });
});

it('reads a value that is not text as empty, never as [object Object]', () => {
  const [s] = reportSentences({
    sentences: [{ words: [{ form: { a: 1 }, expected: { morphemes: 3, glosses: ['x'] } }] }],
  });
  expect(s.words[0]).toMatchObject({ form: '', expected: { morphemes: '', glosses: '' } });
});

describe('the control service', () => {
  it('is running when discovery lists its id online', () => {
    expect(serviceLive([{ serviceId: 'trained-models' }], 'trained-models')).toBe(true);
    expect(serviceLive([{ serviceId: 'trained-models', online: false }], 'trained-models')).toBe(
      false,
    );
    expect(serviceLive([{ serviceId: 'other' }], 'trained-models')).toBe(false);
    expect(serviceLive('x', 'trained-models')).toBe(false);
    expect(serviceLive([{ serviceId: 'x' }], null)).toBe(false);
  });
});
