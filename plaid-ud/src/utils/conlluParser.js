/**
 * Parse CoNLL-U format text into structured data
 * Filters out ellipsis tokens (IDs like "4.1") but captures multi-word tokens (IDs like "1-3")
 */

// Token offsets are Unicode CODE POINTS, so locate/measure forms in code points
// (cpLength, and code-point offsets kept beside UTF-16 ones), not the UTF-16 indexOf / .length.
import { composeText, cpLength } from '@larc-iu/plaid-client';
import { parseDeps } from '../domain/enhancedGraph.js';
import { isInvisible } from './basicTokenize.js';
// By its real path: the `node --test` suite has no `@ui` alias.
import { t } from '../../../plaid-ui/src/lib/i18n.js';

// Split a CoNLL-U file into one chunk per `# newdoc[ id = X]` block, so a single
// uploaded file containing multiple documents becomes multiple Plaid documents.
// The marker line itself is dropped (its `id` becomes the document name; `parseCoNLLU`
// ignores `# newdoc id` anyway, and a bare `# newdoc` would otherwise leak into
// sentence metadata). A file with no marker yields a single `{ id: null }` chunk.
// Returns: [{ id: string|null, text: string }] with empty chunks removed.
export function splitConlluByNewdoc(text) {
  const re = /^#\s*newdoc(?:\s+id\s*=\s*(.*?))?\s*$/;
  const docs = [];
  let cur = null;
  for (const line of text.split('\n')) {
    const m = line.match(re);
    if (m) {
      // Comment lines right above the marker belong to the sentence below it.
      const lines = [];
      while (/^\s*#/.test(cur?.lines.at(-1) ?? '')) lines.unshift(cur.lines.pop());
      cur = { id: m[1] ? m[1].trim() : null, lines };
      docs.push(cur);
      continue;
    }
    if (!cur) {
      cur = { id: null, lines: [] };
      docs.push(cur);
    }
    cur.lines.push(line);
  }
  // Comment lines before the first `# newdoc id` (a licence, CoNLL-U Plus's
  // `# global.columns`) are no document of their own: they go with the first
  // one, whose first sentence takes them as fields.
  if (docs.length > 1 && docs[0].id === null && docs[0].lines.every((l) => /^\s*(#|$)/.test(l))) {
    docs[1].lines.unshift(...docs.shift().lines);
  }
  return (
    docs
      // Line breaks alone are cut off: a row can end in the tab before an empty
      // last column.
      .map((d) => ({ id: d.id, text: d.lines.join('\n').replace(/^[\r\n]+|[\r\n]+$/g, '') }))
      .filter((d) => d.text.trim().length > 0)
  );
}

// Where a refusal points: the sentence's number in the document and its
// sent_id when it has one, which is what a person can search the file for.
// Where a refusal is: the sentence's number, and its sent_id when it has
// one, as the values of a message that says "in sentence 2 (sent_id x-2)".
const sentenceName = (n, metadata) =>
  typeof metadata?.sent_id === 'string'
    ? { n, named: 'yes', sentId: metadata.sent_id }
    : { n, named: 'no', sentId: '' };

// The longest name of a comment, or comment with no `=`, that the server takes
// as a metadata key (max-metadata-key-length in core's sql/metadata.clj). It
// takes no control character in one either.
const MAX_KEY_LENGTH = 200;

// An ID, a HEAD or a range bound is digits and nothing else. parseInt alone
// read `2a` as 2 and `1.5` as 1.
const wholeNumber = (v) => (/^\d+$/.test(v) ? Number(v) : NaN);

const hasSpaceAfterNo = (misc) => (misc || '').split('|').includes('SpaceAfter=No');
// Whether a row's MISC holds anything the import drops: every value but
// `SpaceAfter=No`, which the body holds (see the word rows below) but on a
// sentence's last token (endBlock).
const dropsMisc = (misc) =>
  (misc || '').split('|').some((item) => item !== '' && item !== '_' && item !== 'SpaceAfter=No');

export function parseCoNLLU(text) {
  const lines = text.split('\n');
  const sentences = [];
  let currentSentence = null;
  let currentMetadata = {};
  // Deliberately-unsupported data we drop on import. Counted so the UI can
  // tell the user loudly (a toast) instead of mangling data in silence.
  let droppedEmptyNodes = 0;
  let droppedMiscTokens = 0;
  // Range rows with a value between FORM and MISC, where CoNLL-U wants `_`.
  let droppedRangeValues = 0;
  // Enhanced dependencies that hung from an empty node, and DEPS values that
  // could not be read at all. Neither stops an import: the column is optional,
  // and a project with no enhanced relation layer yet never reads it.
  let droppedEmptyNodeDeps = 0;
  let unreadableDeps = 0;
  // A sentence holds one comment of each name, so a second `# comment = ...`
  // (or a bare line said twice) is dropped and counted, and the first stays.
  let repeatedComments = 0;
  let longComments = 0;
  // Blocks that name a sentence (`sent_id`, `text`) or hold rows, and have no
  // word row: nothing to store, so they are dropped and counted.
  let wordlessBlocks = 0;
  // The sentence the row being read belongs to.
  const here = () => sentenceName(sentences.length + 1, currentMetadata);
  // Sentences with a comment line after a row: where an ID 1 follows, a
  // blank line before a new sentence is missing.
  const commentAfterRow = new Set();
  const comment = (name, value) => {
    const key = name.replace(/\p{Cc}+/gu, ' ');
    if (key.length > MAX_KEY_LENGTH) longComments += 1;
    else if (Object.hasOwn(currentMetadata, key)) repeatedComments += 1;
    else currentMetadata[key] = value;
  };
  // The end of a block, at a blank line or at the end of the file. One with
  // neither rows nor a sentence's name (a licence above the first sentence)
  // is no sentence, and its comments go with the next one.
  const endBlock = () => {
    if (currentSentence?.tokens.length > 0) {
      currentSentence.metadata = currentMetadata;
      // The import puts a line break after every sentence, so a last token
      // with no space after it loses that.
      const { tokens, multiWordTokens } = currentSentence;
      const last = multiWordTokens.find((m) => m.end === tokens.length) ?? tokens.at(-1);
      if (last.spaceAfterNo && !last.miscDropped) droppedMiscTokens += 1;
      sentences.push(currentSentence);
    } else if (
      currentSentence ||
      Object.hasOwn(currentMetadata, 'sent_id') ||
      Object.hasOwn(currentMetadata, 'text')
    ) {
      wordlessBlocks += 1;
    } else return;
    currentSentence = null;
    currentMetadata = {};
  };

  for (const line of lines) {
    const trimmedLine = line.trim();

    if (trimmedLine === '') {
      endBlock();
      continue;
    }

    // Handle metadata lines
    if (trimmedLine.startsWith('#')) {
      if (currentSentence?.tokens.length) commentAfterRow.add(currentSentence);
      // `# newdoc id` is the DOCUMENT's name, not sentence metadata:
      // splitConlluByNewdoc has already lifted it out, so drop it here rather
      // than let it land on the first sentence of the block.
      //
      // `# sent_id` is kept and lands in sentence metadata like any other
      // `# k = v` comment. It is the stable key callers join on when they
      // bring a second layer of data onto an already-imported treebank, and
      // the exporter has always preferred a sentence's stored `sent_id` over
      // a synthesized one, so retaining it is what makes that round trip real.
      if (trimmedLine.startsWith('# newdoc id')) {
        continue;
      }

      // Parse other metadata
      const [, key, space, value] = trimmedLine.match(/^#\s*([^=]*?)(\s*)=\s*(.*)$/s) ?? [];
      // A name and its value have a space before the `=`, or the name is one
      // word (`#key=value`). An `=` elsewhere is part of a plain comment, such
      // as a link.
      if (key && (space || !/\s/u.test(key))) {
        // `# text_en =` says nothing, as a field cleared in the editor does.
        if (value) comment(key, value);
      } else {
        // A plain comment, kept as a whole. A bare `# text` or `# sent_id`
        // has no value to give either.
        const cleanedLine = trimmedLine.substring(1).trim();
        if (cleanedLine && cleanedLine !== 'text' && cleanedLine !== 'sent_id') {
          comment(cleanedLine, true);
        }
      }
      continue;
    }

    // Parse token lines
    const columns = trimmedLine.split('\t');
    // Trimming took the tabs before empty columns at the row's end.
    const endTabs = line.slice(line.trimEnd().length).split('\t').length - 1;
    for (let k = 0; k < endTabs && columns.length < 10; k += 1) columns.push('');
    if (columns.length !== 10) {
      throw new Error(
        t('Invalid CoNLL-U format: Expected 10 columns, found {found} in line: {line}', {
          found: columns.length,
          line: trimmedLine,
        }),
      );
    }

    const [id, form, lemma, upos, xpos, feats, head, deprel, depsColumn, misc] = columns;

    // Initialize sentence if needed
    if (!currentSentence) {
      currentSentence = {
        tokens: [],
        multiWordTokens: [],
        metadata: {},
      };
    }

    // Skip ellipsis tokens (e.g., "4.1"). The UD format uses decimal IDs for
    // the enhanced graph's empty nodes, which we don't model (the graph's
    // edges between real words we do, see DEPS below). Counted so the caller
    // can surface the data loss to the user.
    if (id.includes('.')) {
      droppedEmptyNodes += 1;
      continue;
    }

    // Handle multi-word tokens (e.g., "1-3")
    if (id.includes('-')) {
      const [startStr, endStr, ...rest] = id.split('-');
      const start = rest.length ? NaN : wholeNumber(startStr);
      const end = wholeNumber(endStr);

      if (isNaN(start) || isNaN(end) || start <= 0 || end <= 0 || start >= end) {
        throw new Error(
          t(
            'Invalid multi-word token range in {named, select, yes {sentence {n} (sent_id {sentId})} other {sentence {n}}}: {id}',
            { ...here(), id },
          ),
        );
      }

      if (dropsMisc(misc)) droppedMiscTokens += 1;
      if (columns.slice(2, 9).some((v) => v !== '' && v !== '_')) droppedRangeValues += 1;
      currentSentence.multiWordTokens.push({
        start: start,
        end: end,
        form: form === '_' ? '' : form,
        spaceAfterNo: hasSpaceAfterNo(misc),
        miscDropped: dropsMisc(misc),
      });
      continue;
    }

    // Validate ID is a positive integer
    const idNum = wholeNumber(id);
    if (isNaN(idNum) || idNum <= 0) {
      throw new Error(
        t(
          'Invalid token ID in {named, select, yes {sentence {n} (sent_id {sentId})} other {sentence {n}}}: {id}',
          { ...here(), id },
        ),
      );
    }
    // A word's FORM is never empty (`_` is the form `_`, below). One that is
    // would be a token of no width, which the server refuses in its own terms.
    if (form === '')
      throw new Error(
        t(
          'Empty FORM in {named, select, yes {sentence {n} (sent_id {sentId})} other {sentence {n}}}, ID {id}.',
          { ...here(), id },
        ),
      );

    // The MISC column is deliberately unsupported (it often carries annotations
    // like entity info that tokenization changes would silently corrupt; see
    // plaid-ud scope decisions). Count MISC drops, on word rows and range
    // rows alike, so the user hears about it. `SpaceAfter=No` is not counted
    // here: the body holds the spacing (it is `# text`, or the forms joined as
    // SpaceAfter says), and the export writes the value again from it.
    if (dropsMisc(misc)) {
      droppedMiscTokens += 1;
    }

    // Parse features into array
    const featuresArray = feats === '_' ? [] : feats.split('|');

    // Parse HEAD (0 means root). `_` names no head at all, so the row has no
    // relation, whatever its DEPREL says: null, never 0.
    const headNum = head === '_' ? null : wholeNumber(head);
    if (headNum !== null && (isNaN(headNum) || headNum < 0)) {
      throw new Error(
        t(
          'Invalid HEAD value in {named, select, yes {sentence {n} (sent_id {sentId})} other {sentence {n}}}: {head}',
          { ...here(), head },
        ),
      );
    }

    // DEPS, the enhanced graph's incoming edges (see domain/enhancedGraph.js).
    let deps = null;
    let depsUnreadable = false;
    try {
      deps = parseDeps(depsColumn);
    } catch {
      unreadableDeps += 1;
      depsUnreadable = true;
    }
    if (deps) droppedEmptyNodeDeps += deps.emptyHeads;

    // Add token to current sentence.
    // FORM is required for a regular token, so a literal `_` is the surface form
    // (an underscore character — common in web text as an emphasis marker), NOT
    // CoNLL-U's "empty value" placeholder. Blanking it would yield a zero-width
    // token, which the nested word/morpheme layers reject. (The placeholder
    // meaning DOES apply to the optional columns below, and to MWT-row FORM.)
    currentSentence.tokens.push({
      id: idNum,
      form: form,
      lemma: lemma === '_' ? null : lemma,
      upos: upos === '_' ? null : upos,
      xpos: xpos === '_' ? null : xpos,
      feats: featuresArray,
      head: headNum,
      deprel: deprel === '_' ? null : deprel,
      deps,
      // Told apart from a bare `_`: a value nobody could read says nothing
      // about the enhanced graph, where `_` says this word has no enhanced
      // head, and reading one as the other suppressed the word's relation.
      depsUnreadable,
      // Read where a sentence has no `# text`, whose text is then built from
      // the forms (buildConlluHierarchy).
      spaceAfterNo: hasSpaceAfterNo(misc),
      // Counted among the rows whose MISC was dropped already.
      miscDropped: dropsMisc(misc),
    });
  }

  endBlock();

  // Validate that tokens are properly ordered within sentences. In FILE order,
  // not sorted: the importer reads a relation's target by array position and
  // its head by id, so rows that are complete but out of order would wire the
  // tree to the wrong words. Sorting first hid exactly that.
  // An ID 1 after other rows and a comment line is a new sentence with no
  // blank line before it, which is said as such.
  sentences.forEach((sentence, s) => {
    sentence.tokens.forEach((row, i) => {
      if (row.id === i + 1) return;
      const where = sentenceName(s + 1, sentence.metadata);
      throw new Error(
        row.id === 1 && commentAfterRow.has(sentence)
          ? t(
              'Invalid token ordering in {named, select, yes {sentence {n} (sent_id {sentId})} other {sentence {n}}}: a new sentence begins after ID {id} with no blank line before it.',
              { ...where, id: sentence.tokens[i - 1].id },
            )
          : t(
              'Invalid token ordering in {named, select, yes {sentence {n} (sent_id {sentId})} other {sentence {n}}}: expected ID {expected}, found {found}.',
              {
                ...where,
                expected: i + 1,
                found: row.id,
              },
            ),
      );
    });
  });

  // A multi-word token's range covers IDs of its sentence, and two ranges
  // never share one. A range past the last ID was cut short and one over
  // another was left out, so both are refused.
  sentences.forEach((sentence, s) => {
    const where = sentenceName(s + 1, sentence.metadata);
    let prev = null;
    for (const m of [...sentence.multiWordTokens].sort((a, b) => a.start - b.start)) {
      const range = `${m.start}-${m.end}`;
      if (m.end > sentence.tokens.length) {
        throw new Error(
          t(
            'Invalid multi-word token range in {named, select, yes {sentence {n} (sent_id {sentId})} other {sentence {n}}}: {range} runs past the last ID, {last}.',
            {
              ...where,
              range,
              last: sentence.tokens.length,
            },
          ),
        );
      }
      if (prev && m.start <= prev.end) {
        throw new Error(
          t(
            'Invalid multi-word token range in {named, select, yes {sentence {n} (sent_id {sentId})} other {sentence {n}}}: {range} overlaps {other}.',
            {
              ...where,
              range,
              other: `${prev.start}-${prev.end}`,
            },
          ),
        );
      }
      prev = m;
    }
  });

  return {
    sentences,
    dropped: {
      emptyNodes: droppedEmptyNodes,
      miscTokens: droppedMiscTokens,
      rangeValues: droppedRangeValues,
      emptyNodeDeps: droppedEmptyNodeDeps,
      unreadableDeps,
      repeatedComments,
      longComments,
      wordlessBlocks,
    },
  };
}

/**
 * Build the sentence > word > morpheme hierarchy with global character offsets
 * from parsed CoNLL-U data, for import into the three-layer token model.
 *
 * - Sentences tile the reconstructed text [0, len) gap-free; the newline that
 *   separates two sentences belongs to the preceding sentence.
 * - Each surface token becomes a WORD: a multiword token (range id) spans its
 *   member rows; an ordinary integer row is a 1:1 word.
 * - Each integer-id row becomes a MORPHEME that inhabits the FULL width of its
 *   word (MWT components all share the word's extent, ordered by precedence).
 *
 * Returns:
 *   {
 *     text,                       // reconstructed document body
 *     sentences: [{
 *       begin, end, metadata,
 *       words: [{
 *         begin, end, isMwt, surfaceForm,
 *         morphemes: [{ begin, end, precedence, row }]   // row = the parsed integer-id token
 *       }]
 *     }]
 *   }
 */
export function buildConlluHierarchy(parsedData) {
  // Group a sentence's integer-id rows into surface units (words). A multiword
  // token covers its member rows; every other row is its own 1:1 unit.
  const surfaceUnitsForSentence = (sentence) => {
    const mwtByStart = new Map();
    (sentence.multiWordTokens || []).forEach((m) => mwtByStart.set(m.start, m));

    const units = [];
    const rows = sentence.tokens;
    let i = 0;
    while (i < rows.length) {
      const mwt = mwtByStart.get(rows[i].id);
      if (mwt && mwt.end > mwt.start) {
        const startIdx = mwt.start - 1;
        const endIdx = mwt.end - 1;
        const members = rows.slice(startIdx, endIdx + 1);
        // Track whether the MWT row explicitly carried a non-underscore FORM.
        // If it didn't, we still need *some* `surfaceForm` to place the unit
        // (locateUnits' indexOf needs a non-empty string), so we fall back to
        // joining member forms — but the importer must NOT persist this
        // synthetic value on `metadata.form`. `hasExplicitForm` distinguishes
        // these cases for downstream consumers.
        const hasExplicitForm = Boolean(mwt.form);
        const surfaceForm = hasExplicitForm
          ? mwt.form
          : members
              .map((r) => r.form)
              .filter(Boolean)
              .join('');
        units.push({
          surfaceForm,
          hasExplicitForm,
          isMwt: true,
          members,
          spaceAfterNo: Boolean(mwt.spaceAfterNo),
        });
        i = endIdx + 1;
      } else {
        units.push({
          surfaceForm: rows[i].form,
          hasExplicitForm: false,
          isMwt: false,
          members: [rows[i]],
          spaceAfterNo: Boolean(rows[i].spaceAfterNo),
        });
        i += 1;
      }
    }
    return units;
  };

  // Locate each surface unit's [begin, end] within its sentence text.
  // When a unit's form can't be located (e.g. CJK / no-space scripts where
  // `# text = ...` doesn't contain the literal form, or when the metadata text
  // is missing), fall back to a deterministic synthetic placement:
  // begin = previous.end, past any space, and as many characters as the form
  // has, but none past the next space or into the next unit's form, so the
  // words after it are found on their own letters. With no text left the unit
  // keeps its form's length, and the text is padded to hold it. We warn so the
  // user knows the offsets are synthetic.
  //
  // A form found only past other text, where the next unit's form is found
  // sooner, is not this unit (`to` for a misspelt `ot`, found in `store`), so
  // it is placed the same way.
  const locateUnits = (sentenceText, units) => {
    const positions = [];
    // Where the search goes on from, in UTF-16 units for `indexOf` and in code
    // points for the offsets, kept together so neither is counted again from
    // the sentence's start for every unit.
    let from16 = 0;
    let fromCp = 0;
    let warnedSyntheticOffsets = false;
    // Text other than spaces and invisible marks passed over to reach a form,
    // or left after the last one: the rows do not spell it, and it lands in no
    // token (H18-1).
    let skippedText = false;
    units.forEach((unit, k) => {
      const form = unit.surfaceForm || '';
      const nextForm = units[k + 1]?.surfaceForm;
      let at16 = form ? sentenceText.indexOf(form, from16) : -1;
      if (at16 > from16 && nextForm && /\S/u.test(sentenceText.slice(from16, at16))) {
        const next16 = sentenceText.indexOf(nextForm, from16);
        if (next16 !== -1 && next16 < at16) at16 = -1;
      }
      if (at16 === -1) {
        if (!warnedSyntheticOffsets) {
          console.warn(
            `CoNLL-U import: could not locate form "${form}" in sentence text; ` +
              `using synthetic gap-free offsets for this sentence (positions will not match the original text).`,
          );
          warnedSyntheticOffsets = true;
        }
        // A unit placed this way starts past any space, so it never begins on
        // one and cuts the word after it.
        const spaces = sentenceText.slice(from16).match(/^\s*/u)[0].length;
        const begin16 = from16 + spaces;
        const begin = fromCp + spaces;
        const length = cpLength(form);
        // The form is at most twice as long in UTF-16 as in code points.
        let taken = [...sentenceText.slice(begin16, begin16 + 2 * length)]
          .slice(0, length)
          .join('');
        taken = taken.match(/^\S*/u)[0];
        const next16 = nextForm && taken ? sentenceText.indexOf(nextForm, begin16 + 1) : -1;
        if (next16 !== -1) taken = taken.slice(0, next16 - begin16);
        const end = begin + (taken ? cpLength(taken) : length);
        positions.push({ begin, end });
        fromCp = end;
        from16 = taken ? begin16 + taken.length : sentenceText.length + 1;
      } else {
        if (!isInvisible(sentenceText.slice(from16, at16))) skippedText = true;
        const begin = fromCp + cpLength(sentenceText.slice(from16, at16));
        const end = begin + cpLength(form);
        positions.push({ begin, end });
        from16 = at16 + form.length;
        fromCp = end;
      }
    });
    // `warnedSyntheticOffsets` is set the first (and only) time a unit needs a
    // synthetic placement, so it doubles as "this sentence used synthetic
    // offsets", surfaced to the caller so the lossy event is not silent.
    if (!isInvisible(sentenceText.slice(from16))) skippedText = true;
    return { positions, usedSynthetic: warnedSyntheticOffsets, skippedText };
  };

  let text = '';
  let textLength = 0;
  const sentences = [];
  // Number of sentences in which at least one unit needed a synthetic offset
  // (its form couldn't be located in the sentence text). Surfaced via `dropped`
  // so the import UI can warn the user that offsets won't match the original.
  let syntheticOffsetSentences = 0;
  // Sentences with text no row spells, left in no token.
  let skippedTextSentences = 0;

  parsedData.sentences.forEach((sentence, sentIdx) => {
    const units = surfaceUnitsForSentence(sentence);
    const built = units
      .map((u, k) => u.surfaceForm + (u.spaceAfterNo || k === units.length - 1 ? '' : ' '))
      .join('');
    const given = sentence.metadata && sentence.metadata.text;
    // The forms are placed on a spelling of the sentence that holds each of
    // them whole, and the text is composed once at the end with every offset
    // moved by the server's rule (`composeText`). A form glued to the one
    // before that composes with it (a lone combining mark, a trailing Hangul
    // jamo) is in neither composed spelling. The forms joined are used when
    // they are the `# text` up to spelling, else the `# text` decomposed with
    // each form decomposed, so a form is found by its letters, not its bytes.
    const decompose = given && given.normalize('NFC') !== built.normalize('NFC');
    const rawSentenceText = decompose ? given.normalize('NFD') : built;
    const located = decompose
      ? units.map((u) => ({ ...u, surfaceForm: (u.surfaceForm || '').normalize('NFD') }))
      : units;

    const {
      positions: unitPositions,
      usedSynthetic,
      skippedText,
    } = locateUnits(rawSentenceText, located);
    if (usedSynthetic) syntheticOffsetSentences += 1;
    if (skippedText) skippedTextSentences += 1;
    // The synthetic-offset fallback can place a unit past
    // `rawSentenceText.length` when cumulative form lengths exceed the
    // metadata text. Pad the body with spaces so the words still tile inside
    // their sentence — otherwise the server's nesting constraint rejects the
    // word bulk-create.
    const maxEnd = unitPositions.reduce((acc, p) => Math.max(acc, p.end), 0);
    const rawLen = cpLength(rawSentenceText);
    const overflowed = maxEnd > rawLen;
    const sentenceText = overflowed
      ? rawSentenceText + ' '.repeat(maxEnd - rawLen)
      : rawSentenceText;
    // When we had to pad, the body no longer matches the `# text =`
    // metadata. Drop the stored `text` key so the exporter falls back to
    // the (padded) body substring, then trims — round-trip yields the
    // original visible text without a body/metadata mismatch.
    const sentenceMetadata = sentence.metadata || {};
    const finalMetadata =
      overflowed && 'text' in sentenceMetadata
        ? Object.fromEntries(Object.entries(sentenceMetadata).filter(([k]) => k !== 'text'))
        : sentenceMetadata;

    // The text's length so far is kept as it grows, not counted again for
    // every sentence.
    const sentenceStart = textLength;
    text += sentenceText;
    textLength += rawLen + (overflowed ? maxEnd - rawLen : 0);
    const isLast = sentIdx === parsedData.sentences.length - 1;
    if (!isLast) {
      text += '\n';
      textLength += 1;
    }
    const sentenceEnd = textLength; // includes the trailing newline for non-last sentences

    const words = units.map((unit, unitIdx) => {
      const begin = sentenceStart + unitPositions[unitIdx].begin;
      const end = sentenceStart + unitPositions[unitIdx].end;
      const morphemes = unit.members.map((row, mi) => ({ begin, end, precedence: mi, row }));
      return {
        begin,
        end,
        isMwt: unit.isMwt,
        hasExplicitForm: unit.hasExplicitForm,
        surfaceForm: unit.surfaceForm,
        morphemes,
      };
    });

    sentences.push({
      begin: sentenceStart,
      end: sentenceEnd,
      metadata: finalMetadata,
      words,
    });
  });

  return composedHierarchy({
    text,
    sentences,
    dropped: { syntheticOffsetSentences, skippedTextSentences },
  });
}

// The hierarchy over its text as the server stores it, composed (NFC), with
// every offset moved by the server's rule, told where the words begin and
// end (`composeText`'s cuts, the `tokenEdges` the text is created with).
function composedHierarchy(hierarchy) {
  const cuts = new Set();
  hierarchy.sentences.forEach((s) =>
    s.words.forEach((w) => {
      cuts.add(w.begin);
      cuts.add(w.end);
    }),
  );
  const { text, at } = composeText(hierarchy.text, cuts);
  if (text === hierarchy.text) return hierarchy;
  hierarchy.sentences.forEach((s) => {
    s.begin = at(s.begin);
    s.end = at(s.end);
    s.words.forEach((w) => {
      w.begin = at(w.begin);
      w.end = at(w.end);
      w.morphemes.forEach((m) => {
        m.begin = w.begin;
        m.end = w.end;
      });
    });
  });
  return { ...hierarchy, text };
}
