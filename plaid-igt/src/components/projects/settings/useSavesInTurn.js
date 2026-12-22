import { useRef, useState } from 'react';

// What a save waiting behind a refused one is rejected with.
export const NOT_SENT = new Error('Not sent: the save before it was refused'); // i18n-ignore: never shown

/**
 * The saves of one settings list whose every change is saved whole and shown
 * at once. Each goes out when the one before it has come back, its reload of
 * the project included, so none is checked against a list the page has already
 * replaced. When one is refused, those waiting behind it are not sent
 * (`NOT_SENT`): each holds the refused change, and by then the page may have
 * read someone else's list, which it would write over. Returns:
 *
 * - `send(...args)`: `onSave` with these arguments, in turn, as the page holds
 *   it by then. Settles as that save does.
 * - `saving`: whether any is out or waiting. What the project says meanwhile
 *   is older than what is shown.
 * - `idle()`: the same, read at once: whether the save that just settled was
 *   the last.
 */
export function useSavesInTurn(onSave) {
  const latest = useRef(onSave);
  latest.current = onSave;
  const turn = useRef(Promise.resolve());
  const waiting = useRef(0);
  const refusals = useRef(0);
  const [saving, setSaving] = useState(false);

  const send = async (...args) => {
    waiting.current += 1;
    setSaving(true);
    const before = refusals.current;
    const run = turn.current.then(async () => {
      if (refusals.current !== before) throw NOT_SENT;
      try {
        return await latest.current?.(...args);
      } catch (error) {
        refusals.current += 1;
        throw error;
      }
    });
    turn.current = run.catch(() => {});
    try {
      return await run;
    } finally {
      waiting.current -= 1;
      if (!waiting.current) setSaving(false);
    }
  };
  return { send, saving, idle: () => waiting.current === 0 };
}
