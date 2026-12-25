import { Fragment, useMemo, useState } from 'react';
import { Check, X, Loader2, ChevronDown, PenLine, UserCheck, FolderOpen } from 'lucide-react';
import { Button } from '../ui/button.jsx';
import { Badge } from '../ui/badge.jsx';
import { cn } from '../../lib/utils.js';
import {
  approvedLine,
  collapseGroups,
  changeCount,
  changesOmitted,
  groupRows,
  omittedLine,
  planRows,
  ROWS_COLLAPSED,
  rowsOmitted,
  RULE_DOCUMENTS_SHOWN,
  ruleCountLine,
  ruleDocuments,
  ruleMoreLine,
  ruleTransitions,
  textRewrites,
  workReplaced,
} from './planChanges.js';
import { useExport } from './exportContext.js';
import { t, tx } from '../../lib/i18n.js';
import { humanizeError } from '../../lib/errors.js';
import { formatNumber } from '../../lib/formatNumber.js';

// A proposed change set, row by row, with its apply controls.
// A proposed plan: what it does in one line, every change as a row under the
// document or lexicon it lands in, and the decision. Once settled it stays in
// the transcript as a record.
export const PlanCard = ({
  plan,
  status,
  // A plan that stopped partway: the rows written in full, how much was
  // written in the service's own count (a folded row counts each of its
  // changes), and whether the server went quiet on the rest.
  written,
  outcome,
  // An applied plan: what applying it said (a contributor's confirmation
  // accepted as their contribution, a change another one superseded), and
  // the rows it wrote nothing for.
  notes,
  unwritten,
  unknown = false,
  // An out-of-date plan: why, in the service's words (what a rule matched
  // when planned and now, a document that changed).
  reason = null,
  // An out-of-date plan the service asked the assistant to plan again
  // (`replanned` on the record), and whether that new plan is being made
  // now, by the turn running in this conversation.
  replanned = false,
  replanning = false,
  // Why the last approval of this still undecided plan wrote nothing (a
  // document locked elsewhere, a change the server refused), in the
  // service's words, as the record keeps it (`refused`).
  refused = null,
  // What to do instead of planning again as before, in the service's words
  // (`advice`): "Ask the assistant to plan again without the delete."
  advice = null,
  // How a plan that wrote was approved, as the record keeps it.
  recordedAsHuman,
  recordedAsUnverified = false,
  recordedAsContribution = false,
  // An out-of-date plan the reader discarded. It stays out of date (the
  // record of an approval that was refused) and offers nothing more.
  dismissed = false,
  applying,
  canWrite,
  // The reader may write, but a past version of the document is on screen.
  overPast = false,
  busy,
  onApprove,
  onDiscard,
  contributor = false,
  projectId,
  // The project the plan writes in, named when the conversation reads other
  // projects too, so a reader never takes a plan for one of theirs.
  planProject = null,
  adapter,
  // Called when the card is expanded to show every change (research
  // telemetry's `plan.opened`, recorded by the chat around it).
  onOpen,
  // A transcript read by someone other than its owner: the card shows what
  // the plan is and how it ended, and offers no decision.
  readOnly = false,
}) => {
  const allRows = useMemo(() => planRows(plan), [plan]);
  const groups = useMemo(
    () => groupRows(allRows, projectId, adapter),
    [allRows, projectId, adapter],
  );
  // The web page export shows every change, unscrolled: it has no button to
  // show the rest and may be printed.
  const exported = !!useExport();
  // Rows an app draws itself are texts to read before approving, so none of
  // them is folded or scrolled away.
  const drawnByApp = !!adapter.ChangeDetail && groups.some((g) => g.rows.some((r) => r.detail));
  const [expanded, setExpanded] = useState(
    exported || drawnByApp || allRows.length <= ROWS_COLLAPSED,
  );
  // Rewriting the text is not the same kind of act as annotating it: an
  // annotation can be set again, a transcription that has been retyped is
  // gone. The summary counts a text edit alongside a field value, which reads
  // as one more line of the same thing, so the card says it separately.
  // A settled plan's record keeps its first rows, and counts what the rest
  // held (`omitted`, planRecord.js), so these stay the plan's own totals.
  const omitted = rowsOmitted(plan);
  const rewrites = useMemo(
    () => textRewrites(allRows) + (Number(plan.omitted?.writesText) || 0),
    [allRows, plan],
  );
  // Approving is the person's own act, so a plan may change what someone made
  // or accepted, and the card says how many of its changes do.
  const replaced = useMemo(
    () => workReplaced(allRows) + (Number(plan.omitted?.replacesWork) || 0),
    [allRows, plan],
  );
  const [asHuman, setAsHuman] = useState(!!recordedAsHuman);
  const humanId = `plan-human-${plan.id}`;
  const shown = expanded ? { groups, hidden: 0 } : collapseGroups(groups);
  // A document's count is all of its changes, folded or not (REV-RL1-R2-1).
  const groupChanges = useMemo(
    () => new Map(groups.map((g) => [g.key, changeCount(g.rows)])),
    [groups],
  );
  const undecided = status === null;
  // Refused because what it changes has changed since: approving again would
  // only be refused again.
  const stale = status === 'stale';
  // A later turn staged a plan of its own, which restates what still applies.
  const superseded = status === 'replaced';
  // Stopped partway, and settled so: finishing it is a new plan.
  const partial = status === 'partial';
  const writtenRows = useMemo(() => new Set(partial ? written || [] : []), [partial, written]);
  const applied = status === 'applied';
  // A plan that will not be written warns of nothing.
  const unwritable = status === 'discarded' || stale || superseded;
  const unwrittenRows = useMemo(
    () => new Set(applied ? unwritten || [] : []),
    [applied, unwritten],
  );
  // Only values kept as they are, or corpus-wide changes left with none:
  // approving it would write nothing, so it can only be discarded (Luke
  // 2026-10-16).
  const nothingToWrite =
    undecided &&
    allRows.length > 0 &&
    allRows.every((r) => r.kept || r.writesNothing) &&
    omitted === 0;
  // Every number of changes the card shows counts changes, as the line above
  // it does, or is not shown (`changeCount`).
  const total = changeCount(allRows);
  const more = changesOmitted(plan);
  return (
    <div
      className={cn(
        'rounded-lg border px-3 py-2 text-sm',
        undecided && 'border-primary/40 bg-primary/5',
        status === 'applied' && 'border-success/40 bg-success/5',
        partial && 'border-warning/40 bg-warning/10',
        // An out-of-date plan Plaid asked a new plan for stays legible: why it
        // was not applied is read at the place Approve was pressed, beside
        // the new plan. Any other fades, as it did.
        (status === 'discarded' || (stale && !replanned) || superseded) && 'opacity-60',
      )}
    >
      {/* The summary wraps in its own column, so a badge keeps to the first
          line beside it rather than wrapping onto a line of its own. */}
      <div className="flex items-start gap-2 [&>.ml-auto]:shrink-0">
        <span className="shrink-0 font-medium">{t('Proposed changes')}</span>
        <span className="min-w-0 flex-1 text-muted-foreground">{plan.summary}</span>
        {status === 'applied' && (
          <Badge variant="secondary" className="ml-auto">
            <Check className="mr-1 h-3 w-3" /> {t('Applied')}
          </Badge>
        )}
        {status === 'discarded' && (
          <Badge variant="outline" className="ml-auto">
            {t('Discarded')}
          </Badge>
        )}
        {stale && (
          <Badge variant="outline" className="ml-auto">
            {t('Out of date')}
          </Badge>
        )}
        {superseded && (
          <Badge variant="outline" className="ml-auto">
            {t('Replaced')}
          </Badge>
        )}
        {partial && (
          <Badge variant="outline" className="ml-auto">
            {t('Partly applied')}
          </Badge>
        )}
        {applying && (
          <Badge variant="secondary" className="ml-auto">
            <Loader2 className="mr-1 h-3 w-3 animate-spin" /> {t('Applying…')}
          </Badge>
        )}
        {/* Read by someone who cannot decide it: the state, in place of the
            buttons. */}
        {readOnly && undecided && !applying && (
          <Badge variant="outline" className="ml-auto">
            {t('Waiting for approval')}
          </Badge>
        )}
      </div>
      {planProject && (
        <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
          <FolderOpen className="h-3 w-3 shrink-0" />
          <span className="min-w-0 truncate">
            {tx('In <bdi>{name}</bdi>', {
              name: planProject,
              bdi: (c) => <bdi className="font-medium text-foreground">{c}</bdi>,
            })}
          </span>
        </div>
      )}
      {partial && (
        <p className="mt-2 text-xs text-muted-foreground">
          {outcome}
          {unknown && ` ${t('The server did not answer for the rest.')}`}
        </p>
      )}
      {/* A plan with no stamp to choose was approved with one Approve, so no
          stamp is named (H2-9-1). */}
      {(applied || partial) && plan.stampChoice !== false && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="plan-approved-as">
          {approvedLine({
            asHuman: recordedAsHuman,
            asUnverified: recordedAsUnverified,
            contributed: recordedAsContribution,
          })}
        </p>
      )}
      {applied && notes?.length > 0 && (
        <div className="mt-2 text-xs text-muted-foreground" data-testid="apply-notes">
          {notes.map((n, i) => (
            <p key={i}>{n.charAt(0).toUpperCase() + n.slice(1)}.</p>
          ))}
        </div>
      )}
      {rewrites > 0 && !unwritable && (
        <p className="mt-1.5 flex items-center gap-1.5 text-xs text-warning-foreground">
          <PenLine className="h-3.5 w-3.5 shrink-0" />
          {adapter.textRewrites
            ? t(adapter.textRewrites, { n: rewrites })
            : t('{n, plural, one {# change rewrites {text}.} other {# changes rewrite {text}.}}', {
                n: rewrites,
                text: adapter.textName,
              })}
        </p>
      )}
      {replaced > 0 && !unwritable && (
        <p className="mt-1.5 flex items-center gap-1.5 text-xs text-warning-foreground">
          <UserCheck className="h-3.5 w-3.5 shrink-0" />
          {t(
            '{n, plural, one {# change replaces accepted work.} other {# changes replace accepted work.}}',
            { n: replaced },
          )}
        </p>
      )}
      {/* A size container, so a row's place can be held to a share of the
          card's own width: the panel is narrow and the tab is wide, and a
          fixed cap left the change itself one letter wide in the panel. */}
      <div
        className={cn(
          'mt-1 overflow-auto [container-type:inline-size]',
          !exported && !drawnByApp && 'max-h-80',
        )}
      >
        <table className="w-full border-collapse text-xs leading-5">
          <tbody>
            {shown.groups.map((g) => (
              <Fragment key={g.key}>
                {g.rule && (
                  <RuleRow
                    row={g.rows[0]}
                    projectId={projectId}
                    adapter={adapter}
                    open={exported}
                    written={partial ? writtenRows.has(g.rows[0].index) : undefined}
                  />
                )}
                {!g.rule && (
                  <tr>
                    <th
                      colSpan={2}
                      scope="colgroup"
                      className="pt-2 text-left font-medium text-foreground"
                    >
                      {g.href ? (
                        <a href={g.href} className="hover:underline">
                          {g.title}
                        </a>
                      ) : (
                        g.title
                      )}
                      {/* A settled plan cut to its first rows does not know
                          how many of the rest were here: it says how many it
                          shows, above "and n more changes". */}
                      {/* Changes only: a kept value, or a corpus-wide change
                          settled to none, writes nothing. */}
                      {groupChanges.get(g.key) > 0 && (
                        <span className="ml-1.5 font-normal text-muted-foreground">
                          {omitted > 0
                            ? t('{n, number} shown', { n: groupChanges.get(g.key) })
                            : formatNumber(groupChanges.get(g.key))}
                        </span>
                      )}
                    </th>
                  </tr>
                )}
                {!g.rule &&
                  g.rows.map((r) => (
                    <ChangeRow
                      key={r.index}
                      row={r}
                      projectId={projectId}
                      adapter={adapter}
                      written={
                        partial
                          ? writtenRows.has(r.index)
                          : unwrittenRows.has(r.index)
                            ? false
                            : undefined
                      }
                      nothingWritten={unwrittenRows.has(r.index)}
                      applied={applied && !unwrittenRows.has(r.index)}
                    />
                  ))}
              </Fragment>
            ))}
            {omitted > 0 && more !== 0 && shown.hidden === 0 && (
              <tr>
                <td colSpan={2} className="pt-2 text-muted-foreground" data-testid="rows-omitted">
                  {omittedLine(more)}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {shown.hidden > 0 && (
        <button
          type="button"
          onClick={() => {
            setExpanded(true);
            onOpen?.();
          }}
          className="mt-1 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className="h-3 w-3" />{' '}
          {total == null
            ? omitted > 0
              ? t('Show more')
              : t('Show all')
            : omitted > 0
              ? t('Show {n, number}', { n: total })
              : t('Show all {n, number}', { n: total })}
        </button>
      )}
      {/* Where the buttons were, so it is read where Approve was pressed: a
          fact in the card's own tone, not an alarm. The reason is
          `staleReason` (planChanges.js). */}
      {stale && (
        <div
          role="status"
          data-testid="stale-reason"
          className="mt-2 rounded-md border bg-muted/60 px-3 py-2 text-sm text-foreground"
        >
          <p>
            <span className="font-medium">{t('Not applied.')}</span>{' '}
            {reason
              ? /[.!?]$/.test(reason)
                ? reason
                : `${reason}.`
              : t('Changed since this plan was made.')}
          </p>
          {replanned ? (
            <p className="mt-1" data-testid="replan-line">
              {replanning
                ? t('The assistant is making a new plan.')
                : t('The assistant was asked for a new plan.')}
            </p>
          ) : (
            !dismissed &&
            !readOnly && <p className="mt-1">{advice || t('Ask the assistant to plan again.')}</p>
          )}
        </div>
      )}
      {stale && !dismissed && !readOnly && !replanned && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={onDiscard} disabled={busy}>
            <X className="h-4 w-4" /> {t('Discard')}
          </Button>
        </div>
      )}
      {nothingToWrite && !readOnly && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground" data-testid="nothing-to-write">
            {t('Nothing to write')}
          </span>
          <Button type="button" size="sm" variant="outline" onClick={onDiscard} disabled={busy}>
            <X className="h-4 w-4" /> {t('Discard')}
          </Button>
        </div>
      )}
      {undecided && refused && !applying && (
        <p
          role="status"
          data-testid="plan-refused"
          className="mt-2 rounded-md border bg-muted/60 px-3 py-2 text-sm text-foreground"
        >
          {/* Filtered as the toast for the same failure is: a server's text
              naming an id is not shown. */}
          {humanizeError(new Error(refused), t('Failed to apply the changes.'))}
        </p>
      )}
      {undecided && !nothingToWrite && !readOnly && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {/* Two buttons of equal weight, always, and the person chooses how
              every change is recorded (the owner's ruling, 2026-11-12). Neither
              is the default, and none is focused, so Enter approves nothing.
              "Record as human-made" wins over both: ticked, one Approve. A plan
              of only changes that write no value of the assistant's
              (confirmations, deletions: the service's `stampChoice: false`)
              offers one Approve too (the owner's ruling, 2026-11-18: one
              button when there is nothing to choose). A parse keeps two. */}
          {canWrite && (asHuman || plan.stampChoice === false) ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              title={asHuman ? t('Record every change as your own work.') : undefined}
              onClick={() => onApprove({ asHuman, asUnverified: false })}
              disabled={busy}
            >
              <Check className="h-4 w-4" /> {t('Approve')}
            </Button>
          ) : canWrite ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                title={t("Record the assistant's values as its proposals, unconfirmed.")}
                onClick={() => onApprove({ asHuman: false, asUnverified: true })}
                disabled={busy}
              >
                <Check className="h-4 w-4" /> {t('Approve as unverified')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                title={
                  contributor
                    ? t("Record the assistant's values as your contribution, for a reviewer.")
                    : t("Record the assistant's values as its work, verified by you.")
                }
                onClick={() => onApprove({ asHuman: false, asUnverified: false })}
                disabled={busy}
              >
                <Check className="h-4 w-4" />{' '}
                {contributor ? t('Approve as your contribution') : t('Approve as verified')}
              </Button>
            </>
          ) : (
            <span className="text-muted-foreground">
              {overPast
                ? t('Applying needs the current version of the document.')
                : t('Applying needs write access.')}
            </span>
          )}
          <Button type="button" size="sm" variant="outline" onClick={onDiscard} disabled={busy}>
            <X className="h-4 w-4" /> {t('Discard')}
          </Button>
          {/* What goes into a person's own notes is marked there as the
              assistant's until they check it. */}
          {canWrite && !contributor && !plan.own && (
            <label
              htmlFor={humanId}
              className="ml-auto flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground"
              title={t('Record every change as your own work.')}
            >
              <input
                id={humanId}
                type="checkbox"
                className="h-3.5 w-3.5"
                checked={asHuman}
                disabled={busy}
                onChange={(e) => setAsHuman(e.target.checked)}
              />
              {t('Record as human-made')}
            </label>
          )}
        </div>
      )}
    </div>
  );
};

