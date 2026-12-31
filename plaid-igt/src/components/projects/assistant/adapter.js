// What the shared Assistant tab cannot know without knowing this app: how IGT
// addresses a place in a document (`s3.w2.m1`), where that place is in the
// editor, and how a cited sentence is drawn (an interlinear table).
//
// This is the whole of IGT's side of the tab. The generic half is
// plaid-ui/src/components/assistant/, and plaid-ud has an adapter of its own.
import { APP_ROUTES, parseSentenceHref } from '../../../appRoutes.js';
import { fromTextValue, withFromText } from '../../../domain/fromText.js';
import { readInitialized, readLanguages } from '../../../domain/igtConfig.js';
import { isTagsetPlan, writeTagsetPlan } from '../../../domain/tagsetPlan.js';
import { isFieldPlan, writeFieldPlan } from '../../../domain/fieldPlan.js';
import { putRulesInForce } from '../settings/putRulesInForce.js';
import { ExampleCard } from './ExampleCard.jsx';
import { JobCard } from './JobCard.jsx';
import { PlanChange } from './PlanChange.jsx';
import { SearchCard } from './SearchCard.jsx';
import { searchLine } from './searchLine.js';
import { isNotePlan, writeNotePlan } from './notePlan.js';
import { citationToMarkdown } from './citationMarkdown.js';
import { citationHighlights, citationRows, citationTitle, sentenceHref } from './cite.js';
import { msg, t } from '@ui/lib/i18n.js';

