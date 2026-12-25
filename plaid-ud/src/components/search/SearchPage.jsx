import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useParams } from 'react-router-dom';
import { useAddressParams } from '@ui/hooks/useAddressParams.js';
import { APP_ROUTES } from '../../appRoutes.js';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { SectionHeader } from '@ui/components/shared/SectionHeader.jsx';
import { NotSetUpNotice } from '@ui/components/shared/NotSetUpNotice.jsx';
import { setupHref } from '../projects/setup.jsx';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { getUdLayerInfo } from '../../utils/udLayerUtils.js';
import { canManageProject } from '@ui/domain/permissions.js';
import { isQueryTimeout } from '@ui/lib/errors.js';
import { notifySuccess, notifyError, humanizeError } from '../../utils/feedback.jsx';
import { ProjectTabs } from '../projects/ProjectTabs.jsx';
import {
  parseAndCompile,
  readCounts,
  parseGrs,
  looksLikeGrs,
  GrewError,
} from '../../grew/index.js';
import { planRewrite, applyRewrite, applySummary } from '../../grew/rewrite/runner.js';
import { groupResults } from './grewToHighlight.js';
import { GrewQueryInput } from './GrewQueryInput.jsx';
import { GrewHelp } from './GrewHelp.jsx';
import { SearchResults } from './SearchResults.jsx';
import { QuickSearch } from './QuickSearch.jsx';
import { CountBy } from './CountBy.jsx';
import { refinePattern } from './refine.js';
import { RewritePreview } from './RewritePreview.jsx';
import { useDocumentTitle } from '@ui/hooks/useDocumentTitle.js';
import { useProject } from '@ui/hooks/useProject.js';
import { authService } from '@ui/services/auth.js';
import { t, tc } from '@ui/lib/i18n.js';
import { readUnticked, untickedOf, writeUnticked } from './unticked.js';

// Ask for everything the query API will return. The server hard-caps an
// entities query at 100k rows and has no offset/cursor, so this is effectively
// "all matches"; the results are paged client-side in SearchResults.
const RESULT_LIMIT = 100000;

// One box, two jobs: a request searches, a request with `commands` (or `rule`
// blocks) previews a rewrite of every sentence it changes, to apply from the
// preview. The box decides which by its text (looksLikeGrs).
//
// Another project is another page: nothing found in one stays under the other's
// name.
export const SearchPage = () => <ProjectSearch key={useParams().projectId} />;

