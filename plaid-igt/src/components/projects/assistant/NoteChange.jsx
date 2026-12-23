import { Search } from 'lucide-react';
import { cn } from '@ui/lib/utils';
import { t } from '@ui/lib/i18n.js';
import { APP_ROUTES } from '../../../appRoutes.js';
import { AppLink } from '../jobs/jobLines.jsx';
import { openingOf } from '../notes/linkPart.js';
import { handleParts } from '../notes/noteHandles.js';
import { WarningMark } from '../notes/WarningMark.jsx';
import { PatternEntries } from '../search/PatternEntries.jsx';
import { PatternText } from '../search/PatternText.jsx';
import { OPEN, hitsLine, searchPath } from '../search/searchTotals.js';
import { changedMiddle } from './changedMiddle.js';

const Part = ({ label, children, ...rest }) => (
  <div className="flex flex-col gap-0.5" {...rest}>
    {label && <span className="font-medium text-foreground">{label}</span>}
    {children}
  </div>
);

// The two sides of a change, each a line down its start with its name.
const SIDE = {
  before: { label: () => t('Before'), line: 'border-destructive/40' },
  after: { label: () => t('After'), line: 'border-success/60' },
};
const Side = ({ side, children }) => (
  <div
    className={cn('flex flex-col gap-0.5 border-s-2 ps-2', SIDE[side].line)}
    data-testid={`note-${side}`}
  >
    <span className="text-muted-foreground">{SIDE[side].label()}</span>
    {children}
  </div>
);

const GONE =
  'rounded-sm bg-destructive/10 text-destructive-strong line-through decoration-destructive/50';
const COME = 'rounded-sm bg-success/10 text-success-foreground no-underline';

/** A text before and after, the words that differ marked in both. */
const TextChange = ({ was, now }) => {
  const { start, end, before, after } = changedMiddle(was, now);
  const line = (Mark, className, middle) => (
    <p dir="auto" className="whitespace-pre-wrap">
      {start}
      {middle && <Mark className={className}>{middle}</Mark>}
      {end}
    </p>
  );
  return (
    <>
      <Side side="before">
        {was ? (
          line('del', GONE, before)
        ) : (
          <span className="text-muted-foreground">{t('Empty')}</span>
        )}
      </Side>
      <Side side="after">{line('ins', COME, after)}</Side>
    </>
  );
};

/** What a search that is expected to find nothing finds. */
const Expected = ({ found }) =>
  found?.hits ? (
    <WarningMark>{t('Expected none')}</WarningMark>
  ) : (
    <span className="text-muted-foreground">
      {found ? t('No hits, as expected') : t('Expect no hits')}
    </span>
  );

/** A pattern with what it finds. `found` is null for one that no longer reads,
 * and absent where a count says nothing (one that is to go). */
const Pattern = ({ pattern, expectNone, found, projectId, removed = false }) => (
  <>
    <div className={cn(removed && 'line-through decoration-destructive/50')}>
      <PatternText pattern={pattern} />
    </div>
    <PatternEntries pattern={pattern} projectId={projectId} />
    {expectNone && found === undefined && <Expected />}
    {found !== undefined && (
      <span className="flex flex-wrap items-center gap-x-3 text-muted-foreground">
        {!found && t('No count')}
        {found && !(expectNone && !found.hits) && hitsLine(found)}
        {expectNone && <Expected found={found} />}
        <AppLink
          to={searchPath(projectId, pattern)}
          state={OPEN}
          className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
        >
          <Search className="h-3 w-3" />
          {t('Open in Search')}
        </AppLink>
      </span>
    )}
  </>
);

/** A search under its handle, which an argument names it by, and its label. */
const SearchPart = ({ search, projectId, removed }) => {
  const { handle, label, pattern, expectNone, found } = search;
  const said = label && (removed ? <del dir="auto">{label}</del> : <bdi>{label}</bdi>);
  return (
    <Part
      label={
        <>
          {handle}
          {said && <> · {said}</>}
        </>
      }
    >
      <Pattern {...{ pattern, expectNone, found, projectId, removed }} />
    </Part>
  );
};

