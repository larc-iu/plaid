// A conversation as a Markdown document: the questions, the replies with
// their citations expanded by the app (`adapter.citationToMarkdown`), plans
// with their changes and outcome, and errors. Tool traces are summarized in
// one line per reply. Pure: no DOM, so it is unit-tested.

import { fencedLines, linkifyCitations, markdownText } from './citations.js';
import {
  approvedAs,
  omittedLine,
  planRows,
  changesOmitted,
  rowsOmitted,
  ruleCountLine,
  ruleDocuments,
  ruleMoreLine,
  ruleTransitions,
  transitionLine,
  staleLine,
  staleReason,
  stagedLine,
  NEW_PLAN_ASKED,
} from './planChanges.js';
import { formatElapsed } from '../../hooks/useRunProgress.js';
import { msg, t, tc } from '../../lib/i18n.js';
import {
  couldNotOpen,
  namedCitations,
  projectNamesAt,
  reachChanged,
  withProjects,
  homeOnly,
  planProjectAt,
} from './projectReach.js';

// The isolates the service and the tab put around names and values
// (FSI, LRI, RLI, PDI) keep a right-to-left name to itself on screen. In a
// file they are invisible characters a text search trips over, so the lines
// written here go without them. What the person typed is left as it is.
const ISOLATES = /[\u2066-\u2069]/g;
const plain = (text) => String(text ?? '').replace(ISOLATES, '');

// A citation's card, linked into the project it cites: another project the
// conversation reads, or its own.
const cardToMarkdown = (c, ctx) =>
  ctx.adapter.citationToMarkdown(c, { ...ctx, projectId: c.projectId ?? ctx.projectId });

// Reply text with its citations: a citation alone on a line becomes the
// table in place, an inline one a link, and the inline-only ones' tables
// follow the text (the same rules as the tab).
export const replyToMarkdown = (text, citations, ctx) => {
  const byKey = new Map((citations || []).map((c) => [c.key, c]));
  const inline = [];
  const shown = new Set();
  const raw = (text || '').split('\n');
  // A line inside a fenced block is code, whatever it holds.
  const fenced = fencedLines(raw);
  const lines = raw.map((line, i) => {
    if (fenced[i]) return line;
    const key = line.trim();
    if (byKey.has(key)) {
      shown.add(key);
      return cardToMarkdown(byKey.get(key), ctx);
    }
    return linkifyCitations(ctx.adapter, line, byKey, {
      ...ctx,
      onCited: (m, c) => {
        if (!shown.has(m) && !inline.includes(c)) inline.push(c);
      },
    });
  });
  const out = lines.join('\n');
  if (!inline.length) return out;
  return `${out}\n\n**${t('Cited examples')}**\n\n${inline.map((c) => cardToMarkdown(c, ctx)).join('\n\n')}`;
};

// A job card a reply drafted (an unattended job for the user to start): what
// it covers, how it ended, and its instructions as sent, or as drafted.
const JOB_CARD_ENDS = {
  started: msg('Started.'),
  failed: msg('Not started.'),
  replaced: msg('Replaced by a later job card.'),
};
const jobCardToMarkdown = (card) => {
  const names = (card.documents || []).map((d) => d.name || d.id);
  // A settled card keeps only its first names: the rest is counted.
  const more = (card.count ?? names.length) - names.length;
  const listed = markdownText(names.join(', '));
  const docs = card.all
    ? t('All documents ({n})', { n: card.count })
    : more > 0
      ? t('{names} and {n, plural, one {# more} other {# more}}', { names: listed, n: more })
      : listed;
  // A job card's end agrees with « tâche » where a language says so.
  const said =
    card.status === 'discarded'
      ? tc('job', 'Discarded.')
      : JOB_CARD_ENDS[card.status]
        ? t(JOB_CARD_ENDS[card.status])
        : t('Not yet started.');
  const brief = card.status === 'started' ? card.sentBrief : card.brief;
  // What the job fills and whether it may edit the text, as the card's rows
  // say them (a card drafted before cards had them has neither).
  const fills = Array.isArray(card.fills)
    ? card.fills.map((f) => f.name || f.id).join(', ') || t('Nothing')
    : null;
  const setup =
    fills === null
      ? []
      : [
          '',
          markdownText(
            `${
              card.onlyNew === true
                ? t('Fills: {fills}, only on the words the job adds.', { fills })
                : t('Fills: {fills}.', { fills })
            } ${card.editsText ? t('Text: May be edited.') : t('Text: Unchanged.')}`,
          ),
        ];
  return [
    // A proposal until its job started, as the card heads it.
    `**${card.status === 'started' ? t('Job:') : t('Proposed job:')}** ${docs}. (${said})`,
    ...setup,
    '',
    ...(brief ? [markdownText(brief)] : []),
  ].join('\n');
};