// One rule: a stored change standing for many (core/rules.py in plaid-agent).
// The rule in its own words, its count and how it matches, every distinct
// change it makes (the surprising ones first), then, unfolded, each document
// it reaches with its count, as a link into the editor, and a sample of its
// changes as ordinary rows. The web page export shows it unfolded.
const RuleRow = ({ row, projectId, adapter, open: openFirst = false, written }) => {
  const [open, setOpen] = useState(openFirst);
  const { named, moreDocs, moreChanges } = ruleDocuments(row.rule);
  const shownDocs = openFirst ? named : named.slice(0, RULE_DOCUMENTS_SHOWN);
  const unnamed = named.length - shownDocs.length;
  const sample = row.rule.sample || [];
  const changes = ruleTransitions(row.rule);
  return (
    <>
      <tr
        className={cn('align-top', written === false && 'text-muted-foreground')}
        data-rule="true"
        data-written={written === undefined ? undefined : String(written)}
      >
        <td colSpan={2} className="pt-2 pb-0.5">
          {written && (
            <Check
              className="mr-1 inline h-3 w-3 align-[-2px] text-success"
              aria-label={t('Written')}
            />
          )}
          {row.writesText > 0 && (
            <Badge
              variant="outline"
              className="mr-1.5 border-warning/40 px-1 py-0 align-[1px] text-[10px] font-medium text-warning-foreground"
            >
              {t('Rewrite')}
            </Badge>
          )}
          {row.replacesWork > 0 && (
            <Badge
              variant="outline"
              className="mr-1.5 border-warning/40 px-1 py-0 align-[1px] text-[10px] font-medium text-warning-foreground"
            >
              {t('Accepted')}
            </Badge>
          )}
          <span className="font-medium text-foreground">{row.change ?? row.label}</span>
          <span className="ml-1.5 text-muted-foreground">
            {ruleCountLine(row.rule, row.replacesWork, row.count)}
          </span>
          {row.rule.mode && (
            <span className="ml-1.5 text-muted-foreground" data-rule-mode="true">
              · {row.rule.mode}
            </span>
          )}
          {!openFirst && (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
              className="ml-1.5 inline-flex items-center gap-0.5 text-muted-foreground hover:text-foreground"
            >
              <ChevronDown className={cn('h-3 w-3', open && 'rotate-180')} />
              {open ? t('Hide') : t('Show places')}
            </button>
          )}
        </td>
      </tr>
      {row.rule.partial && (
        <tr>
          <td
            colSpan={2}
            className="py-0.5 pl-3 font-medium text-warning-foreground"
            data-rule-partial
          >
            {row.rule.partial}
          </td>
        </tr>
      )}
      {changes.rows.map((tr, i) => (
        <tr key={`change:${i}`} className="align-top" data-rule-change={i}>
          <td className="w-px whitespace-nowrap py-0.5 pl-3 pr-4">
            <bdi>&quot;{tr.from}&quot;</bdi> → <bdi>&quot;{tr.to}&quot;</bdi>
          </td>
          <td className="py-0.5 text-muted-foreground">
            {formatNumber(tr.count)}
            {tr.notes.length > 0 && (
              <span className="ml-1.5 font-medium text-warning-foreground">
                {tr.notes.join(', ')}
              </span>
            )}
          </td>
        </tr>
      ))}
      {changes.more && (
        <tr>
          <td colSpan={2} className="py-0.5 pl-3 text-muted-foreground">
            {changes.more}
          </td>
        </tr>
      )}
      {open &&
        shownDocs.map((d) => {
          const { href, title } = adapter.groupOf(projectId, {
            kind: 'document',
            documentId: d.id,
            documentName: d.name,
          });
          return (
            <tr key={`doc:${d.id}`} className="align-top" data-rule-document={d.id}>
              <td className="w-px whitespace-nowrap py-0.5 pl-3 pr-4">
                {href ? (
                  <a href={href} className="font-medium text-foreground hover:underline">
                    {title}
                  </a>
                ) : (
                  <span className="font-medium">{title}</span>
                )}
              </td>
              <td className="py-0.5 text-muted-foreground">{formatNumber(d.count)}</td>
            </tr>
          );
        })}
      {open && (unnamed > 0 || moreDocs > 0) && (
        <tr>
          <td colSpan={2} className="py-0.5 pl-3 text-muted-foreground">
            {ruleMoreLine(
              unnamed + moreDocs,
              named.slice(shownDocs.length).reduce((n, d) => n + d.count, 0) + moreChanges,
            )}
          </td>
        </tr>
      )}
      {open && sample.length > 0 && (
        <tr>
          <th
            colSpan={2}
            scope="colgroup"
            className="pt-1 pl-3 text-left font-normal text-muted-foreground"
          >
            {t('For example')}
          </th>
        </tr>
      )}
      {open &&
        sample.map((c, i) => (
          <ChangeRow
            key={`sample:${i}`}
            row={{
              index: `${row.index}:${i}`,
              where: c.where || null,
              change: c.change || null,
              label: c.label || '',
              writesText: Number(c.writesText) || 0,
              replacesWork: Number(c.replacesWork) || 0,
            }}
            projectId={projectId}
            adapter={adapter}
            indent
            // A rule's sample is spread over its documents: each row names its
            // own.
            documentName={c.where?.documentName ?? null}
          />
        ))}
    </>
  );
};

