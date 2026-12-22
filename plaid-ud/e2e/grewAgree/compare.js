// Puts one Grew pattern to the search (compile.js, answered by a real core), to
// the rule matcher (rewrite/match.js) and to the plain matcher, and says where
// they differ. Used by grew-agree.spec.js.
//
// A match is compared whole: the sentence, the word each pattern node stands
// on, and the relation each NAMED edge stands on. That is as fine as a search
// answers. An edge with no name is in no search result, and a node or edge that
// a `with` or `without` names itself is in no match, so of those only their effect
// is compared, and two matches that differ in an unnamed edge alone count once.

import { ConlluDocument } from '../../src/domain/ConlluDocument.js';
import { createUdProject } from '../../src/domain/udProjectSetup.js';
import { getUdLayerInfo } from '../../src/utils/udLayerUtils.js';
import { parse, parseGrs } from '../../src/grew/parser.js';
import { compileGrew } from '../../src/grew/compile.js';
import { GrewUnsupportedError } from '../../src/grew/errors.js';
import { bareLabel, isEnhancedLabel } from '../../src/grew/edgeLabel.js';
import { ANCHOR, graphFromSentence } from '../../src/grew/rewrite/graph.js';
import { discoveryQueries } from '../../src/grew/rewrite/discovery.js';
import { findMatches } from '../../src/grew/rewrite/match.js';
import { treeConllu, treeText } from './generate.js';
import { edgeKey, plainMatches } from './plainMatcher.js';

// The differences that are known. Anything else is a problem.
export const KNOWN_DIFFERENCES = {
  // Intended. To a rule the root anchor is a node like any other, as in Grew,
  // so a word of a filter block may stand on it: `without { P < X }` never holds
  // of a first word, and `with { P < X }` always does. A search has words alone.
  anchorInFilter: 'a word of a `with` or `without` stands on the root anchor',
};

// What a search refuses and a rule reads, each with why. A rewrite with such a
// rule reads every document, so nothing is lost by it. Every other refusal has
// to come from both.
const SEARCH_ONLY_REFUSALS = {
  'root-source': 'the root has no head word to list, and the message gives the spelling that works',
  '!form': 'a query cannot ask for a token with no text, and every word has some',
  'form-cmp': 'a form is a span or the text itself, and a query cannot compare "one or the other"',
  'feats-cmp-names':
    'a stored feature is "Key=Value", so a query cannot compare values of two keys',
  'feats-cmp-in-without': 'documented limit of a `without` block',
  'featcmp-neq-in-without': 'documented limit of a `without` block',
  'delta-negative-threshold': 'only an exact delta may be negative in a query',
  'length-negative': 'a length is never negative, so the search says so',
  'distance-too-large': 'a distance is a chain of clauses in a query, held to 50',
  'branch-explosion': "the query would pass core's limit on alternatives",
  'regex-disjunction': 'a query takes a list of values or one regex',
  'feature-value': 'a query takes a list of values or one regex',
  'regex-inequality': 'a query takes `<>` with values alone',
  '!text': 'every sentence has text',
  'cross-unknown-edge': 'a query crosses edges the pattern itself names, not those of a `without`',
  'cross-wildcard': 'a query crosses edges between named nodes',
  'edge-label': 'a label no edge can have, which a rule reads as no match',
  'query-size': "core's own limit on a query's length",
};

// Those of them that are of a `without`. A `with` is never refused for one.
const WITHOUT_ONLY = ['feats-cmp-in-without', 'featcmp-neq-in-without', 'cross-unknown-edge'];

/** A project holding `trees` as the sentences of one document. */
export async function loadBank(client, trees, name) {
  const conllu = trees.map((tree, i) => treeConllu(tree, `s${i + 1}`)).join('\n');
  const bank = await loadConllu(client, conllu, name);
  bank.sentences.forEach((sentence, i) => {
    Object.assign(sentence, { tree: trees[i], text: treeText(trees[i]) });
    if (sentence.position.size !== trees[i].words.length + 1)
      throw new Error(`Sentence ${i + 1} of ${name} was not stored as generated`);
  });
  return bank;
}

