import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { t } from '@ui/lib/i18n.js';
import { humanizeCode, recipeGroups } from '@/domain/trainedModels';
import { notRunningLine } from './labels.js';

// A recipe value as it stands. Not known reads as such, and a yes-or-no as a
// word.
const Value = ({ v }) =>
  v === null ? (
    <span className="italic text-muted-foreground">{t('Not known')}</span>
  ) : typeof v === 'boolean' ? (
    v ? (
      t('Yes')
    ) : (
      t('No')
    )
  ) : (
    <span dir="auto">{String(v)}</span>
  );

/**
 * A training's recipe, behind a disclosure since it is long: the rows the
 * control service gives, grouped as given, codes made readable by one
 * generic rule (`humanizeCode`), and a key that is one of the project's
 * document ids shown as the document's name. Read when first opened. `recorded` is the
 * history entry's `recipe`: false says so without asking, null (no entry)
 * asks and shows the service's answer.
 */
export const RecipeSection = ({ runId, recorded, server, names }) => {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState(null);

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (!next || state?.groups || recorded === false || server.live !== true) return;
    setState({ loading: true });
    try {
      setState({ groups: recipeGroups(await server.request({ action: 'recipe', runId })) });
    } catch (err) {
      setState({
        failed: err?.notLive ? notRunningLine() : err?.message || t('Failed to read the recipe.'),
      });
    }
  };

  let body = null;
  if (recorded === false) {
    body = (
      <p className="text-sm text-muted-foreground">
        {t('No recipe was recorded for this training.')}
      </p>
    );
  } else if (server.live === false) {
    body = <p className="text-sm text-muted-foreground">{notRunningLine()}</p>;
  } else if (state?.failed) {
    body = (
      <p className="text-sm text-muted-foreground" data-testid="recipe-refused">
        {state.failed}
      </p>
    );
  } else if (state?.groups) {
    body = (
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm" data-testid="recipe">
          {state.groups.map((g) => (
            <tbody key={g.group}>
              <tr className="border-b bg-muted/40">
                <th colSpan={2} className="px-3 py-1.5 text-left text-xs font-semibold">
                  {humanizeCode(g.group)}
                </th>
              </tr>
              {g.rows.map((r, i) => (
                <tr key={`${r.key}:${i}`} className="border-b last:border-b-0">
                  <td className="w-1/3 px-3 py-1 text-muted-foreground">
                    {names?.get(r.key) ?? humanizeCode(r.key)}
                  </td>
                  <td className="break-all px-3 py-1 font-mono text-xs">
                    <Value v={r.value} />
                  </td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    );
  }

  return (
    <section className="mt-6">
      <button
        type="button"
        className="inline-flex items-center gap-1 text-sm font-semibold"
        aria-expanded={open}
        onClick={toggle}
      >
        {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        {t('Recipe')}
      </button>
      {open && <div className="mt-2">{body}</div>}
    </section>
  );
};