const SearchChange = ({ search, projectId }) => {
  const { handle, was, now } = search;
  if (was.pattern === now.pattern && was.expectNone === now.expectNone) {
    return (
      <Part label={handle}>
        <Pattern {...now} projectId={projectId} />
        <span className="font-medium text-foreground">{t('Label')}</span>
        <LabelChange was={was.label} now={now.label} />
      </Part>
    );
  }
  const side = ({ label, pattern, expectNone, found = null }) => (
    <>
      {label && <span dir="auto">{label}</span>}
      <Pattern {...{ pattern, expectNone, found, projectId }} />
    </>
  );
  return (
    <Part label={handle}>
      <Side side="before">{side(was)}</Side>
      <Side side="after">{side(now)}</Side>
    </Part>
  );
};
const LabelChange = ({ was, now }) =>
  now ? (
    <TextChange was={was} now={now} />
  ) : (
    <>
      <Side side="before">
        <del className={GONE}>{was}</del>
      </Side>
      <Side side="after">
        <span className="text-muted-foreground">{t('Empty')}</span>
      </Side>
    </>
  );

const SentenceText = ({ shown }) =>
  shown ? (
    <span>
      <bdi>{shown.document}</bdi> {shown.ref} <bdi>{shown.text}</bdi>
    </span>
  ) : (
    <span className="text-muted-foreground">{t('This sentence no longer exists.')}</span>
  );
const SentenceLink = ({ example, projectId }) => (
  <AppLink
    to={APP_ROUTES.sentence(projectId, example.doc, example.sentence)}
    className="hover:underline"
  >
    <SentenceText shown={example} />
  </AppLink>
);

const REMOVED = {
  claim: () => t('Delete claim'),
  search: ({ searches }) => t('Delete search {handle}', { handle: searches[0].handle }),
  example: () => t('Remove example'),
  argument: () => t('Delete argument'),
  text: () => t('Delete text'),
};

/** All the text that goes with a part of a note, struck through. */
const Removed = ({ removed, claim, projectId }) => {
  const { part, searches = [], examples = [], argument, text } = removed;
  return (
    <div
      className="flex flex-col gap-1.5 border-s-2 border-destructive/40 ps-2"
      data-testid="note-removed"
    >
      <span className="font-medium text-destructive-strong">{REMOVED[part](removed)}</span>
      {part === 'claim' && (
        <p dir="auto">
          <del className={GONE}>{claim}</del>
        </p>
      )}
      {searches.map((s) => (
        <SearchPart key={s.handle} search={s} projectId={projectId} removed />
      ))}
      {examples.map((shown, i) => (
        <Part key={i} label={t('Example')}>
          <del className="decoration-destructive/50">
            <SentenceText shown={shown} />
          </del>
        </Part>
      ))}
      {text && (
        <del className="whitespace-pre-wrap decoration-destructive/50" dir="auto">
          {text}
        </del>
      )}
      {argument && (
        <Part label={part === 'claim' && t('Argument')}>
          <del className="whitespace-pre-wrap decoration-destructive/50" dir="auto">
            {argument}
          </del>
        </Part>
      )}
    </div>
  );
};

/** What a plan does to the title of a note, or to a new one. */
const TitleChange = ({ detail, projectId, applied }) => (
  <div className="flex flex-col gap-1 py-1" data-testid="note-change">
    {detail.new ? (
      <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <span className="text-xs text-muted-foreground">{t('New note')}</span>
        <span dir="auto" className="font-medium">
          {detail.title}
        </span>
        {applied && (
          <AppLink
            to={`/projects/${projectId}?tab=notes&note=${detail.note}`}
            className="text-xs text-primary hover:underline"
          >
            {t('Open')}
          </AppLink>
        )}
      </p>
    ) : (
      <Part label={t('Title')}>
        <TextChange was={detail.was} now={detail.title} />
      </Part>
    )}
  </div>
);

