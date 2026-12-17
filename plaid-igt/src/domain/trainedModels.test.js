import { describe, it, expect } from 'vitest';
import {
  alignedGlosses,
  characterDiff,
  speechSegments,
  speechTsv,
  controlServiceId,
  documentRows,
  findTraining,
  heldOutDocumentIds,
  historyRows,
  humanizeCode,
  modelScore,
  baselineScore,
  modelTasks,
  nextTraining,
  overridesValue,
  readChannelDocuments,
  readSplit,
  readSplitOverrides,
  readTrainedModelsStatus,
  readTrainings,
  recipeTsv,
  trainingDetails,
  reportMixUps,
  reportSentences,
  reportTsv,
  scoreMetrics,
  controlService,
  entryScores,
  fieldLanguage,
  fieldSwitchesValue,
  fieldsSwitchedOn,
  isTranslationReport,
  scoreOf,
  translationSentences,
  translationTsv,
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
    expect(readTrainedModelsStatus({})).toBe(null);
    expect(readTrainedModelsStatus(undefined)).toBe(null);
    expect(readTrainedModelsStatus(config({ version: 1, fields: {} }))).toBe(null);
    expect(readTrainedModelsStatus(config({ version: 2 }))).toBe(null);
    expect(readTrainedModelsStatus(config({ version: 2, units: [] }))).toBe(null);
    expect(readTrainedModelsStatus(config(v2({})))).not.toBe(null);
    expect(controlServiceId(readTrainedModelsStatus(config(v2({}))))).toBe('trained-models');
    expect(controlServiceId({ serviceId: 7 })).toBe(null);
  });

  it('reads a field as on only when its id maps to exactly true, and the old switch as all off', () => {
    const on = (v) => [...fieldsSwitchedOn({ igt: { trainedModels: v } })];
    expect(on({ fields: { g: true, h: false, t: 'yes', u: 1 } })).toEqual(['g']);
    expect(on({ enabled: true })).toEqual([]);
    expect(on({ fields: ['g'] })).toEqual([]);
    expect([...fieldsSwitchedOn({})]).toEqual([]);
  });

  it('writes the whole key, sorted, the fields switched off left out', () => {
    expect(
      fieldSwitchesValue(new Set(['t', 'g']), [
        ['g', false],
        ['a', true],
      ]),
    ).toEqual({ fields: { a: true, t: true } });
    expect(fieldSwitchesValue(new Set(['g']), [['g', false]])).toEqual({ fields: {} });
  });

  it("reads a field's confirmed language from its layer as the project reads now", () => {
    const p = {
      textLayers: [
        {
          tokenLayers: [
            {
              spanLayers: [
                { id: 'tr', config: { igt: { language: 'pt-BR' } } },
                { id: 'x', config: { igt: { language: '' } } },
                { id: 'y', config: { igt: { language: 7 } } },
              ],
            },
          ],
        },
      ],
    };
    expect(['tr', 'x', 'y', 'none'].map((id) => fieldLanguage(p, id))).toEqual([
      'pt-BR',
      null,
      null,
      null,
    ]);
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

describe('alignedGlosses', () => {
  it('pairs each word with its gloss, a ? gloss empty', () => {
    expect(alignedGlosses('kedi geliyor', 'cat ?')).toEqual([
      { word: 'kedi', gloss: 'cat' },
      { word: 'geliyor', gloss: '' },
    ]);
  });
  it('is null where the counts differ or there are no glosses', () => {
    expect(alignedGlosses('kedi geliyor', 'cat come PROG')).toBe(null);
    expect(alignedGlosses('kedi geliyor', null)).toBe(null);
    expect(alignedGlosses('kedi geliyor', '')).toBe(null);
  });
});

describe('translation', () => {
  const p = (units) => ({
    config: config(v2(units)),
    textLayers: [
      {
        config: { plaid: { role: 'baseline' } },
        tokenLayers: [
          { spanLayers: [field('g', 'Gloss')] },
          {
            spanLayers: [{ id: 't', name: 'Translation', config: { igt: { scope: 'Sentence' } } }],
          },
        ],
      },
    ],
  });

  it('puts translation before gloss, with its main score and language', () => {
    const tasks = modelTasks(
      p({
        g: { task: 'gloss', layerId: 'g', state: 'ready', history: [] },
        t: {
          task: 'translation',
          layerId: 't',
          state: 'ready',
          mainScore: 'chrf',
          language: 'en',
          history: [{ runId: 'r', trigger: 'language-changed', scores: [] }],
        },
        gone: { task: 'translation', layerId: 'nope', state: 'ready', history: [] },
      }),
    );
    expect(tasks.map((g) => g.task)).toEqual(['translation', 'gloss']);
    expect(tasks[0].units.map((u) => [u.unitId, u.name, u.mainScore, u.language])).toEqual([
      ['t', 'Translation', 'chrf', 'en'],
    ]);
    expect(tasks[0].units[0].history[0].trigger).toBe('language-changed');
    expect(tasks[1].units[0].mainScore).toBe(null);
  });

  it('reads a list of scores in order, dropping what is not a score', () => {
    const entry = {
      scores: [
        { key: 'chrf', value: 41.37 },
        { key: 'bleu', value: null },
        { key: 'new', value: 3 },
        { key: '', value: 1 },
        { value: 2 },
        { key: 'inf', value: Infinity },
        'x',
      ],
    };
    expect(entryScores(entry)).toEqual([
      { key: 'chrf', value: 41.37 },
      { key: 'new', value: 3 },
    ]);
    expect(scoreOf(entry, 'chrf')).toEqual({ key: 'chrf', value: 41.37 });
    expect(scoreOf(entry, 'bleu')).toBe(null);
    expect(entryScores({ scores: 'x' })).toEqual([]);
  });

  it('reads a translation report and copies it as tab-separated text', () => {
    const page = {
      task: 'translation',
      sentences: [
        {
          documentId: 'd',
          sentenceId: 's',
          position: 2,
          source: 'ev\tgeliyor',
          glosses: 'house come',
          reference: 'it comes home',
          prediction: 'he comes home',
          chrf: 63.25,
        },
        { documentId: 'd', position: 0, source: 5, glosses: '', prediction: null, chrf: 'x' },
      ],
    };
    expect(isTranslationReport(page)).toBe(true);
    expect(isTranslationReport({})).toBe(false);
    const rows = translationSentences(page);
    expect(rows[1]).toEqual({
      documentId: 'd',
      sentenceId: null,
      position: null,
      source: '',
      glosses: null,
      reference: '',
      prediction: '',
      chrf: null,
    });
    expect(translationTsv(rows, (id) => `Doc ${id}`).split('\n')).toEqual([
      'document\tsentence\tsource\tglosses\tcorrect translation\tmodel translation\tchrF',
      'Doc d\t2\tev geliyor\thouse come\tit comes home\the comes home\t63.3',
      'Doc d\t\t\t\t\t\t',
      '',
    ]);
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
    expect(online.map((r) => [r.id, r.side, r.waiting, r.counts && [...r.counts]])).toEqual([
      ['d1', 'held-out', false, [['g', 2]]],
      ['d2', 'train', true, []],
      // Not counted by the last pass: no count, not a 0.
      ['d3', null, false, null],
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
    expect(sentences[1]).toEqual({ documentId: null, sentenceId: null, position: null, words: [] });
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
        'document\tsentence\tform\tcorrect morphemes\tcorrect glosses\tmodel morphemes\tmodel glosses\twrong',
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
  it('reads the method and its own settings only, the data in numbers, and the versions last', () => {
    const answer = {
      rows: [
        { group: 'run', key: 'trigger', value: 'held-out-changed' },
        { group: 'run', key: 'dataDigest', value: 'abc' },
        { group: 'unit', key: 'task', value: 'translation' },
        { group: 'unit', key: 'language', value: 'en' },
        { group: 'plugin', key: 'id', value: 'nllb' },
        { group: 'plugin', key: 'version', value: '2' },
        { group: 'code', key: 'python', value: '3.12.1' },
        { group: 'settings', key: 'history_length', value: 10 },
        { group: 'settings', key: 'cwomp.epochs', value: 30 },
        { group: 'settings', key: 'nllb.epochs', value: 4 },
        { group: 'split', key: 'unit', value: 'document' },
        { group: 'split', key: 'heldOutShare', value: 0.1 },
        { group: 'split', key: 'eligibleSentences', value: 64 },
        { group: 'split', key: 'trainSentences', value: 58 },
        { group: 'split', key: 'heldOutSentences', value: 6 },
        { group: 'split', key: 'heldOutIds', value: 2 },
        { group: 'split.overrides', key: 'd2', value: 'held-out' },
        { group: 'split.overrides', key: 'd1', value: 'train' },
        { group: 'model', key: 'baseModel', value: 'nllb-600m' },
        { group: 'libraries', key: 'torch', value: '2.4' },
        { key: 'orphan', value: 1 },
      ],
    };
    expect(trainingDetails(answer)).toEqual({
      plugin: 'nllb',
      trigger: 'held-out-changed',
      language: 'en',
      split: {
        unit: 'document',
        share: 0.1,
        eligible: 64,
        train: 58,
        test: 6,
        testDocuments: 2,
        tooFew: false,
      },
      overrides: { train: ['d1'], test: ['d2'] },
      method: [
        { key: 'epochs', value: 4 },
        { key: 'model.baseModel', value: 'nllb-600m' },
      ],
      versions: [
        { key: 'plugin.version', value: '2' },
        { key: 'python', value: '3.12.1' },
        { key: 'torch', value: '2.4' },
      ],
    });
    expect(trainingDetails({})).toBe(null);
    // A field split by sentence because its test documents held too few of its sentences.
    const few = trainingDetails({
      rows: [
        { group: 'split', key: 'unit', value: 'sentence' },
        { group: 'split', key: 'tooFewHeldOut', value: true },
      ],
    });
    expect([few.split.unit, few.split.tooFew]).toEqual(['sentence', true]);
    expect(recipeTsv(answer).split('\n').slice(0, 2)).toEqual([
      'group\tkey\tvalue',
      'run\ttrigger\theld-out-changed',
    ]);
    // The full record keeps every row the view leaves out, all but the
    // malformed one, in order.
    const copied = recipeTsv(answer).trimEnd().split('\n').slice(1);
    expect(copied).toEqual(
      answer.rows.filter((r) => r.group).map((r) => `${r.group}\t${r.key}\t${r.value}`),
    );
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
  it('is the one the status names, online', () => {
    const named = { serviceId: 'trained-models' };
    expect(controlService([named], 'trained-models')).toBe(named);
    expect(controlService([{ serviceId: 'trained-models', online: false }], 'trained-models')).toBe(
      null,
    );
    expect(controlService([{ serviceId: 'other' }], 'trained-models')).toBe(null);
    expect(controlService('x', 'trained-models')).toBe(null);
  });

  it('is, before any status names one, the one that says it answers host', () => {
    const control = { serviceId: 'c', online: true, extras: { host: 1 } };
    expect(controlService([{ serviceId: 'parser' }, control], null)).toBe(control);
    expect(controlService([{ serviceId: 'parser' }], null)).toBe(null);
    expect(controlService([{ ...control, online: false }], null)).toBe(null);
    // The status's id wins: another service answering host is not it.
    expect(controlService([control], 'trained-models')).toBe(null);
  });
});

describe('speech-to-text', () => {
  it('is the time-alignment layer by role, first, with its direction and licence', () => {
    const p = project(
      v2({
        al: {
          task: 'speech-to-text',
          layerId: 'al',
          state: 'ready',
          mainScore: 'cer',
          mainScoreBetter: 'lower',
          about: { name: 'MMS', licence: 'CC-BY-NC 4.0' },
          history: [],
        },
        other: { task: 'speech-to-text', layerId: 'g', state: 'ready', history: [] },
        g: { task: 'gloss', layerId: 'g', state: 'ready', mainScoreBetter: 'up', history: [] },
      }),
    );
    p.textLayers[0].tokenLayers.push({
      id: 'al',
      name: 'Segments',
      config: { plaid: { role: 'time-alignment' } },
    });
    const tasks = modelTasks(p);
    expect(tasks.map((g) => [g.task, g.units.map((u) => u.unitId)])).toEqual([
      ['speech-to-text', ['al']],
      ['gloss', ['g']],
    ]);
    const [unit] = tasks[0].units;
    expect(unit).toMatchObject({ name: 'Segments', layerId: 'al', mainScoreBetter: 'lower' });
    expect(unit.about.licence).toBe('CC-BY-NC 4.0');
    expect(tasks[1].units[0].mainScoreBetter).toBe(null);
    p.textLayers[0].tokenLayers.at(-1).config.plaid.role = 'word';
    expect(modelTasks(p).map((g) => g.task)).toEqual(['gloss']);
  });

  const join = (runs) => runs.map((r) => r.text).join('');

  it('marks the characters the model left out, replaced or added, by one fixed alignment', () => {
    const d = characterDiff('ev geliyor', 'ev geliyo');
    expect(d.reference).toEqual([
      { text: 'ev geliyo', changed: false },
      { text: 'r', changed: true },
    ]);
    expect(d.prediction).toEqual([{ text: 'ev geliyo', changed: false }]);
    const e = characterDiff('kitap', 'katapl');
    expect(e.reference.filter((r) => r.changed).map((r) => r.text)).toEqual(['i']);
    expect(e.prediction.filter((r) => r.changed).map((r) => r.text)).toEqual(['a', 'l']);
    expect(join(e.reference)).toBe('kitap');
    expect(join(e.prediction)).toBe('katapl');
    // By code point: a letter outside the basic plane is one character.
    expect(characterDiff('a𝔸b', 'a𝔹b').reference).toEqual([
      { text: 'a', changed: false },
      { text: '𝔸', changed: true },
      { text: 'b', changed: false },
    ]);
    expect(characterDiff('x'.repeat(600), 'y'.repeat(600))).toBe(null);
  });

  it('marks a letter whole where only its combining mark differs', () => {
    // मैं against में: the vowel sign differs, the nasal sign does not.
    const d = characterDiff('\u092E\u0948\u0902', '\u092E\u0947\u0902');
    expect(d.reference).toEqual([{ text: '\u092E\u0948\u0902', changed: true }]);
    expect(d.prediction).toEqual([{ text: '\u092E\u0947\u0902', changed: true }]);
    const e = characterDiff('ab\u0301c', 'abc');
    expect(e.reference).toEqual([
      { text: 'a', changed: false },
      { text: 'b\u0301', changed: true },
      { text: 'c', changed: false },
    ]);
    expect(e.prediction).toEqual([{ text: 'abc', changed: false }]);
  });

  it('with case ignored marks no difference of case alone and keeps the texts as they are', () => {
    const d = characterDiff('Kafo Nu', 'kafo nU', true);
    expect(d.reference).toEqual([{ text: 'Kafo Nu', changed: false }]);
    expect(d.prediction).toEqual([{ text: 'kafo nU', changed: false }]);
    expect(characterDiff('Kafo', 'kafa', true).reference).toEqual([
      { text: 'Kaf', changed: false },
      { text: 'o', changed: true },
    ]);
    // İ lowercases to two characters, so it differs from i: only it is marked.
    expect(characterDiff('İstanbul Kafo', 'istanbul kafo', true).reference).toEqual([
      { text: 'İ', changed: true },
      { text: 'stanbul Kafo', changed: false },
    ]);
    // A final sigma is the capital's other lowercase: no mark.
    expect(characterDiff('ΟΔΟΣ', 'οδος', true).reference).toEqual([
      { text: 'ΟΔΟΣ', changed: false },
    ]);
    // As the CER with case ignored folds case: the dotless ı is not i, ß is ss.
    expect(characterDiff('kız', 'kiz', true).reference).toEqual([
      { text: 'k', changed: false },
      { text: 'ı', changed: true },
      { text: 'z', changed: false },
    ]);
    const s = characterDiff('Straße', 'STRASSE', true);
    expect(s.reference).toEqual([{ text: 'Straße', changed: false }]);
    expect(s.prediction).toEqual([{ text: 'STRASSE', changed: false }]);
    expect(characterDiff('Straße', 'STRASE', true).reference).toEqual([
      { text: 'Stra', changed: false },
      { text: 'ß', changed: true },
      { text: 'e', changed: false },
    ]);
  });

  it('reads a report page and copies it as tab-separated text', () => {
    const rows = speechSegments({
      segments: [
        {
          documentId: 'd1',
          segmentId: 's',
          start: 1.5,
          end: 3,
          reference: 'a\tb',
          prediction: null,
          cer: 0.25,
        },
        'junk',
        { documentId: 'd2', start: -1, cer: 'x' },
      ],
    });
    expect(rows[0]).toEqual({
      documentId: 'd1',
      segmentId: 's',
      start: 1.5,
      end: 3,
      reference: 'a\tb',
      prediction: '',
      cer: 0.25,
      cerIgnoringCase: null,
    });
    expect(rows[1]).toMatchObject({ start: null, end: null, cer: null, reference: '' });
    expect(speechTsv(rows, (id) => (id === 'd1' ? 'Frog' : ''))).toBe(
      'document\tstart\tend\tcorrect transcription\tmodel transcription\tCER\n' +
        'Frog\t1.50\t3.00\ta b\t\t25.0\n' +
        '\t\t\t\t\t\n',
    );
    // With case ignored, the CER with case ignored, blank where there is none.
    expect(speechTsv([{ ...rows[0], cerIgnoringCase: 0.1 }], () => 'Frog', true)).toBe(
      'document\tstart\tend\tcorrect transcription\tmodel transcription\tCER\n' +
        'Frog\t1.50\t3.00\ta b\t\t10.0\n',
    );
  });
});

describe('readTrainings', () => {
  it('reads the trainings waiting or under way, first per unit, and nothing malformed', () => {
    const t = readTrainings({
      trainings: [
        {
          unitId: 'g1',
          runId: 'r9',
          state: 'training',
          startedAt: '2026-12-14T07:00:00Z',
          trainSentences: 18,
        },
        {
          unitId: 'tr',
          runId: 'r10',
          state: 'waiting',
          askedAt: '2026-12-14T07:01:00Z',
          trigger: 'asked',
        },
        { unitId: 'g1', runId: 'r11', state: 'waiting' },
        { unitId: 'g2', runId: 'r12', state: 'trained' },
        { runId: 'r13', state: 'waiting' },
        'nonsense',
      ],
      otherProject: { since: '2026-12-14T06:00:00Z' },
    });
    expect(t.list.map((e) => e.runId)).toEqual(['r9', 'r10', 'r11']);
    expect(t.byUnit.get('g1')).toMatchObject({
      runId: 'r9',
      state: 'training',
      trainSentences: 18,
    });
    expect(t.byUnit.get('tr')).toMatchObject({ askedAt: '2026-12-14T07:01:00Z', trigger: 'asked' });
    expect(t.otherProject).toEqual({ since: '2026-12-14T06:00:00Z' });
    expect(readTrainings({})).toMatchObject({ list: [], otherProject: null });
    expect(readTrainings(null).byUnit.size).toBe(0);
  });

  it('reads how many are ahead of a waiting training, null where the server does not say', () => {
    const t = readTrainings({
      trainings: [
        { unitId: 'g1', runId: 'r1', state: 'training', ahead: 4 },
        { unitId: 'g2', runId: 'r2', state: 'waiting', ahead: 1 },
        { unitId: 'tr', runId: 'r3', state: 'waiting', ahead: 2 },
        { unitId: 'g3', runId: 'r4', state: 'waiting' },
        { unitId: 'g4', runId: 'r5', state: 'waiting', ahead: -1 },
      ],
    });
    expect(t.list.map((e) => e.ahead)).toEqual([null, 1, 2, null, null]);
  });
});

describe('baselineScore', () => {
  it('reads the baseline and the model on the words it cannot answer', () => {
    const entry = {
      heldOutWords: 96,
      baselineCorrectWords: 48,
      baselineUnansweredWords: 30,
      correctOnBaselineUnansweredWords: 12,
    };
    expect(baselineScore(entry)).toEqual({
      right: 48,
      words: 96,
      share: 0.5,
      unanswered: { right: 12, words: 30, share: 0.4 },
    });
    expect(baselineScore({ ...entry, baselineUnansweredWords: 0 }).unanswered).toBe(null);
    expect(
      baselineScore({ ...entry, correctOnBaselineUnansweredWords: undefined }).unanswered,
    ).toBe(null);
    expect(baselineScore({ ...entry, correctOnBaselineUnansweredWords: 31 }).unanswered).toBe(null);
  });

  it('is null with no baseline, or counts that do not add up', () => {
    expect(baselineScore({ heldOutWords: 96, heldOutCorrectWords: 70 })).toBe(null);
    expect(baselineScore({ heldOutWords: 96, baselineCorrectWords: 97 })).toBe(null);
    expect(baselineScore(null)).toBe(null);
  });
});
