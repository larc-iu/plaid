// Links from the prose of a note to one sentence, word or morpheme. The prose
// holds a handle, "{r1}", and the note's `links` what it stands for:
//
//   { handle, doc, sentence, token, was: { text, gloss, document, number } }
//
// `token` is a word's or a morpheme's id, absent on a link to the sentence. The
// target is found by its id alone, wherever in its document it is now. `was` is
// how it read when it was linked, shown once it is deleted and compared with how
// it reads now. plaid-agent igt/notes.py `_link_was` writes the same.
//
// A link stays in the note until a person removes it, named or not.

import { useEffect, useMemo, useState } from 'react';
import { APP_ROUTES } from '@/appRoutes';
import { joinMorphemeTexts, morphFormOf } from '@/domain/igtExport';

/** The morphemes of a word that are stored, none where nobody has divided it. */
export const morphemesOf = (word) => (word.morphemes ?? []).filter((m) => !m.virtual);

const valueOf = (token, field) => token.annotations?.[field]?.value ?? '';

// The gloss of a morpheme is the first of the project's morpheme fields, as
// Analyze orders them, and that of a word its morphemes' together. A project
// that shows no morphemes has the first word field.
const glossOf = (token, isMorpheme, { morphemes, morphFields, wordFields }) => {
  if (isMorpheme) return morphFields.length ? valueOf(token, morphFields[0]) : '';
  if (!morphemes) return wordFields.length ? valueOf(token, wordFields[0]) : '';
  const parts = morphemesOf(token);
  return morphFields.length
    ? joinMorphemeTexts(
        parts,
        parts.map((m) => valueOf(m, morphFields[0])),
      )
    : '';
};

/** How a target reads now. `row` is { doc, sentence, index }, `word` the word it
 * is or is in and `morpheme` the morpheme, each absent on what is larger. */
export const readingOf = ({ row, word, morpheme }, fields) => {
  const token = morpheme ?? word;
  return {
    text: token
      ? morpheme
        ? morphFormOf(morpheme)
        : word.content
      : (row.sentence.tokens ?? []).map((w) => w.content).join(' '),
    gloss: token ? glossOf(token, !!morpheme, fields) : '',
    document: row.doc.document.name,
    number: row.index + 1,
  };
};

/** What a link to a target holds, but for its handle. */
export const targetOf = (at, fields) => {
  const token = at.morpheme ?? at.word;
  return {
    doc: at.row.doc.document.id,
    sentence: at.row.sentence.id,
    ...(token ? { token: token.id } : {}),
    was: readingOf(at, fields),
  };
};

/** Where the target of a link is in its document (null for one deleted), or null. */
const findTarget = (doc, { sentence: sentenceId, token }) => {
  for (const [index, sentence] of (doc?.sentences ?? []).entries()) {
    const row = { doc, sentence, index };
    if (!token) {
      if (sentence.id === sentenceId) return { row };
      continue;
    }
    for (const word of sentence.tokens ?? []) {
      if (word.id === token) return { row, word };
      const morpheme = morphemesOf(word).find((m) => m.id === token);
      if (morpheme) return { row, word, morpheme };
    }
  }
  return null;
};

/** A link as it stands: { state, at, reads, link }, the states 'ok', 'changed',
 * 'gone' and 'error' (its document could not be read). `reads` is how it reads
 * now, or `was` when that is not to be had. */
const standingOf = (link, doc, fields) => {
  const at = findTarget(doc, link);
  if (!at) return { state: 'gone', at: null, reads: link.was, link };
  const reads = readingOf(at, fields);
  const same = reads.text === link.was.text && reads.gloss === link.was.gloss;
  return { state: same ? 'ok' : 'changed', at, reads, link };
};

/** The address in Analyze of where a link's target is now. */
export const hrefOfTarget = (projectId, { row, word, morpheme }) =>
  `#${APP_ROUTES.sentence(projectId, row.doc.document.id, row.sentence.id, {
    word: word?.begin,
    morpheme: morpheme?.id,
  })}`;

/** How the links of a note stand, as a map from handle to standingOf()'s, a link
 * whose document is still being read left out. */
export const useNoteLinks = (documents, links, fields) => {
  const [read, setRead] = useState(() => new Map());
  const wanted = [...new Set(links.map((l) => l.doc))].sort().join(' ');
  useEffect(() => {
    let current = true;
    setRead(new Map());
    for (const id of wanted ? wanted.split(' ') : []) {
      const set = (doc) => current && setRead((m) => new Map(m).set(id, doc));
      documents.read(id).then(
        (doc) => set({ doc }),
        () => set({ failed: true }),
      );
    }
    return () => {
      current = false;
    };
  }, [documents, wanted]);
  return useMemo(
    () =>
      new Map(
        links.flatMap((link) => {
          const got = read.get(link.doc);
          if (!got) return [];
          return [
            [
              link.handle,
              got.failed
                ? { state: 'error', at: null, reads: link.was, link }
                : standingOf(link, got.doc, fields),
            ],
          ];
        }),
      ),
    [links, read, fields],
  );
};