/** A project holding a CoNLL-U text as one document, read as each side reads it. */
export async function loadConllu(client, conllu, name) {
  const { id: projectId } = await createUdProject(client, name);
  const project = await client.projects.get(projectId);
  const { documentId } = await ConlluDocument.importFromConllu(client, projectId, 'trees', conllu);
  const doc = await ConlluDocument.load(client, { projectId, documentId, project });
  const sentences = doc.sentences.map((row) => {
    const graph = graphFromSentence(row);
    const position = new Map(graph.order.map((id, i) => [String(id), i]));
    const relation = new Map(
      [...graph.edges.values()].map((e) => [
        String(e.id),
        edgeKey(
          position.get(String(e.src)),
          position.get(String(e.tgt)),
          bareLabel(e.label),
          isEnhancedLabel(e.label),
        ),
      ]),
    );
    // The sentence as a search has it: no node is the root anchor.
    const nodes = new Map(graph.nodes);
    nodes.set(ANCHOR, { ...nodes.get(ANCHOR), deleted: true });
    return { id: String(row.id), graph, wordsAlone: { ...graph, nodes }, position, relation };
  });
  const { queryBranches, queryClauseDepth } = await client.server.limits();
  return {
    projectId,
    sentences,
    layerInfo: getUdLayerInfo(project),
    limits: { queryBranches, queryClauseDepth },
  };
}

const matchKey = (sentence, nodes, edges) => {
  const part = (o) =>
    Object.keys(o)
      .sort()
      .map((k) => `${k}=${o[k]}`)
      .join(' ');
  return `sentence ${sentence + 1}: ${part(nodes)}${Object.keys(edges).length ? ` | ${part(edges)}` : ''}`;
};

const refusal = (e) => {
  if (e instanceof GrewUnsupportedError) return { refused: e.feature };
  throw e;
};

async function searched(client, bank, ast) {
  let compiled;
  try {
    compiled = compileGrew(ast, bank.layerInfo, {
      projectId: bank.projectId,
      limits: bank.limits,
      limit: 100000,
    });
  } catch (e) {
    const { refused } = refusal(e);
    const blocks = ast.blocks.filter((b) => b.type !== 'without');
    if (WITHOUT_ONLY.includes(refused) && blocks.length < ast.blocks.length) {
      const rest = await searched(client, bank, { ...ast, blocks });
      if (WITHOUT_ONLY.includes(rest.refused)) return { refused: `${refused}, in a \`with\`` };
      return { refused };
    }
    return { refused: WITHOUT_ONLY.includes(refused) ? `${refused}, in a \`with\`` : refused };
  }
  if (compiled.impossible) return { matches: new Set() };
  const query = JSON.stringify(compiled.query);
  let answer;
  try {
    answer = await client.query(compiled.query);
  } catch (e) {
    if (e.status === 400 && /too large/.test(e.message)) return { refused: 'query-size' };
    return { failed: e.message };
  }
  if (answer.truncated) return { failed: 'more matches than one search lists' };
  const at = new Map(bank.sentences.map((s, i) => [s.id, i]));
  const matches = new Set();
  for (const row of answer.results) {
    const ids = row.map((x) => String(x?.id ?? x));
    const s = at.get(ids[0]);
    const nodes = {};
    const edges = {};
    compiled.query.find.forEach((v, i) => {
      if (v.startsWith('?n_')) nodes[v.slice(3)] = bank.sentences[s].position.get(ids[i]);
      if (v.startsWith('?e_')) edges[v.slice(3)] = bank.sentences[s].relation.get(ids[i]);
    });
    matches.add(matchKey(s, nodes, edges));
  }
  return { matches, query, repeats: answer.results.length - matches.size };
}

// The sentences a rewrite would read for the rule (rewrite/discovery.js), or
// null where it reads every document. `search` is what the search answered,
// whose query is nearly always one of these.
async function discovered(client, bank, ast, search) {
  let queries;
  try {
    queries = discoveryQueries(ast, bank.layerInfo, {
      projectId: bank.projectId,
      limits: bank.limits,
      limit: 100000,
    });
  } catch (e) {
    return refusal(e) && null;
  }
  if (!queries) return null;
  const at = new Map(bank.sentences.map((s, i) => [s.id, i]));
  const listed = new Set();
  for (const query of queries) {
    if (search?.matches && search.query === JSON.stringify(query)) {
      for (const key of search.matches) listed.add(Number(key.match(/^sentence (\d+)/)[1]) - 1);
      continue;
    }
    try {
      const { results } = await client.query({ ...query, find: ['?S'] });
      for (const [s] of results) listed.add(at.get(String(s?.id ?? s)));
    } catch (e) {
      if (e.status !== 400 && e.status !== 422) throw e;
      return null;
    }
  }
  return listed;
}

