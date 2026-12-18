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
    '{n, plural, one {Help me clean up {documents}, a document just imported from ELAN.} other {Help me clean up {documents}, documents just imported from ELAN.}}',
    { n: documents.length, documents: names },
  );
  const lines = noticed.flatMap((x) => [
    ...(x.files ? [filesText(x.files)] : []),
    ...x.noticed.map((y) => `- ${line(y)}`),
  ]);
  return [head, t('What looks odd:'), ...lines].join('\n');
}

/**
 * The finished ELAN import: AdditionDone, and under its result what
 * the assistant noticed, with Clean up as the page's first action when the
 * project's assistant is online. With nothing noticed, or no document made
 * (every file kept as an earlier import left it), AdditionDone alone.
 *
 * @param noticed  what was noticed by set of files (tableTurn.js
 *   noticedNow), `[{files, noticed: [{what, example}]}]`, `files` the set's
 *   names where the import had more than one set, said over its lines as
 *   its structure
 * @param structureOf  (files) => the number of the structure they are, or
 *   null
 * @param changes  the changes on import the screen said (AdditionDone)
 */
export const ElanDone = ({
  run,
  projectHref,
  client,
  projectId,
  noticed,
  structureOf,
  changes = null,
}) => {
  const available = useAssistantAvailable(client, projectId, IGT_ASSISTANT.app);
  if (!noticed.length || !run.results.documents?.length) {
    return <AdditionDone run={run} projectHref={projectHref} changes={changes} />;
  }
  const offered = assistantOffered(projectId, available);
  return (
    <AdditionDone run={run} projectHref={projectHref} quiet={offered} changes={changes}>
      <section className="flex flex-col gap-3 rounded-lg border bg-card p-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <AssistantMark className="h-4 w-4" />
          {t('To clean up')}
        </h2>
        {noticed.map((x, i) => (
          <div key={i} className="flex flex-col gap-1">
            {x.files && structureOf(x.files) != null && (
              <h3 className="text-xs font-medium text-muted-foreground" title={x.files.join(', ')}>
                {t('Structure {i}', { i: structureOf(x.files) })}
              </h3>
            )}
            <ul className="flex flex-col gap-1 text-sm">
              {x.noticed.map((y, j) => (
                <li key={j}>{line(y)}</li>
              ))}
            </ul>
          </div>
        ))}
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
