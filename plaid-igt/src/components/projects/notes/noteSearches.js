// What a note's searches find: the live count of a pattern, and its hits a page
// at a time as sentences. The language is src/search, and the numbers and the
// order of the documents are the Search tab's own.

import { statusOf } from '@ui/lib/errors.js';
import { readAll } from '@ui/lib/documentReads.js';
import { askedOf, matchedIn } from '@/components/projects/search/matchedTokens.js';
import { IgtDocument, loadProjectVocabularies, rebaseVocabLinks } from '@/domain/IgtDocument';
import { readLayerIds } from '@/domain/documentReads';
import { SearchPatternError, compileSearch, findResults, searchTarget } from '@/search/index.js';
import { TALL_LIST_PAGE_SIZE } from '@ui/hooks/usePagedList.js';

// How many counts are asked for at once.
const AT_ONCE = 4;

const waiting = [];
let running = 0;
const next = () => {
  if (running >= AT_ONCE || !waiting.length) return;
  running += 1;
  waiting
    .shift()()
    .finally(() => {
      running -= 1;
      next();
    });
};
/** `ask()` when its turn comes, or null when `stillWanted()` is false by then. */
const inTurn = (ask, stillWanted = () => true) =>
  new Promise((resolve, reject) => {
    waiting.push(async () => {
      try {
        resolve(stillWanted() ? await ask() : null);
      } catch (err) {
        reject(err);
      }
    });
    next();
  });

/**
 * The unit a count is of: 's', 'w' or 'm', or null for a pattern whose results
 * are several units together, which are counted as hits.
 */
const unitOf = (plan) =>
  plan.results.length === 1 && plan.units.length === 1 ? plan.units[0] : null;

/**
 * Ask for the number of results of a pattern, a few patterns at a time:
 * { total, unit, plan, byDoc }, or null once `stillWanted()` is false. `byDoc`
 * is [[document id, results]], most first. Throws a SearchPatternError for a
 * pattern this project cannot read.
 */
export const countPattern = (client, project, layerInfo, pattern, stillWanted = () => true) =>
  inTurn(async () => {
    const limits = await client.server.limits();
    const plan = compileSearch(pattern, searchTarget(project, layerInfo), { limits });
    const { results } = await client.query(plan.byDoc());
    const byDoc = results.map(([id, n]) => [String(id), n]).sort((a, b) => b[1] - a[1]);
    return { total: byDoc.reduce((n, [, k]) => n + k, 0), unit: unitOf(plan), plan, byDoc };
  }, stillWanted);

/** What a pattern finds in some documents: a map from document id to askedOf()'s. */
const matchesIn = async (client, plan, documentIds) => {
  const { byDoc } = await findResults(client, plan, documentIds);
  return new Map([...byDoc].map(([id, results]) => [id, askedOf(plan, results)]));
};

/** Whether a pattern can be read in this project: its error, or null. */
export const patternError = async (client, project, layerInfo, pattern) => {
  const limits = await client.server.limits();
  try {
    compileSearch(pattern, searchTarget(project, layerInfo), { limits });
    return null;
  } catch (err) {
    if (err instanceof SearchPatternError) return err;
    throw err;
  }
};

/**
 * What a note shows of the project's documents, each thing read once.
 *
 * `read(id)` answers a document as an IgtDocument, or null for one no longer
 * there. `matches(plan, id)` answers what a pattern finds in a document, as
 * askedOf()'s.
 */
export const noteDocuments = (client, project) => {
  const layers = readLayerIds(project) ?? undefined;
  const documents = new Map();
  const matches = new Map();
  const once = (held, key, ask) => {
    if (!held.has(key)) {
      held.set(
        key,
        ask().catch((err) => {
          held.delete(key);
          throw err;
        }),
      );
    }
    return held.get(key);
  };
  // A linked morpheme's type, which its joint is drawn by, is its entry's.
  const lexicons = new Map();
  const open = async (id) => {
    try {
      const [raw, { vocabularies }] = await Promise.all([
        client.documents.get(id, true, undefined, layers),
        once(lexicons, 'all', () => loadProjectVocabularies(client, project)),
      ]);
      return new IgtDocument({
        raw,
        project,
        vocabularies: rebaseVocabLinks(vocabularies),
        client,
        projectId: project.id,
      });
    } catch (err) {
      // The project is open, so a document refused is one deleted.
      if ([403, 404].includes(statusOf(err))) return null;
      throw err;
    }
  };
  return {
    read: (id) => once(documents, id, () => open(id)),
    matches(plan, id) {
      if (!matches.has(plan)) matches.set(plan, new Map());
      return once(matches.get(plan), id, () =>
        inTurn(async () => (await matchesIn(client, plan, [id])).get(id)),
      );
    },
  };
};

/**
 * The hits of a counted pattern, sentence by sentence: `more()` answers the next
 * page, [{ doc, sentence, index, matched }], full unless it is the last, and
 * `done` is whether that was the last.
 */
export const hitSentences = (client, documents, { plan, byDoc }) => {
  // The next document to read, and the rows read and not yet answered.
  let at = 0;
  const ready = [];
  return {
    get done() {
      return at >= byDoc.length && !ready.length;
    },
    async more() {
      while (at < byDoc.length && ready.length < TALL_LIST_PAGE_SIZE) {
        // As many documents as hold a page of hits. Several hits can share a
        // sentence, so it may take more than one round.
        const ids = [];
        let hits = ready.length;
        for (let i = at; i < byDoc.length && hits < TALL_LIST_PAGE_SIZE; i += 1) {
          ids.push(byDoc[i][0]);
          hits += byDoc[i][1];
        }
        const [found, docs] = await Promise.all([
          matchesIn(client, plan, ids),
          readAll(ids, documents.read),
        ]);
        docs.forEach((doc, i) => {
          (doc?.sentences || []).forEach((sentence, index) => {
            const matched = matchedIn(sentence, found.get(ids[i]), plan);
            if (matched.size) ready.push({ doc, sentence, index, matched });
          });
        });
        at += ids.length;
      }
      return ready.splice(0, TALL_LIST_PAGE_SIZE);
    },
  };
};

/** The sentence an example names, as a row of hitSentences without its marks,
 * or null when it is no longer there. */
export const sentenceOf = async (documents, { doc: id, sentence: sentenceId }) => {
  const doc = await documents.read(id);
  const index = (doc?.sentences ?? []).findIndex((s) => s.id === sentenceId);
  return index < 0 ? null : { doc, sentence: doc.sentences[index], index };
};