// The rule matcher's matches: `onWords` without those that put a node on the
// root anchor, and `sentences` those a rule can change (a match of the anchor
// alone, with no named edge, names nothing that is stored).
function matched(bank, ast, graphOf) {
  const matches = new Set();
  const onWords = new Set();
  const sentences = new Set();
  try {
    bank.sentences.forEach((sentence, s) => {
      for (const m of findMatches(ast, graphOf(sentence))) {
        const nodes = {};
        for (const [id, node] of m.nodes) nodes[id] = sentence.position.get(String(node));
        const edges = {};
        // An edge with no name is keyed by its own clause.
        for (const [id, edge] of m.edges)
          if (typeof id === 'string') edges[id] = sentence.relation.get(String(edge));
        const key = matchKey(s, nodes, edges);
        matches.add(key);
        const placed = Object.values(nodes);
        if (!placed.includes(0)) onWords.add(key);
        if (!placed.length || placed.some((i) => i > 0) || Object.keys(edges).length)
          sentences.add(s);
      }
    });
  } catch (e) {
    return refusal(e);
  }
  return { matches, onWords, sentences };
}

function plain(bank, pattern, anchor) {
  const matches = new Set();
  bank.sentences.forEach(({ tree, text }, s) => {
    for (const { nodes, edges } of plainMatches(pattern, tree, text, { anchor }))
      matches.add(matchKey(s, nodes, edges));
  });
  return matches;
}

const difference = (a, b) => {
  const only = (x, y) => [...x].filter((k) => !y.has(k));
  const [left, right] = [only(a, b), only(b, a)];
  return left.length + right.length ? { left, right } : null;
};
const shown = (keys) =>
  keys.length
    ? `${keys.slice(0, 3).join(', ')}${keys.length > 3 ? ` and ${keys.length - 3} more` : ''}`
    : 'nothing';
const told = (a, b, { left, right }) =>
  `${a} alone finds ${shown(left)}, ${b} alone finds ${shown(right)}`;

/**
 * Compare the readings of one pattern over a bank. `pattern` is the generated
 * object, or null for a pattern that is text alone (the plain matcher is then
 * left out). One with a lexicon is a rule's, so no search is asked. Answers `{ problems, outcome, search, rule }`: what no known
 * difference explains, how the pattern counts, and the matches of the two, those
 * on the root anchor left out.
 */
export async function comparePattern(client, bank, text, pattern = null) {
  const lexicon = Boolean(pattern?.lexicon);
  const ast = lexicon ? parseGrs(text).rules[0] : parse(text);
  const search = lexicon ? null : await searched(client, bank, ast);
  const rule = matched(bank, ast, (s) => s.graph);
  const problems = [];

  if (rule.refused) {
    if (search && !search.refused)
      problems.push(`a rule refuses it (${rule.refused}) and a search does not`);
    return { problems, outcome: 'refused by both', refused: rule.refused };
  }
  if (pattern) {
    const d = difference(rule.matches, plain(bank, pattern, true));
    if (d) problems.push(told('the rule matcher', 'the plain matcher', d));
  }
  const listed = await discovered(client, bank, ast, search);
  if (listed && [...rule.sentences].some((s) => !listed.has(s)))
    problems.push('a rule matches a sentence whose document a rewrite would not read');
  if (lexicon) return { problems, outcome: 'a rule alone, with a lexicon', rule: rule.onWords };
  if (search.refused) {
    if (!Object.hasOwn(SEARCH_ONLY_REFUSALS, search.refused))
      problems.push(`a search refuses it (${search.refused}) and a rule does not`);
    return {
      problems,
      outcome: 'refused by the search',
      refused: search.refused,
      rule: rule.onWords,
    };
  }
  if (search.failed) return { problems, outcome: 'unanswered', failed: search.failed };
  if (search.repeats) problems.push(`the search lists ${search.repeats} matches again`);

  if (pattern) {
    const d = difference(search.matches, plain(bank, pattern, false));
    if (d) problems.push(told('the search', 'the plain matcher', d));
  }
  let outcome = 'same matches';
  const d = difference(search.matches, rule.onWords);
  if (d) {
    // With the anchor taken out, the rule matcher has to give what the search
    // gives.
    const alone = matched(bank, ast, (s) => s.wordsAlone);
    const filtered = ast.blocks.some((b) => b.type === 'with' || b.type === 'without');
    if (filtered && !difference(search.matches, alone.matches))
      outcome = KNOWN_DIFFERENCES.anchorInFilter;
    else problems.push(told('the search', 'the rule matcher', d));
  }
  return { problems, outcome, search: search.matches, rule: rule.onWords };
}
