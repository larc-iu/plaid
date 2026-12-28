import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Input } from '../ui/input.jsx';
import { isEnter } from '../../lib/chords.js';
import { t } from '../../lib/i18n.js';

// What the server refuses in a name, as `plaid.sql.file` has it.
const refusalOf = (name) => {
  if (!name) return t('A file needs a name.');
  if (/[/\\\p{Cc}]/u.test(name)) return t('A name cannot contain a slash, a backslash or a tab.');
  return null;
};

/**
 * A file's name being changed, in place of it. Enter, or going elsewhere on the
 * page, keeps what was typed, and Escape puts the old name back. A name the
 * server would refuse stays in the box, with the reason under it. `onDone(name,
 * { byKey })` is given null where nothing changed.
 */
export const RenameBox = ({ name, onDone }) => {
  const [value, setValue] = useState(name);
  const [refusal, setRefusal] = useState(null);
  const input = useRef(null);
  const noteId = useId();

  // In the same press that opens it, so that no key typed next is lost. The
  // ending is left out of the selection.
  useLayoutEffect(() => {
    const el = input.current;
    const dot = el.value.lastIndexOf('.');
    el.focus();
    el.setSelectionRange(0, dot > 0 ? dot : el.value.length);
  }, []);

  const keep = (byKey) => {
    const next = value.normalize('NFC').trim();
    if (next === name) {
      onDone(null, { byKey });
      return;
    }
    const why = refusalOf(next);
    setRefusal(why);
    if (!why) onDone(next, { byKey });
  };

  return (
    <div className="min-w-48">
      <Input
        ref={input}
        className="h-8"
        aria-label={t('File name')}
        aria-invalid={!!refusal}
        aria-describedby={refusal ? noteId : undefined}
        spellCheck={false}
        maxLength={255}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setRefusal(null);
        }}
        onKeyDown={(e) => {
          if (isEnter(e)) {
            e.preventDefault();
            keep(true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onDone(null, { byKey: true });
          }
        }}
        onBlur={() => keep(false)}
      />
      {refusal && (
        <p id={noteId} role="alert" className="mt-1 text-xs text-destructive">
          {refusal}
        </p>
      )}
    </div>
  );
};