// Cite tags, plus the older `{{Doc sN}}` braces and bare "s32.w16" references
// (the service resolves those only when the turn read a single document).
export const CITE_RE =
  /<\s*cite\b[^<>]*?\/?\s*>(?:[ \t]*<\s*\/\s*cite\s*>)?|\{\{?\s*[^{}\n]+?\s+s\d+(?:\.w\d+(?:\.m\d+)?)?\s*\}\}?|(?<![\w{.])s\d+(?:\.w\d+(?:\.m\d+)?)?\b/g;

// Where a citation opens and what it is called (cite.js, shared with the card).
export { citationHighlights, citationRows, citationTitle, sentenceHref };

// --- where a planned change lands ---------------------------------------------
// The service locates every change (plaid-agent's igt/changes.py): `where`
// names the document and, for a token change, the sentence, word, and
// morpheme, with the word's offset for the editor's deep link.

// The editor's deep link for a change, or null when there is nothing to open.
export const changeHref = (projectId, where) => {
  if (!where) return null;
  if (where.kind === 'token') {
    const word = where.word ? where.begin : null;
    return `#${APP_ROUTES.sentence(projectId, where.documentId, where.sentenceId, { word })}`;
  }
  if (where.kind === 'document') return `#/projects/${projectId}/documents/${where.documentId}`;
  if (where.kind === 'entry' && where.vocabId) return `#/vocabularies/${where.vocabId}`;
  return null;
};

// `s3.w2.m1`: the short reference the assistant and the person share.
export const changeRef = (where) => {
  if (!where || where.kind !== 'token') return '';
  return (
    `s${where.sentence}` +
    (where.word ? `.w${where.word}` : '') +
    (where.morpheme ? `.m${where.morpheme}` : '')
  );
};

// What the link's tooltip says: the place in words.
export const changeTitle = (where) => {
  if (!where) return '';
  if (where.kind === 'token') {
    const v = {
      name: where.documentName,
      sentence: where.sentence,
      word: where.word,
      morpheme: where.morpheme,
    };
    if (where.word && where.morpheme)
      return t('{name}, sentence {sentence}, word {word}, morpheme {morpheme}', v);
    if (where.word) return t('{name}, sentence {sentence}, word {word}', v);
    if (where.morpheme) return t('{name}, sentence {sentence}, morpheme {morpheme}', v);
    return t('{name}, sentence {sentence}', v);
  }
  if (where.kind === 'document') return where.documentName || '';
  if (where.kind === 'entry')
    return where.vocabName ? `${where.vocabName}: ${where.form}` : where.form || '';
  return '';
};

// The heading a change is filed under: its document, or the lexicon for an
// entry. Changes with no location share one untitled group.
const noteHref = (projectId, noteId) => `#/projects/${projectId}?tab=notes&note=${noteId}`;

const groupOf = (projectId, where) => {
  if (!where) return { key: 'other', title: t('Other changes'), href: null };
  if (where.kind === 'entry')
    return {
      key: `entry:${where.vocabId || ''}`,
      title: where.vocabName || t('Lexicon'),
      href: changeHref(projectId, where),
    };
  if (where.kind === 'note')
    return {
      key: `note:${where.noteId}`,
      title: t('Grammar note: {title}', { title: where.title || t('Untitled') }),
      // A new note is there once the plan is applied, and its row links to it.
      href: where.created ? null : noteHref(projectId, where.noteId),
    };
  return {
    key: `doc:${where.documentId}`,
    title: where.documentName || where.documentId,
    href: changeHref(projectId, { kind: 'document', documentId: where.documentId }),
  };
};

// What a plan row shows for a change: the place as a link, plus the short
// reference beside it. A token change names the word (a whole-sentence one
// names the sentence and shows its text), an entry change names the form.
const changePlace = (projectId, where) => {
  if (!where) return null;
  const href = changeHref(projectId, where);
  const title = changeTitle(where);
  if (where.kind === 'token')
    return where.word
      ? { href, title, name: where.surface, detail: changeRef(where) }
      : {
          href,
          title,
          name: t('Sentence {sentence}', { sentence: where.sentence }),
          detail: where.surface,
        };
  if (where.kind === 'entry') return { href, title, name: where.form, detail: null };
  return null;
};

// A change's link as the panel beside a document shows it: one to the lexicon
// carries the document, so the lexicon page has the way back to it.
const hrefFrom = (href, subject) =>
  subject?.kind === 'document' && href?.startsWith('#/vocabularies/')
    ? withFromText(href, fromTextValue({ projectId: subject.projectId, documentId: subject.id }))
    : href;

// A link back into a document this app is showing: the document it names and
// the sentence to put in view, or null when it points somewhere else.
// The same link, read back. `focusWord` has to come with it: the island uses
// it to land on the cited WORD, so dropping it made an in-place scroll deliver
// less than opening the very same link in a new tab.
export const parseCitationHref = (href) => {
  const link = parseSentenceHref(href);
  return link && { documentId: link.documentId, focus: link.sentenceId, begin: link.word };
};

// The project's Assistant tab, on a new conversation.
export const assistantTabPath = (projectId) => `/projects/${projectId}?tab=assistant`;

export const IGT_ASSISTANT = {
  app: 'igt',
  command: 'plaid-igt-agent',
  // The tab's opening line, read when the tab is drawn: a getter, so the
  // message is looked up in the language of the page, not at module load.
  get intro() {
    return t('Ask about the corpus or the lexicon, or ask for changes.');
  },
  // What a plan is rewriting when it changes the text rather than an
  // annotation of it. This app's word for it, on the tab it is edited on, as
  // the whole sentence the plan card shows (`textRewrites`). `textName` is
  // the contract's older member, read only where `textRewrites` is missing.
  textRewrites: msg(
    '{n, plural, one {# change rewrites your baseline text.} other {# changes rewrite your baseline text.}}',
  ),
  textName: 'your baseline text', // i18n-ignore: the old member, read only where textRewrites is missing
  convHref: (projectId, id) => `/projects/${projectId}?tab=assistant&conversation=${id}`,
  CITE_RE,
  citationTitle,
  citationHref: sentenceHref,
  ExampleCard,
  citationToMarkdown,
  // An unattended job a reply drafted, which the page starts (JobCard.jsx).
  JobCard,
  // A search a reply wrote for the reader to run (SearchCard.jsx).
  SearchCard,
  searchLine,
  // A change to a grammar note, or a document of examples, on a plan card.
  ChangeDetail: PlanChange,
  changePlace,
  groupOf,
  hrefFrom,
  parseCitationHref,
  // The assistant reads a project set up for IGT, and no other.
  opensProject: (project) => readInitialized(project?.config),
  projectLanguage: (project) => {
    const { object } = readLanguages(project?.config);
    return object.name || object.tag;
  },
  // A plan of tagset changes is settings, which the assistant's delegated
  // token may not write: written here, with the user's session, before the
  // approval goes (domain/tagsetPlan.js). Then every field's rules are put
  // in force as a settings save leaves them: the fields whose rules the plan
  // changes inside the plan's own operation (its audit ref), as part of what
  // it did, and any other field apart, under the heal's own operation, since
  // that brings back a field the plan never touched.
  // A plan of new fields is settings too (domain/fieldPlan.js), written the
  // way the Fields settings write one, which then put every field's rules in
  // force.
  // Changes to a grammar note go through the Grammar notes tab's own store,
  // on the client that tab reads with (notePlan.js).
  writesFirst: (plan) => isTagsetPlan(plan) || isFieldPlan(plan) || isNotePlan(plan),
  writeFirst: async ({ client, projectId, plan, operation, approval }) => {
    if (isNotePlan(plan)) return writeNotePlan({ ...approval, projectId, plan });
    if (isFieldPlan(plan)) {
      const wrote = await writeFieldPlan(client, projectId, plan, operation);
      if (wrote) await putRulesInForce(client, projectId);
      return wrote;
    }
    if (!isTagsetPlan(plan)) return false;
    let own = null;
    let named = [];
    const wrote = await writeTagsetPlan(client, projectId, plan, operation, {
      afterWrite: async (fieldIds) => {
        own = new Set(fieldIds);
        if (!own.size) return;
        named =
          (await putRulesInForce(client, projectId, { layers: own.has.bind(own), quiet: true })) ??
          [];
      },
    });
    if (wrote) {
      await putRulesInForce(client, projectId, { layers: (id) => !own?.has(id), named });
    }
    return wrote;
  },
  // Each stands in for the person's own message: shown, and sent when
  // clicked, in the reader's language (the tab calls t() on it).
  examples: [
    msg('Which words in this project are still unglossed?'),
    msg('Are the glosses for the most common suffix consistent?'),
    msg('Summarize the noun morphology you can see in the corpus.'),
  ],
};
