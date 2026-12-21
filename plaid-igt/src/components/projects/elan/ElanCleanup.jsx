// What the import's assistant noticed in the files, on the finished import:
// each thing with one example, and a link to the project's Assistant tab with
// a first message written from them, for the person to send there. The
// import's assistant never edits data: a cleanup goes through the project's
// assistant and its plans. With no assistant online for the project, the
// lines alone. The assistant's words in its turns are never read for this:
// the lines come from its structured list (tableTurn.js `noticed`).

import { Link } from 'react-router-dom';
import { Button } from '@ui/components/ui/button';
import { AssistantMark } from '@ui/components/assistant/PlaidMarks.jsx';
import { assistantOffered } from '@ui/components/assistant/assistantGate.js';
import { assistantDraftState } from '@ui/components/assistant/conversationParam.js';
import { useAssistantAvailable } from '@ui/components/assistant/useAssistantAvailable.js';
import { IGT_ASSISTANT, assistantTabPath } from '../assistant/adapter.js';
import { AdditionDone } from './ElanAdditionRun.jsx';
import { t } from '@ui/lib/i18n.js';
import { filesText } from './becomesLabels.js';

// The most document names the message gives, then how many more.
const NAMED = 5;

const line = (x) => t('{what}: “{example}”', { what: x.what, example: x.example });

// Each thing noticed once, with the files of every set it was noticed in
// (null where the import had one set): a line said the same way in several
// structures is one line, as the structures are gone from this page.
const byThing = (noticed) => {
  const out = new Map();
  for (const x of noticed) {
    for (const y of x.noticed) {
      const key = `${y.what}\u0000${y.example}`;
      const at = out.get(key) ?? { ...y, files: x.files ? [] : null };
      if (at.files && x.files) at.files.push(...x.files.filter((f) => !at.files.includes(f)));
      out.set(key, at);
    }
  }
  return [...out.values()];
};

// The first message, in the interface's language: the documents, then each
// thing noticed on a line of its own, under its files where there are sets.
function firstMessage(noticed, documents) {
  const quoted = documents.map((name) => t('“{name}”', { name }));
  const names =
    quoted.length > NAMED
      ? t('{files} and {n} more', {
          files: quoted.slice(0, NAMED).join(', '),
          n: quoted.length - NAMED,
        })
      : quoted.join(', ');
  const head = t(
    '{n, plural, one {Help me clean up {documents}, a document I just imported.} other {Help me clean up {documents}, documents I just imported.}}',
    { n: documents.length, documents: names },
  );
  const lines = noticed.flatMap((x) => [
    ...(x.files ? [filesText(x.files)] : []),
    ...x.noticed.map((y) => `- ${line(y)}`),
  ]);
  return [head, t('Possible problems:'), ...lines].join('\n');
}

/**
 * The finished ELAN import: AdditionDone, and under its result what
 * the assistant noticed, with Clean up as the page's first action when the
 * project's assistant is online. With nothing noticed, or no document made,
 * AdditionDone alone.
 *
 * @param noticed  what was noticed by set of files (tableTurn.js
 *   noticedNow), `[{files, noticed: [{what, example}]}]`, `files` the set's
 *   names where the import had more than one set, said after its lines
 * @param changes  the changes on import the screen said, and `said` the
 *   build's lines they came from (AdditionDone)
 */
export const ElanDone = ({
  run,
  projectHref,
  client,
  projectId,
  noticed,
  changes = null,
  said = [],
}) => {
  const available = useAssistantAvailable(client, projectId, IGT_ASSISTANT.app);
  if (!noticed.length || !run.results.documents?.length) {
    return <AdditionDone run={run} projectHref={projectHref} changes={changes} said={said} />;
  }
  const offered = assistantOffered(projectId, available);
  return (
    <AdditionDone run={run} projectHref={projectHref} quiet={offered} changes={changes} said={said}>
      <section className="flex flex-col gap-3 rounded-lg border bg-card p-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <AssistantMark className="h-4 w-4" />
          {t('To clean up')}
        </h2>
        <ul className="flex flex-col gap-1 text-sm">
          {byThing(noticed).map((y, j) => (
            <li key={j}>
              {line(y)}
              {y.files && (
                <span className="text-muted-foreground" title={y.files.join(', ')}>
                  {' · '}
                  {filesText(y.files)}
                </span>
              )}
            </li>
          ))}
        </ul>
        {offered && (
          <div>
            <Button asChild>
              <Link
                to={assistantTabPath(projectId)}
                state={assistantDraftState(firstMessage(noticed, run.results.documents ?? []))}
              >
                {t('Clean up')}
              </Link>
            </Button>
          </div>
        )}
      </section>
    </AdditionDone>
  );
};
