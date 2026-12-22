import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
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
import { t, tc } from '@ui/lib/i18n.js';

// Ask for everything the query API will return. The server hard-caps an
// entities query at 100k rows and has no offset/cursor, so this is effectively
// "all matches"; the results are paged client-side in SearchResults.
const RESULT_LIMIT = 100000;

// One box, two jobs: a request searches, a request with `commands` (or `rule`
// blocks) previews a rewrite of every sentence it changes, to apply from the
// preview. The box decides which by its text (looksLikeGrs).
export const SearchPage = () => {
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
  const [searchParams, setSearchParams] = useSearchParams();
  const linked = useRef(searchParams.get('q') || '');
  const [queryText, setQueryText] = useState(linked.current);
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
  // Running from inside its handler would use the previous text.
  const [pendingRun, setPendingRun] = useState(false);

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

  const run = useCallback(async () => {
    if (!queryText.trim() || running) return;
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
      if (isRewrite) await runPreview(parseGrs(queryText), queryText);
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
  }, [
    queryText,
    running,
    isRewrite,
    runPreview,
    runSearch,
    reportError,
    searchParams,
    setSearchParams,
  ]);

  // Clicking a count row narrows the search to that value: the clause goes
  // into the pattern the user can see and edit, and the search re-runs the way
  // the quick box's does.
  const refine = useCallback(
    (node, field, value) => {
      const next = refinePattern(patternParts.text, node, field, value);
      if (!next) return;
      setQueryText(next);
      setPendingRun(true);
    },
    [patternParts],
  );

  useEffect(() => {
    if (!pendingRun) return;
    setPendingRun(false);
    run();
    // `run` is rebuilt whenever the text changes, which is exactly when this
    // should fire; depending on it would re-run on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingRun]);

  // A linked request runs once the project it names is read.
  const configured = layerInfo.isConfigured;
  useEffect(() => {
    if (loading || !configured || !linked.current) return;
    linked.current = '';
    setPendingRun(true);
  }, [loading, configured]);

  const apply = useCallback(async () => {
    if (!plan || applying) return;
    setApplying(true);
    try {
      const rows = plan.rows.filter((r) => selected.has(r.key));
      const unticked = new Set(
        plan.rows.filter((r) => !r.error && !selected.has(r.key)).map((r) => r.key),
      );
      // A rule written without a name is called `rule` (grew/parser.js), a
      // keyword no rule can be named: History says "Rewrite" for it. The
      // label is the audit operation stored on the server, so it stays English.
      const names = plan.grs.rules
        .map((r) => r.name)
        .filter((n) => n !== 'rule')
        .join(', ');
      const out = await applyRewrite(
        getClient(),
        // i18n-ignore: the audit operation, stored on the server
        { rows, docs: plan.docs, label: names ? `Rewrite: ${names}` : 'Rewrite' },
        setProgress,
      );
      const summary = applySummary(out, (failed) => humanizeError(failed));
      if (out.failed) notifyError(summary, t('Failed to apply the changes'));
      else notifySuccess(summary);
      // Show what the same rules would still change now that these are
      // applied, with the sentences left out still left out.
      await runPreview(plan.grs, plan.text, unticked);
    } catch (err) {
      notifyError(err, t('Failed to apply the changes'));
    } finally {
      setProgress('');
      setApplying(false);
    }
  }, [plan, applying, selected, getClient, runPreview]);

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
              disabled={running}
              onSearch={(pattern) => {
                setQueryText(pattern);
                setPendingRun(true);
              }}
            />
            <GrewHelp onPick={(q) => setQueryText(q)} />
            <GrewQueryInput
              value={queryText}
              onChange={setQueryText}
              onRun={run}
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
                    total={count}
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