const ProjectSearch = () => {
  const { getClient, user } = useAuth();
  // A listing that fails leaves the search with document ids for names.
  const {
    projectId,
    project,
    documents,
    loading,
    error: readError,
  } = useProject({ withDocuments: 'optional' });
  const loadError = readError ? humanizeError(readError, t('Failed to load the project.')) : '';
  useDocumentTitle(tc('noun', 'Search'), project?.name);

  // The request last run lives in the URL (`?q=`, written with replace), so a
  // reload, a bookmark or a shared link runs it again. A rewrite is the same
  // box's text, so it travels the same way and opens on its preview.
  const [searchParams, setSearchParams] = useAddressParams();
  const linked = searchParams.get('q') || '';
  const [queryText, setQueryText] = useState(linked);
  // The address's request as last looked at, and the request last run.
  const seenLink = useRef('');
  const lastRun = useRef('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState(null);
  const [searched, setSearched] = useState(false);
  const [groups, setGroups] = useState([]);
  const [count, setCount] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [warnings, setWarnings] = useState([]);

  // Rewrite mode: the plan under preview and the rows picked to apply.
  const [plan, setPlan] = useState(null);
  const [selected, setSelected] = useState(() => new Set());
  const [progress, setProgress] = useState('');
  const [applying, setApplying] = useState(false);

  // Count-by: what the last search's pattern named and its text, and the
  // counts if asked for. Counting and narrowing read that text, not the box,
  // which may hold a pattern not yet run.
  const [patternParts, setPatternParts] = useState(null);
  const [counts, setCounts] = useState(null);
  const [counting, setCounting] = useState(false);
  // How many times the page has run. A count belongs to the search on screen
  // when it was asked for, and is dropped once another has run.
  const runs = useRef(0);
  // Set by the quick box: run as soon as the pattern it wrote is in state.
  // Running from inside its handler would use the previous text. 'link' when
  // the address asked.
  const [pendingRun, setPendingRun] = useState(null);

  const layerInfo = useMemo(() => getUdLayerInfo(project), [project]);
  const docName = useCallback((id) => documents.find((d) => d.id === id)?.name || id, [documents]);
  const isRewrite = useMemo(() => looksLikeGrs(queryText), [queryText]);
  // Applying a rewrite and making a layer are both a maintainer's, so this is
  // read twice: for the Apply button and for the way out of an unconfigured
  // project below.
  const canManage = canManageProject(project, user);

  const reportError = useCallback((err, text) => {
    if (err instanceof GrewError) {
      setError(err);
    } else if (isQueryTimeout(err)) {
      setError({
        name: 'ServerError',
        // Projectivity compares every pair of arcs of each sentence, however
        // few of its words the rest of the pattern leaves.
        message: /\bis_(not_)?projective\b/.test(text)
          ? t(
              'The query timed out. {is} and {isNot} are slow on a large project, and more constraints do not help.',
              { is: 'is_projective', isNot: 'is_not_projective' },
            )
          : t('The query was too broad and timed out. Add more constraints.'),
      });
    } else {
      setError({ name: 'ServerError', message: humanizeError(err, t('Failed to search.')) });
    }
  }, []);

  const runSearch = useCallback(async () => {
    const {
      query,
      warnings: warns,
      impossible,
      nodes,
      edges,
    } = parseAndCompile(queryText, layerInfo, {
      projectId,
      limit: RESULT_LIMIT,
      limits: await getClient().server.limits(),
    });
    setWarnings(warns || []);
    setPatternParts({ nodes, edges, text: queryText });
    setCounts(null);
    if (impossible) {
      setGroups([]);
      setCount(0);
      setTruncated(false);
      setSearched(true);
      return;
    }
    const res = await getClient().query(query);
    setGroups(
      groupResults(res.results, layerInfo.sentenceTokenLayer.id, layerInfo.morphemeTokenLayer.id),
    );
    setCount(res.count ?? 0);
    setTruncated(!!res.truncated);
    setSearched(true);
  }, [queryText, layerInfo, projectId, getClient]);

  // Re-run the SAME pattern as a grouped aggregate. The hits are never
  // fetched: the server counts them by one field and returns [value, count].
  const runCount = useCallback(
    async (spec) => {
      const asked = runs.current;
      const stale = () => runs.current !== asked;
      setCounting(true);
      setError(null);
      // The rows there are another field's.
      setCounts(null);
      try {
        const { query, impossible } = parseAndCompile(patternParts.text, layerInfo, {
          projectId,
          countBy: spec,
          limits: await getClient().server.limits(),
        });
        if (impossible) {
          if (!stale()) setCounts([]);
          return;
        }
        const res = await getClient().query(query);
        if (!stale()) setCounts(readCounts(res?.results, layerInfo));
      } catch (err) {
        if (!stale()) reportError(err, patternParts.text);
      } finally {
        if (!stale()) setCounting(false);
      }
    },
    [patternParts, layerInfo, projectId, getClient, reportError],
  );

  // A preview is of the rules it was made from (`text`), and is shown only
  // while the box still holds them. Rows in `unticked` stay unticked.
  const runPreview = useCallback(
    async (grs, text, unticked = new Set()) => {
      const result = await planRewrite(getClient(), { project, user, layerInfo, grs }, setProgress);
      const rows = result.rows.map((r) => ({ ...r, key: `${r.docId}:${r.id}` }));
      setPlan({ ...result, rows, grs, text });
      setSelected(new Set(rows.filter((r) => !r.error && !unticked.has(r.key)).map((r) => r.key)));
    },
    [project, user, layerInfo, getClient],
  );

  // Nothing runs while a rewrite is applied: its preview comes back at the end
  // and would take the place of what was found meanwhile.
  const busy = running || applying;
  const run = useCallback(
    async ({ fromLink = false } = {}) => {
      if (!queryText.trim() || busy) return;
      lastRun.current = queryText;
      if (searchParams.get('q') !== queryText) {
        setSearchParams(
          (params) => {
            const next = new URLSearchParams(params);
            next.set('q', queryText);
            // Another request's results open on their first page.
            next.delete('page');
            return next;
          },
          { replace: true },
        );
      }
      runs.current += 1;
      setRunning(true);
      setError(null);
      setPlan(null);
      setSearched(false);
      setCounts(null);
      setCounting(false);
      try {
        // Back from a sentence of the preview, or a reload, keeps the sentences
        // left out. Pressing Preview changes is a new preview, all ticked.
        const unticked = fromLink ? readUnticked(projectId, queryText) : new Set();
        if (isRewrite) await runPreview(parseGrs(queryText), queryText, unticked);
        else await runSearch();
      } catch (err) {
        // The last search's results and notes are not this one's. They stay on
        // screen while it runs and go with its failure.
        setGroups([]);
        setCount(0);
        setTruncated(false);
        setWarnings([]);
        setPatternParts(null);
        reportError(err, queryText);
      } finally {
        setProgress('');
        setRunning(false);
      }
    },
    [
      queryText,
      busy,
      projectId,
      isRewrite,
      runPreview,
      runSearch,
      reportError,
      searchParams,
      setSearchParams,
    ],
  );

  // Clicking a count row narrows the search to that value: the clause goes
  // into the pattern the user can see and edit, and the search re-runs the way
  // the quick box's does.
  const refine = useCallback(
    (node, field, value) => {
      const next = refinePattern(patternParts.text, node, field, value);
      if (!next) return;
      setQueryText(next);
      setPendingRun('box');
    },
    [patternParts],
  );

  // A run asked for while one is on its way waits for it, and runs what the
  // box holds by then. Dropped, it left the results of the request before
  // under the new pattern.
  useEffect(() => {
    if (!pendingRun || busy) return;
    setPendingRun(null);
    run({ fromLink: pendingRun === 'link' });
    // `run` is rebuilt whenever the text changes, which is exactly when this
    // should fire; depending on it would re-run on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingRun, busy]);

  // A linked request runs once the project it names is read, and so does one
  // that comes with a new address (a pasted link, Back). An address with none
  // leaves the page as it is.
  const configured = layerInfo.isConfigured;
  useEffect(() => {
    // The address this page wrote for its own run is not a new one, whatever
    // is run after it.
    if (linked === lastRun.current) seenLink.current = linked;
    if (loading || !configured || busy || seenLink.current === linked) return;
    seenLink.current = linked;
    if (!linked || linked === lastRun.current) return;
    setQueryText(linked);
    setPendingRun('link');
  }, [loading, configured, busy, linked]);

  // The sentences left out of the preview on screen, for a run from the link.
  useEffect(() => {
    if (plan) writeUnticked(projectId, plan.text, untickedOf(plan, selected));
  }, [projectId, plan, selected]);

  const apply = useCallback(async () => {
    if (!plan || applying) return;
    setApplying(true);
    let unticked;
    try {
      const rows = plan.rows.filter((r) => selected.has(r.key));
      unticked = untickedOf(plan, selected);
      // A rule written without a name is called `rule` (grew/parser.js), a
      // keyword no rule can be named: History says "Rewrite" for it. The
      // label is the audit operation stored on the server, so it stays English.
      const names = plan.grs.rules
        .map((r) => r.name)
        .filter((n) => n !== 'rule')
        .join(', ');
      const out = await applyRewrite(
        // A client apart, so an import or a new document saved meanwhile is no
        // part of this operation in History.
        authService.clientApart(getClient()),
        // i18n-ignore: the audit operation, stored on the server
        { rows, docs: plan.docs, label: names ? `Rewrite: ${names}` : 'Rewrite' },
        setProgress,
      );
      const summary = applySummary(out, (failed) => humanizeError(failed));
      if (out.failed) notifyError(summary, t('Failed to apply the changes'));
      else notifySuccess(summary);
    } catch (err) {
      notifyError(err, t('Failed to apply the changes'));
      setProgress('');
      setApplying(false);
      return;
    }
    // Show what the same rules would still change now that these are applied,
    // with the sentences left out still left out. The changes are saved
    // whether or not this can be read.
    try {
      await runPreview(plan.grs, plan.text, unticked);
    } catch (err) {
      setPlan(null);
      reportError(err, plan.text);
    } finally {
      setProgress('');
      setApplying(false);
    }
  }, [plan, applying, selected, getClient, runPreview, reportError]);

  const sentenceHref = useCallback(
    (docId, sentenceId) => APP_ROUTES.sentence(projectId, docId, sentenceId),
    [projectId],
  );

  if (loading) return <Loading />;
  if (loadError)
    return (
      <Notice tone="error" role="alert">
        {loadError}
      </Notice>
    );

  return (
    <>
      <ProjectTabs projectId={projectId} project={project} />

      <div className="flex flex-col gap-6">
        <SectionHeader title={tc('noun', 'Search')} />

        {!layerInfo.isConfigured ? (
          <NotSetUpNotice app="UD" canManage={canManage} setupHref={setupHref(projectId)} />
        ) : (
          <>
            {/* A plain lookup writes a pattern into the box below rather than
                searching on its own, so a quick search is the first draft of a
                real one and there is only ever one compiler. */}
            <QuickSearch
              disabled={applying}
              onSearch={(pattern) => {
                setQueryText(pattern);
                setPendingRun('box');
              }}
            />
            <GrewHelp onPick={(q) => setQueryText(q)} />
            <GrewQueryInput
              value={queryText}
              onChange={setQueryText}
              onRun={() => (running ? setPendingRun('box') : run())}
              disabled={applying}
              running={running}
              error={error}
              action={isRewrite ? t('Preview changes') : t('Search')}
            />
            {progress && <p className="text-sm text-muted-foreground">{progress}</p>}
            {plan ? (
              plan.text === queryText && (
                <RewritePreview
                  rows={plan.rows}
                  selected={selected}
                  onSelect={setSelected}
                  hrefFor={sentenceHref}
                  canApply={canManage}
                  busy={applying}
                  onApply={apply}
                />
              )
            ) : (
              <>
                {searched && patternParts && (
                  <CountBy
                    nodes={patternParts.nodes}
                    edges={patternParts.edges}
                    rows={counts}
                    // A capped search does not know how many matches there are.
                    total={truncated ? 0 : count}
                    busy={counting}
                    onCount={runCount}
                    onPick={refine}
                  />
                )}
                <SearchResults
                  groups={groups}
                  count={count}
                  truncated={truncated}
                  warnings={warnings}
                  searched={searched}
                  docName={docName}
                  hrefFor={sentenceHref}
                />
              </>
            )}
          </>
        )}
      </div>
    </>
  );
};
