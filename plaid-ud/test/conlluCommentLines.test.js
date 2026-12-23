// What a CoNLL-U import does with comment lines and with blocks that hold
// nothing else, read in the sentences it stores and in the file they export as.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ConlluDocument } from '../src/domain/ConlluDocument.js';
import { parseCoNLLU, splitConlluByNewdoc } from '../src/utils/conlluParser.js';
import { getUdLayerInfo } from '../src/utils/udLayerUtils.js';
import { rawDocFromConllu } from './helpers/rawDoc.js';

const row = (id, form, misc = '_') => `${id}\t${form}\t_\tX\t_\t_\t_\t_\t_\t${misc}`;

// The sentences the importer writes, its body and what it says.
async function importOf(lines) {
  const input = lines.join('\n');
  const info = getUdLayerInfo(rawDocFromConllu('1\ta\t_\t_\t_\t_\t_\t_\t_\t_', 'm'));
  const sentences = [];
  let body = null;
  const client = {
    withOperation: (_label, fn) => fn(() => {}),
    documents: { create: async () => ({ id: 'doc-1' }), delete: async () => {} },
    batched: (fn) =>
      fn({
        texts: { create: (_layer, _doc, text) => (body = text) },
        tokens: {
          bulkCreate: (ops) =>
            sentences.push(...ops.filter((op) => op.tokenLayerId === info.sentenceTokenLayer.id)),
        },
        spans: { bulkCreate: () => {} },
        relations: { bulkCreate: () => {} },
      }),
  };
  const out = await ConlluDocument.importFromConllu(client, 'p1', 'm', input, info);
  return { warnings: out.importWarnings, body, metadata: sentences.map((s) => s.metadata ?? {}) };
}

test('a sentence with comments and no word rows does not give them to the next one', async () => {
  const next = ['# sent_id = s3', '# text = Bye now', row(1, 'Bye'), row(2, 'now')];
  for (const rows of [[], ['1.1\tx\t_\t_\t_\t_\t_\t_\t_\t_']]) {
    const { warnings, body, metadata } = await importOf([
      '# sent_id = s2',
      '# text = Not analysed yet',
      '# text_en = two',
      ...rows,
      '',
      ...next,
    ]);
    assert.equal(body, 'Bye now');
    assert.deepEqual(metadata, [{ sent_id: 's3', text: 'Bye now' }]);
    assert.ok(warnings.includes('1 sentence with no word rows dropped.'), warnings.join());
  }
  // At the end of the file too.
  const last = await importOf([...next, '', '# sent_id = s4', '# text = Not yet']);
  assert.deepEqual(last.warnings, ['1 sentence with no word rows dropped.']);
  assert.equal(last.metadata.length, 1);
});

test('a range row with no word rows does not reach the next sentence', () => {
  const { sentences } = parseCoNLLU(
    ['1-2\tdel\t_\t_\t_\t_\t_\t_\t_\t_', '', row(1, 'a'), row(2, 'b')].join('\n'),
  );
  assert.deepEqual(sentences[0].multiWordTokens, []);
});

test('comments that name no sentence go with the next one', async () => {
  const { warnings, metadata } = await importOf(['# licence = CC BY', '', row(1, 'a')]);
  assert.deepEqual(metadata, [{ licence: 'CC BY' }]);
  assert.deepEqual(warnings, []);
});

const exported = (lines) =>
  new ConlluDocument({ raw: rawDocFromConllu(lines.join('\n'), 'd') }).toConllu().split('\n');

test('a comment with an empty value stores nothing', async () => {
  const lines = ['# sent_id = a', '# text_en =', '# note = ', '# text =', row(1, 'Hi')];
  const { warnings, body, metadata } = await importOf(lines);
  assert.deepEqual(metadata, [{ sent_id: 'a' }]);
  assert.equal(body, 'Hi');
  assert.deepEqual(warnings, []);
  assert.deepEqual(exported(lines).slice(1, 4), ['# sent_id = a', '# text = Hi', row(1, 'Hi')]);
});

test('a bare # text or # sent_id line imports as a sentence without one', async () => {
  const { body, metadata } = await importOf(['# text', '# sent_id', row(1, 'Hi'), row(2, 'you')]);
  assert.equal(body, 'Hi you');
  assert.deepEqual(metadata, [{}]);
});

test('a plain comment with an = in it is kept whole and exported as it was', () => {
  const plain = [
    '# = a heading =',
    '# see http://x.org/?id=5',
    '# text_en: to be sweet. (=She sweetened it)',
  ];
  const lines = [...plain, '#speaker=A', '# note = a=b', row(1, 'Hi')];
  assert.deepEqual(parseCoNLLU(lines.join('\n')).sentences[0].metadata, {
    '= a heading =': true,
    'see http://x.org/?id=5': true,
    'text_en: to be sweet. (=She sweetened it)': true,
    speaker: 'A',
    note: 'a=b',
  });
  const out = exported(lines);
  for (const line of [...plain, '# speaker = A', '# note = a=b'])
    assert.ok(out.includes(line), line);
});

// The server refuses a metadata key of over 200 characters or with a control
// character in it, and with it the whole document.
test('a comment the server cannot hold as a name does not stop the import', async () => {
  const { warnings, metadata } = await importOf([
    `# ${'x'.repeat(200)}`,
    `# ${'y'.repeat(201)}`,
    `# ${'z'.repeat(201)} = v`,
    '# visual-style 1\tbgColor:blue',
    row(1, 'Hi'),
  ]);
  assert.deepEqual(metadata, [{ ['x'.repeat(200)]: true, 'visual-style 1 bgColor:blue': true }]);
  assert.deepEqual(warnings, [
    '2 comment lines dropped: a comment with no value, or a comment’s name, holds at most 200 characters.',
  ]);
});

test('comment lines right above a later newdoc go with the sentence below it', () => {
  const chunks = splitConlluByNewdoc(
    [
      '# newdoc id = d1',
      '# sent_id = s1',
      row(1, 'Hi'),
      '',
      '# sent_id = s2',
      '# text_en = Bye',
      '# newdoc id = d2',
      '# text = Yo',
      row(1, 'Yo'),
    ].join('\n'),
  );
  assert.deepEqual(
    chunks.map((c) => [c.id, parseCoNLLU(c.text).sentences.map((s) => s.metadata)]),
    [
      ['d1', [{ sent_id: 's1' }]],
      ['d2', [{ sent_id: 's2', text_en: 'Bye', text: 'Yo' }]],
    ],
  );
});

test('a newdoc line with an empty id still begins a document', () => {
  const block = ['# newdoc id =', row(1, 'Hi'), ''];
  assert.deepEqual(
    splitConlluByNewdoc([...block, ...block].join('\n')).map((c) => c.id),
    [null, null],
  );
});

test('a tab in a comment value is exported as a tab', () => {
  const lines = ['# gloss = the dog\tbarks', '# text = a', row(1, 'a')];
  assert.ok(exported(lines).includes('# gloss = the dog\tbarks'));
  assert.equal(
    parseCoNLLU(exported(lines).join('\n')).sentences[0].metadata.gloss,
    'the dog\tbarks',
  );
});
