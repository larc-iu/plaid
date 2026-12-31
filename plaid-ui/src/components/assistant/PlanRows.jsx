import { useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { Badge } from '../ui/badge.jsx';
import { cn } from '../../lib/utils.js';
import {
  RULE_DOCUMENTS_SHOWN,
  ruleCountLine,
  ruleDocuments,
  ruleMoreLine,
  ruleTransitions,
} from './planChanges.js';
import { t } from '../../lib/i18n.js';
import { formatNumber } from '../../lib/formatNumber.js';
import { useHrefFrom } from './useHrefFrom.js';

// The rows of a plan's card (PlanCard.jsx): a rule, and a single change.

// The marks before what a row changes: a check if it was written in full, that
// it rewrites the text, and that it replaces accepted work.
const ChangeMarks = ({ written, row }) => (
  <>
    {written && (
      <Check className="mr-1 inline h-3 w-3 align-[-2px] text-success" aria-label={t('Written')} />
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
  </>
);

// One rule: a stored change standing for many (core/rules.py in plaid-agent).
// The rule in its own words, its count and how it matches, every distinct
// change it makes (the surprising ones first), then, unfolded, each document
// it reaches with its count, as a link into the editor, and a sample of its
// changes as ordinary rows. The web page export shows it unfolded.
export const RuleRow = ({ row, projectId, adapter, open: openFirst = false, written }) => {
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
          <ChangeMarks written={written} row={row} />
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
export const ChangeRow = ({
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
  const hrefFrom = useHrefFrom(adapter);
  const { ChangeDetail } = adapter;
  if (row.detail && ChangeDetail) {
    return (
      <tr className={cn('align-top', written === false && 'text-muted-foreground')}>
        <td colSpan={2}>
          <ChangeDetail detail={row.detail} op={row.op} projectId={projectId} applied={applied} />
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
                  href={hrefFrom(place.href)}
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
        <ChangeMarks written={written} row={row} />
        {/* An adapter that draws no place may say the row its own way. */}
        {adapter.rowText ? adapter.rowText(row) : (row.change ?? row.label)}
        {nothingWritten && <span className="ml-1.5">{t('(nothing written)')}</span>}
      </td>
    </tr>
  );
};