// A plan that stopped partway says how much was written in the service's own
// count (`outcome` on the record), which counts each change a folded row
// stands for, as the card's message did.
const planToMarkdown = (plan, status, outcome, inProject, reason, recorded) => {
  const said =
    status === 'applied'
      ? plan?.stampChoice === false
        ? t('Applied.')
        : t(
            'Approved as {how, select, human {human-made} unverified {unverified} contribution {a contribution} other {verified}} and applied.',
            { how: approvedAs(recorded) },
          )
      : status === 'partial'
        ? t('Partly applied: {outcome}', { outcome })
        : status === 'discarded'
          ? t('Discarded.')
          : status === 'stale'
            ? t('Out of date.')
            : status === 'replaced'
              ? t('Replaced by a later plan.')
              : t('Not yet approved.');
  const heading = inProject
    ? t('Proposed changes in {name}:', { name: markdownText(inProject) })
    : t('Proposed changes:');
  const lines = [`**${heading}** ${markdownText(plan.summary)} (${said})`, ''];
  // The card's sentence saying why an out-of-date plan was refused.
  if (status === 'stale' && reason) lines.push(markdownText(staleLine(reason)), '');
  // What the card says of a plan whose rows were not all written: which were,
  // by their place in the plan, on one that stopped partway, and which wrote
  // nothing on an applied one.
  if (status === 'partial' && recorded.unknown)
    lines.push(t('The server did not answer for the rest.'), '');
  const written = new Set(recorded.written || []);
  const unwritten = new Set(recorded.unwritten || []);
  const end = (r) => {
    if (status === 'partial') return written.has(r.index) ? t('(written)') : t('(not written)');
    return status === 'applied' && unwritten.has(r.index) ? t('(nothing written)') : null;
  };
  planRows(plan).forEach((r, i) => {
    // A rule's row is the rule in its words, its count on the line below.
    const said = markdownText(r.rule ? r.change || r.label : r.label);
    lines.push([`${i + 1}. ${said}`, end(r)].filter(Boolean).join(' '));
    if (!r.rule) return;
    // A rule: its count, every document it reaches by name up to the
    // card's cut, and its sample, as the card shows them unfolded.
    const { named, moreDocs, moreChanges } = ruleDocuments(r.rule);
    lines.push(`   - ${ruleCountLine(r.rule, r.replacesWork, r.count)}`);
    if (r.rule.partial) lines.push(`   - ${markdownText(r.rule.partial)}`);
    if (r.rule.mode) lines.push(`   - ${t('Matches {mode}', { mode: r.rule.mode })}`);
    const changes = ruleTransitions(r.rule);
    changes.rows.forEach((tr) => lines.push(`   - ${markdownText(transitionLine(tr))}`));
    if (changes.more) lines.push(`   - ${changes.more}`);
    named.forEach((d) => lines.push(`   - ${markdownText(d.name || d.id)}: ${d.count}`));
    if (moreDocs) lines.push(`   - ${ruleMoreLine(moreDocs, moreChanges)}`);
    (r.rule.sample || []).forEach((c) =>
      lines.push(`   - ${t('For example: {label}', { label: markdownText(c.label) })}`),
    );
  });
  // A long settled plan keeps its first rows only (planRecord.js).
  const omitted = changesOmitted(plan);
  if (rowsOmitted(plan) > 0 && omitted !== 0) lines.push('', omittedLine(omitted));
  if (status === 'applied')
    for (const note of recorded.applyNotes || []) lines.push('', markdownText(note));
  return lines.join('\n');
};

// The files on an item, as the chips under it name them: what was attached to
// a question, what a reply fetched (linked to where it came from, when that is
// a web address), and what a reply made for the user to download.
const WEB = /^https?:\/\//i;
// `label` is a whole message taking the names, `{names}`.
const filesLine = (label, files) =>
  `*${t(label, {
    names: files
      .map((f) => {
        const name = markdownText(f.name || t('file'));
        return f.source && WEB.test(f.source)
          ? `[${name}](<${String(f.source).replace(/[<>\s]/g, encodeURIComponent)}>)`
          : name;
      })
      .join(', '),
  })}*`;

