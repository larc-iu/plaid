// Field names that carry a writing system in their name.
//
// An importer that makes fields in more than one analysis language puts each
// one's tag in its name ("Gloss (pmy)", "Gloss (en)"; see deriveImportConfig
// in import/flex/config.js), and one that makes them in a single
// language leaves the tag out. That is a NAMING convention: what language a
// field's values are in is recorded on the field itself (config.igt.lang),
// written by every importer, and shown and edited in the Fields settings. The
// exporters read the record and never the name, so renaming a field cannot
// change the language its values go out under. The suffix is read here only to
// PROPOSE a language when a field is made, and its Lexicon field
// (lexiconField.js). A language a maintainer cleared is never filled back in
// from the name.

import { ISO639_1_OF } from './iso639.js';

/**
 * Split a field name into its base and writing system: "gloss (ru)" →
 * { base: 'gloss', ws: 'ru' }, "gloss" → { base: 'gloss', ws: null }. The lazy
 * base makes the LAST parenthesized group the writing system, so a field
 * genuinely named "Note (old)" keeps "Note" as its base, which is what the
 * importer meant by it in the first place.
 */
export function parseFieldName(name) {
  const m = /^(.*?)(?: \(([^()]+)\))?$/.exec(String(name ?? ''));
  return { base: m?.[1] ?? '', ws: m?.[2] ?? null };
}

// A BCP 47-shaped tag: two or three letters, then subtags. Loose on purpose —
// it only has to separate a writing system from the other things people put in
// parentheses ("Translation (free)", "Gloss (broad)").
const LANG_TAG = /^[a-z]{2,3}(-[A-Za-z0-9]{1,8})*$/;

/** Whether a string is shaped like a language tag on its own ("nl", "oni"). */
export const isLangTag = (s) => LANG_TAG.test(String(s ?? ''));

/**
 * The writing system a field name declares, or null. Unlike parseFieldName this
 * one judges the suffix: only a language-tag-shaped one counts, because a wrong
 * tag here becomes a wrong `lang` on the way out.
 */
export const fieldNameLang = (name) => {
  const { ws } = parseFieldName(name);
  return ws && isLangTag(ws) ? ws : null;
};

/**
 * A field or lexicon key named for the language it is in: "Gloss (pmy)",
 * "Translation (Russian)". THE ONLY WRITER of the bracket, so what the
 * importers put in it and what `fieldNameLang` reads back out of it cannot
 * drift apart. Whatever else a name has to say goes in words, never in the
 * bracket: an ELAN tier qualified by a FLEx item code came back as a field in
 * the language "pos" and both FLEx exporters tagged its values with it.
 *
 * `tag` is a language tag, or a language's name where the source gives no tag.
 */
export const withLangSuffix = (base, tag) => `${base} (${tag})`;

/**
 * The writing system a field's values go out under, most trustworthy first:
 * an explicit override from the export preset, then what the FIELD ITSELF
 * records (config.igt.lang), then the preset's one tag for glosses and
 * translations. Never the field's name: see the note at the top.
 *
 * The FLEx exporter and the screen that configures it both resolve through
 * here, so the tag shown beside a field is the tag it goes out under. They
 * disagreed once, and a preview that lies about the export is worse than no
 * preview: FLEx keeps one value per writing system, so two fields landing on
 * the same tag lose one of them without a word.
 *
 * @param {{overrides?: object, fieldLangs?: object, analysis?: string}} langs
 * @param {'Sentence'|'Word'|'Morpheme'} scope
 */
export const resolveFieldLang = (langs, scope, field) =>
  writingSystemTag(
    langs?.overrides?.[field] || langs?.fieldLangs?.[`${scope}:${field}`] || langs?.analysis || '',
  );

/**
 * A language code as a file's writing-system tag. One fixed rule: a bare
 * lowercase ISO 639-3 code that has a two-letter ISO 639-1 code goes out as
 * that code, so `eng` goes out as `en` and `tur` as `tr`, the tags FLEx gives
 * those languages. FLEx itself never writes such a code, so no tag a FLEx
 * import brought in is changed. Every other value goes out exactly as stored:
 * a code with no two-letter one (`lez`, `arb`, `cmn`), a tag with subtags
 * (`spa-x-ipa`, `qaa-x-Kal`), any case, a Glottocode. Canonicalizing more
 * (Intl's `tl` to `fil`, `cmn` to `zh`, lowercased private use) would give an
 * imported writing system a new id, and FLEx a new writing system on
 * re-import.
 */
export const writingSystemTag = (tag) => {
  const s = typeof tag === 'string' ? tag.trim() : '';
  return /^[a-z]{3}$/.test(s) && Object.hasOwn(ISO639_1_OF, s) ? ISO639_1_OF[s] : s;
};

// A field's identity on a layer: the same name can exist at two scopes (a
// FieldWorks import gives "Gloss" and "POS" at both Word and Morpheme scope),
// so nothing may key on the name alone.
export const fieldKey = (f) => `${f.scope}:${f.name}`;