/** Text as written, each link in it as its chip. `links` are the plan's. */
const Prose = ({ children, links = [], projectId }) => {
  const parts = handleParts(children) ?? [{ text: children }];
  return (
    <p dir="auto" className="whitespace-pre-wrap leading-relaxed">
      {parts.map(({ text, handle }, i) => {
        const link = links.find((l) => l.handle === handle);
        return link ? <PlannedLink key={i} link={link} projectId={projectId} /> : text;
      })}
    </p>
  );
};
const PlannedLink = ({ link, projectId }) => {
  const { text, gloss, document, number } = link.was;
  return (
    <AppLink
      to={APP_ROUTES.sentence(projectId, link.doc, link.sentence)}
      title={`${document} #${number}`}
      className="rounded border bg-muted/60 px-1 py-px text-foreground [box-decoration-break:clone] hover:bg-accent"
    >
      {!link.token && <span className="text-muted-foreground">#{number} </span>}
      <bdi className="font-text">{link.token ? text : openingOf(text)}</bdi>
      {gloss && <bdi className="text-muted-foreground"> ‘{gloss}’</bdi>}
    </AppLink>
  );
};
/** The links a changed text gains, under it. */
const PlannedLinks = ({ links = [], projectId }) =>
  links.length > 0 && (
    <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      {links.map((link) => (
        <span key={link.handle}>
          <code className="text-muted-foreground">{`{${link.handle}}`}</code>{' '}
          <PlannedLink link={link} projectId={projectId} />
        </span>
      ))}
    </span>
  );

/** A new, changed or removed text block. `after` is the number of the claim a new
 * one goes after, 0 before the first, and absent in a note planned whole. */
const TextBlockChange = ({ detail: { text, was, after, removed, links }, projectId }) => (
  <div className="flex flex-col gap-1 py-1" data-testid="note-change">
    {removed ? (
      <Removed removed={removed} />
    ) : (
      <Part
        label={
          <>
            {was === undefined ? t('New text') : t('Text')}
            {after !== undefined && (
              <span className="ms-2 font-normal text-muted-foreground">
                {after ? t('After claim {number}', { number: after }) : t('Before first claim')}
              </span>
            )}
          </>
        }
      >
        {was === undefined ? (
          <Prose links={links} projectId={projectId}>
            {text}
          </Prose>
        ) : (
          <>
            <TextChange was={was} now={text} />
            <PlannedLinks links={links} projectId={projectId} />
          </>
        )}
      </Part>
    )}
  </div>
);

/** A change to a grammar note on a plan card (`detail`, the service's): the
 * claim it is of, and each search with its label, pattern and count, the example
 * or the argument, before and after where it takes the place of what is there.
 * An argument planned with its claim (`withClaim`) stands right under it. */
export const NoteChange = ({ detail, projectId, applied = false }) => {
  const { number, claim, was, searches = [], search, example, argument, removed } = detail;
  if (detail.block) return <TextBlockChange detail={detail} projectId={projectId} />;
  if (number == null) {
    return <TitleChange detail={detail} projectId={projectId} applied={applied} />;
  }
  const named = detail.new ? t('New claim') : t('Claim {number}', { number });
  const ofClaim = was !== undefined && !example && argument === undefined;
  return (
    <div className="flex flex-col gap-2 py-1" data-testid="note-change">
      {ofClaim ? (
        <Part label={named}>
          <TextChange was={was} now={claim} />
        </Part>
      ) : (
        !detail.withClaim && (
          <p className="text-sm">
            <span className="me-2 text-xs text-muted-foreground">{named}</span>
            {removed?.part !== 'claim' && (
              <span dir="auto" className="font-medium">
                {claim}
              </span>
            )}
          </p>
        )
      )}
      {searches.map((s) => (
        <SearchPart key={s.handle} search={s} projectId={projectId} />
      ))}
      {search && <SearchChange search={search} projectId={projectId} />}
      {example && (
        <Part label={t('Example')}>
          {was === undefined ? (
            <SentenceLink example={example} projectId={projectId} />
          ) : (
            <>
              <Side side="before">
                <SentenceText shown={was} />
              </Side>
              <Side side="after">
                <SentenceLink example={example} projectId={projectId} />
              </Side>
            </>
          )}
        </Part>
      )}
      {argument && (
        <Part label={t('Argument')}>
          {was ? (
            <>
              <TextChange was={was} now={argument} />
              <PlannedLinks links={detail.links} projectId={projectId} />
            </>
          ) : (
            <Prose links={detail.links} projectId={projectId}>
              {argument}
            </Prose>
          )}
        </Part>
      )}
      {removed && <Removed removed={removed} claim={claim} projectId={projectId} />}
    </div>
  );
};