// One change: where it lands, as a link into the editor, and what changes.
// The app says what that place is called and where it opens
// (`adapter.changePlace`); a change with no location shows its label alone.
//
// An ordinary anchor, no `target`. A row pointing into the document the panel
// is docked beside scrolls it in place, and every other row navigates the way
// any link does, which is what the delegated handler on the turn around this
// card arranges (Turn.jsx). Opening a new browser tab for every row was the
// panel's one link that behaved differently from the rest of the app, and it
// left the thread behind on a navigation the panel is built to survive.
// On a plan that stopped partway, `written` says whether this change was
// written in full: a check if so, faded if not. On an applied plan,
// `nothingWritten` marks a change that wrote nothing (a contributor's
// confirmation of other contributors' work only), faded and said so.
const ChangeRow = ({
  row,
  projectId,
  adapter,
  written,
  nothingWritten = false,
  applied = false,
  indent = false,
  documentName = null,
}) => {
  const place = adapter.changePlace(projectId, row.where);
  const { ChangeDetail } = adapter;
  if (row.detail && ChangeDetail) {
    return (
      <tr className={cn('align-top', written === false && 'text-muted-foreground')}>
        <td colSpan={2}>
          <ChangeDetail detail={row.detail} projectId={projectId} applied={applied} />
        </td>
      </tr>
    );
  }
  return (
    <tr
      className={cn('align-top', written === false && 'text-muted-foreground')}
      data-written={written === undefined ? undefined : String(written)}
    >
      <td className={cn('w-px whitespace-nowrap py-0.5 pr-4', indent && 'pl-3')}>
        <span className="inline-block max-w-[min(18rem,40cqi)] truncate align-bottom">
          {documentName && place && (
            <bdi className="mr-1.5 text-muted-foreground">{documentName}</bdi>
          )}
          {place && (
            <>
              {place.href ? (
                <a
                  href={place.href}
                  title={place.title}
                  className="font-medium text-foreground hover:underline"
                >
                  {place.name}
                </a>
              ) : (
                <span className="font-medium">{place.name}</span>
              )}
              {place.detail && <span className="ml-1.5 text-muted-foreground">{place.detail}</span>}
            </>
          )}
        </span>
      </td>
      <td className="py-0.5">
        {written && (
          <Check
            className="mr-1 inline h-3 w-3 align-[-2px] text-success"
            aria-label={t('Written')}
          />
        )}
        {row.writesText > 0 && (
          <Badge
            variant="outline"
            className="mr-1.5 border-warning/40 px-1 py-0 align-[1px] text-[10px] font-medium text-warning-foreground"
          >
            {t('Rewrite')}
          </Badge>
        )}
        {row.replacesWork > 0 && (
          <Badge
            variant="outline"
            className="mr-1.5 border-warning/40 px-1 py-0 align-[1px] text-[10px] font-medium text-warning-foreground"
          >
            {t('Accepted')}
          </Badge>
        )}
        {/* An adapter that draws no place may say the row its own way. */}
        {adapter.rowText ? adapter.rowText(row) : (row.change ?? row.label)}
        {nothingWritten && <span className="ml-1.5">{t('(nothing written)')}</span>}
      </td>
    </tr>
  );
};
