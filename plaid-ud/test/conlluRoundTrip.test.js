// Exemplar round-trip test: CoNLL-U in → (parse → hierarchy → materialized
// document, via test/helpers/rawDoc.js, which mirrors importFromConllu's
// writes) → ConlluDocument.toConllu() out. Run with `npm test`.
//
// Note the EXPECTED text is not byte-identical to the INPUT — the exporter has
// deliberate conventions: it emits `# newdoc id` from the document name,
// synthesizes a `# sent_id` when the sentence carries none (INPUT here has
// none; an imported one is kept and re-emitted verbatim), and fills DEPS
// with `head:deprel`. Everything annotation-bearing must survive: the MWT
// bracket line with its surface form, per-row LEMMA/UPOS/XPOS/FEATS, heads
// and deprels (root encoded as a Lemma-span self-loop).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ConlluDocument } from '../src/domain/ConlluDocument.js';
import { rawDocFromConllu } from './helpers/rawDoc.js';
import { parseCoNLLU, splitConlluByNewdoc } from '../src/utils/conlluParser.js';

const conllu = (lines) => lines.join('\n');

const INPUT = conllu([
  '# text = del perro',
  '1-2\tdel\t_\t_\t_\t_\t_\t_\t_\t_',
  '1\tde\tde\tADP\t_\t_\t3\tcase\t_\t_',
  '2\tel\tel\tDET\t_\tDefinite=Def|PronType=Art\t3\tdet\t_\t_',
  '3\tperro\tperro\tNOUN\tNN\tGender=Masc|Number=Sing\t0\troot\t_\t_',
]);

// The export ends its last sentence with a blank line and the file with a
// newline, as CoNLL-U asks (L3-UD-LIVE-2).
const EXPECTED = conllu([
  '# newdoc id = rt-doc',
  '# sent_id = rt-doc-1',
  '# text = del perro',
  '1-2\tdel\t_\t_\t_\t_\t_\t_\t_\t_',
  '1\tde\tde\tADP\t_\t_\t3\tcase\t3:case\t_',
  '2\tel\tel\tDET\t_\tDefinite=Def|PronType=Art\t3\tdet\t3:det\t_',
  '3\tperro\tperro\tNOUN\tNN\tGender=Masc|Number=Sing\t0\troot\t0:root\t_',
  '',
  '',
]);

test('CoNLL-U survives the parse → document → export round trip', () => {
  const doc = new ConlluDocument({ raw: rawDocFromConllu(INPUT, 'rt-doc') });
  assert.equal(doc.toConllu(), EXPECTED);
});

test('export is a fixpoint: re-importing the export reproduces it', () => {
  const doc = new ConlluDocument({ raw: rawDocFromConllu(EXPECTED, 'rt-doc') });
  assert.equal(doc.toConllu(), EXPECTED);
});

test('an incoming `# sent_id` survives import and is re-emitted verbatim', () => {
  // The synthesized id for this sentence would be `rt-doc-1`; a stored one
  // must win, which is what lets a caller join a second layer of data onto an
  // already-imported treebank by sent_id.
  const withSentId = conllu([
    '# sent_id = ud-train-4217',
    '# text = del perro',
    '1-2\tdel\t_\t_\t_\t_\t_\t_\t_\t_',
    '1\tde\tde\tADP\t_\t_\t3\tcase\t_\t_',
    '2\tel\tel\tDET\t_\tDefinite=Def|PronType=Art\t3\tdet\t_\t_',
    '3\tperro\tperro\tNOUN\tNN\tGender=Masc|Number=Sing\t0\troot\t_\t_',
  ]);
  const doc = new ConlluDocument({ raw: rawDocFromConllu(withSentId, 'rt-doc') });
  const out = doc.toConllu();
  assert.ok(out.includes('# sent_id = ud-train-4217'), out);
  assert.ok(!out.includes('# sent_id = rt-doc-1'), out);
  // And it stays put on a second pass.
  assert.equal(new ConlluDocument({ raw: rawDocFromConllu(out, 'rt-doc') }).toConllu(), out);
});

test('a document whose project is not set up for UD exports a sentinel, and builds no rows', () => {
  // The row model needs the layers the document is missing, so the export has
  // to answer before it is asked for. This held until `buildConllu` moved out
  // of the class and the call site started evaluating `sentences` as an
  // argument.
  const raw = rawDocFromConllu(INPUT, 'rt-doc');
  const morphemeLayer = raw.textLayers[0].tokenLayers[2];
  morphemeLayer.spanLayers = morphemeLayer.spanLayers.filter((l) => l.id !== 'upos-layer');

  const doc = new ConlluDocument({ raw });
  let built = 0;
  doc._buildSentences = () => {
    built += 1;
    return [];
  };

  assert.equal(doc.toConllu(), '# This project is not fully set up for UD.');
  assert.equal(built, 0);
});

