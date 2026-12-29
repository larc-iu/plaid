/**
 * Shared layer-role vocabulary for cross-app interoperability.
 *
 * Apps that share a Plaid project agree on the *substrate* — the text and token
 * layers — by tagging each shared layer with a ROLE under the reserved `plaid`
 * config namespace (`config.plaid.role`, a scalar). Annotations stay private to
 * each app under that app's own namespace. See the Plaid manual, "Layer
 * Interoperability". The role inventory is small and fixed:
 *
 *   baseline        the primary text layer
 *   sentence        sentence token layer
 *   word            orthographic-word token layer (CoNLL-U "token")
 *   syntactic-word  grammatical words below the word (CoNLL-U "word" / MWT splits)
 *   morpheme        morpheme token layer
 *   time-alignment  media-timeline token layer
 *
 * Only these values are understood across apps; an app may store any string but
 * loses interoperability for unknown values.
 */

/** The reserved config namespace for cross-app conventions. */
export const PLAID_NAMESPACE = 'plaid';

/** The config key, under `plaid`, holding a layer's role. */
export const ROLE_KEY = 'role';

/** The fixed role inventory. */
/**
 * Layer config key naming the metadata keys a token born of a SPLIT inherits
 * from the token it came from. Plaid honors it without knowing what the keys
 * mean; see the manual's `Metadata Preserved Across a Split`. An app declares
 * it so that a split in ANY app, including one that has never heard of these
 * keys, does not silently drop them.
 */
export const PRESERVE_ON_SPLIT_KEY = 'preserveOnSplit';

/**
 * Layer config key (true): a space typed inside a token of the text's words
 * splits it, the token going on the half sharing more letters with it, and
 * two words whose space is deleted are joined into the first of them.
 * Declared on a word layer another app shares, it holds for the whole text.
 * See the manual's `Changing a text's body`.
 */
export const SPLIT_ON_SPACE_KEY = 'splitOnSpace';

/**
 * Word layer config key holding the ignored-tokens rule,
 * `{type, whitelist, blacklist}`: under `type: 'unicodePunctuation'` a word made
 * only of punctuation is ignored and each one-character entry of `whitelist` is
 * a letter, under `type: 'blacklist'` the entries of `blacklist` are the words
 * ignored and its one-character entries the only characters that part words.
 * Plaid's text rules and the built-in tokenizer read it. See the manual's
 * `Changing a text's body`.
 */
export const IGNORED_TOKENS_KEY = 'ignoredTokens';

/**
 * Project config key (false to hide): whether the project's tartan shows beside
 * its name. Absent means shown.
 */
export const TARTAN_KEY = 'tartan';

/**
 * Project config key holding the research settings, `{telemetry}`. Client
 * events are recorded only while `telemetry` is true. See the manual's
 * `Research telemetry`.
 */
export const RESEARCH_KEY = 'research';

/**
 * Whether a project records research telemetry: `config.plaid.research.telemetry`
 * is exactly true.
 * @param {object} [config] a project's `config` object
 * @returns {boolean}
 */
export function readResearchTelemetry(config) {
  return config?.[PLAID_NAMESPACE]?.[RESEARCH_KEY]?.telemetry === true;
}

export const ROLES = Object.freeze({
  BASELINE: 'baseline',
  SENTENCE: 'sentence',
  WORD: 'word',
  SYNTACTIC_WORD: 'syntactic-word',
  MORPHEME: 'morpheme',
  TIME_ALIGNMENT: 'time-alignment',
});

/**
 * The role recorded on a layer's `config`, or null if none.
 * @param {object} [config] a layer's `config` object
 * @returns {string|null}
 */
export function readRole(config) {
  const v = config?.[PLAID_NAMESPACE]?.[ROLE_KEY];
  return v == null ? null : v;
}

/**
 * The ignored-tokens rule on a word layer's `config` (see
 * `IGNORED_TOKENS_KEY`), or null if none. The one reader of the key in JS.
 * @param {object} [config] a token layer's `config` object
 * @returns {{type: string, whitelist?: string[], blacklist?: string[]}|null}
 */
export function readIgnoredTokens(config) {
  return config?.[PLAID_NAMESPACE]?.[IGNORED_TOKENS_KEY] ?? null;
}

/**
 * The first layer in `layers` carrying the given role, or null. The single
 * "find a layer by its role" primitive — apps build their named finders
 * (findWordTokenLayer, etc.) on top of this.
 * @template {{config?: object}} T
 * @param {T[] | undefined} layers
 * @param {string} role
 * @returns {T | null}
 */
export function findByRole(layers, role) {
  return (layers || []).find((l) => readRole(l?.config) === role) || null;
}