// What a turn did, as the panel lists it: the summary line, then each step's
// label with the text the assistant wrote before it as a quote, and any text
// written after the last step. Outputs stay out.
const workToMarkdown = (out, d) => {
  if (d.stepsSummary && d.steps?.length > 0) {
    out.push(`*${plain(d.stepsSummary)}*`, '');
    for (const s of d.steps) {
      if (s.said) out.push(quoted(s.said), '');
      const label = markdownText(plain(s.label || s.name || ''));
      // A failed step is red in the panel. A change says so in its own words
      // ("Could not plan …"), a read does not.
      // The label is the service's, in English, so testing its words is safe.
      out.push(
        `- ${s.failed && !/^Could not /.test(label) ? t('{label} (failed)', { label }) : label}`,
      );
    }
    out.push('');
  }
  if (d.partial) out.push(quoted(d.partial), '');
};

const quoted = (text) =>
  String(text)
    .split('\n')
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n');

// The day a moment falls on where the reader is, as the web page export and
// the panel say it.
const localDay = (iso) => {
  const at = new Date(iso);
  const two = (n) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
};

export const conversationToMarkdown = (conv, meta, { origin, projectId, projectName, adapter }) => {
  const ctx = { origin, projectId, adapter };
  const out = [`# ${markdownText(meta?.title || t('Conversation'))}`, ''];
  const facts = [];
  if (projectName) facts.push(t('Project: {name}', { name: markdownText(projectName) }));
  if (meta?.model) facts.push(t('Assistant: {names}', { names: markdownText(meta.model) }));
  if (meta?.createdAt) facts.push(t('Started: {date}', { date: localDay(meta.createdAt) }));
  if (facts.length) out.push(facts.join(' · '), '');
  const display = conv?.display || [];
  display.forEach((d, i) => {
    if (d.kind === 'user' && d.auto) {
      // Asked by the harness, not the reader (a plan refused as out of date).
      out.push(`## ${t(NEW_PLAN_ASKED)}`, '', d.text || '', '');
    } else if (d.kind === 'user') {
      out.push(`## ${t('You')}`, '');
      if (reachChanged(display, i)) {
        const line = d.projects?.length ? withProjects(d.projects) : homeOnly(projectName);
        out.push(`*${markdownText(plain(line))}*`, '');
      }
      out.push(d.text || '', '');
      if (d.files?.length) out.push(filesLine(msg('Attached: {names}'), d.files), '');
    } else if (d.kind === 'error') {
      workToMarkdown(out, d);
      // A turn the person stopped is no error.
      out.push(d.stopped ? `> ${plain(d.text)}` : `> **${t('Error:')}** ${plain(d.text)}`, '');
    } else {
      out.push(`## ${t('Assistant')}`, '');
      // What it did before answering, in the service's own words.
      // As the panel shows it: never for a turn that called no tool.
      workToMarkdown(out, d);
      if (typeof d.elapsedMs === 'number')
        out.push(`*${t('Answered in {time}', { time: formatElapsed(d.elapsedMs) })}*`, '');
      if (d.contextNote) out.push(`*${d.contextNote}*`, '');
      const fetched = (d.files || []).filter((f) => !f.made);
      const made = (d.files || []).filter((f) => f.made);
      if (fetched.length) out.push(filesLine(msg('Fetched: {names}'), fetched), '');
      if (made.length) out.push(filesLine(msg('Files: {names}'), made), '');
      if (d.unavailableProjects?.length)
        out.push(`*${markdownText(plain(couldNotOpen(d.unavailableProjects)))}*`, '');
      if (d.text) {
        // A citation into another project is titled with that project's name.
        const cited = namedCitations(d.citations, projectId, projectNamesAt(display, i));
        out.push(plain(replyToMarkdown(d.text, cited, ctx)), '');
      }
      // A search of another project is headed by its name, and followed by
      // what it found, both as the card says them.
      for (const s of d.searches || []) {
        if (s.projectName) out.push(`**${markdownText(plain(s.projectName))}**`, '');
        out.push('```', s.pattern, '```', '');
        const found = adapter.searchLine?.(s);
        if (found) out.push(plain(found), '');
      }
      // What the turn staged, as the line above the card says it.
      if (d.plan && stagedLine(d.plan)) out.push(`*${stagedLine(d.plan)}*`, '');
      if (d.plan)
        out.push(
          plain(
            planToMarkdown(
              d.plan,
              d.status,
              d.outcome,
              planProjectAt(display, i),
              staleReason(d),
              d,
            ),
          ),
          '',
        );
      if (d.job) out.push(plain(jobCardToMarkdown(d.job)), '');
    }
  });
  return (
    out
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd() + '\n'
  );
};

// The file name, from the title. The web page export takes it with `html`.
export const markdownFilename = (meta, suffix = 'md') =>
  `${
    (meta?.title || 'conversation')
      .toLowerCase()
      // Vowel signs and tone marks are part of their letters.
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .match(/^.{0,60}/su)[0] || 'conversation'
  }.${suffix}`;