test('a value carrying a tab or a newline still exports a file that re-parses', () => {
  // CoNLL-U has no escape of its own: a tab makes an eleven-column row and a
  // newline makes a bare line. The UI's inputs are single-line, but the API,
  // the assistant and the Text Editor all write here.
  const doc = new ConlluDocument({ raw: rawDocFromConllu(INPUT, 'a\nb\tc') });
  const text = doc.toConllu();
  assert.ok(!/^# newdoc id = a$/m.test(text), text.split('\n')[0]);
  assert.match(text.split('\n')[0], /# newdoc id = a b c/);
  assert.doesNotThrow(() => parseCoNLLU(text));
});

test('a document whose name has a space round-trips with its name and valid sent_ids', () => {
  // The import names a document from `# newdoc id`, so that line keeps the
  // space. The sent_ids the export makes up take an underscore, and a second
  // import keeps them as stored, so export, import, export is the same file.
  const first = new ConlluDocument({ raw: rawDocFromConllu(INPUT, 'Ten sentences') }).toConllu();
  assert.equal(first.split('\n')[0], '# newdoc id = Ten sentences');
  assert.ok(first.includes('\n# sent_id = Ten_sentences-1\n'), first);
  const [chunk] = splitConlluByNewdoc(first);
  assert.equal(chunk.id, 'Ten sentences');
  const again = new ConlluDocument({ raw: rawDocFromConllu(chunk.text, chunk.id) }).toConllu();
  assert.equal(again, first);
  // A file exported before, with the space in its sent_id, still imports and
  // keeps that id as stored.
  const old = first.replace('Ten_sentences-1', 'Ten sentences-1');
  const [oldChunk] = splitConlluByNewdoc(old);
  assert.equal(
    new ConlluDocument({ raw: rawDocFromConllu(oldChunk.text, oldChunk.id) }).toConllu(),
    old,
  );
});

// REV-U3-2: `# newpar` and `# newpar id = …` are sentence comments. They
// stay on their sentences, and the file is still one document.
test('newpar and newpar id stay on their sentences, in one document', () => {
  const input = conllu([
    '# newpar id = p1',
    '# text = del perro',
    '1-2\tdel\t_\t_\t_\t_\t_\t_\t_\t_',
    '1\tde\tde\tADP\t_\t_\t3\tcase\t_\t_',
    '2\tel\tel\tDET\t_\t_\t3\tdet\t_\t_',
    '3\tperro\tperro\tNOUN\t_\t_\t0\troot\t_\t_',
    '',
    '# newpar',
    '# text = ladra',
    '1\tladra\tladrar\tVERB\t_\t_\t0\troot\t_\t_',
    '',
    '# newpar id = p3',
    '# text = sí',
    '1\tsí\tsí\tINTJ\t_\t_\t0\troot\t_\t_',
  ]);
  const out = new ConlluDocument({ raw: rawDocFromConllu(input, 'rt-doc') }).toConllu();
  const blocks = out.trim().split('\n\n');
  assert.equal(blocks.length, 3, out);
  assert.ok(blocks[0].split('\n').includes('# newpar id = p1'), out);
  assert.ok(blocks[1].split('\n').includes('# newpar'), out);
  assert.ok(blocks[2].split('\n').includes('# newpar id = p3'), out);
  assert.equal(splitConlluByNewdoc(out).length, 1);
  assert.equal(new ConlluDocument({ raw: rawDocFromConllu(out, 'rt-doc') }).toConllu(), out);
});

// Its text is not its form, so the form is kept beside it and written back.
test('a multi-word token whose form is not in # text is exported with its form', () => {
  const file = [
    '# newdoc id = d',
    '# sent_id = s1',
    '# text = Vamos nos al mar',
    '1-2\tVámonos\t_\t_\t_\t_\t_\t_\t_\t_',
    '1\tVamos\tir\tVERB\t_\t_\t0\troot\t0:root\t_',
    '2\tnos\tnos\tPRON\t_\t_\t1\tobj\t1:obj\t_',
    '3-4\tal\t_\t_\t_\t_\t_\t_\t_\t_',
    '3\ta\ta\tADP\t_\t_\t5\tcase\t5:case\t_',
    '4\tel\tel\tDET\t_\t_\t5\tdet\t5:det\t_',
    '5\tmar\tmar\tNOUN\t_\t_\t1\tobl\t1:obl\t_',
    '',
    '',
  ].join('\n');
  const doc = new ConlluDocument({ raw: rawDocFromConllu(file, 'd') });
  const row = doc
    .toConllu()
    .split('\n')
    .find((l) => l.startsWith('1-2\t'));
  assert.equal(row.split('\t')[1], 'Vámonos');
  assert.ok(doc.toConllu().includes('\n3-4\tal\t'));
  const [, said] = doc.conlluLosses();
  assert.match(said, /“Vámonos” for “Vamos”/);
  // Once its text is edited, the row says the text, as for any other token.
  const raw = rawDocFromConllu(file, 'd');
  raw.textLayers[0].text.body = raw.textLayers[0].text.body.replace('Vamos', 'Vemos');
  const edited = new ConlluDocument({ raw }).toConllu();
  assert.ok(edited.includes('\n1-2\tVemos\t'), edited);
});
