import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { compareNames } from '../../domain/collation.js';
import { flattenOptions, normalizeOptions } from '../shared/comboboxOptions.js';
import { activeMention, filterMentions, insertMention, withMentionIds } from './mentions.js';
import { isEnter } from '../../lib/chords.js';
import { t } from '../../lib/i18n.js';

// `@` in the composer: a typeahead over the reference spellings the model
// already reads, so a reader can name a sentence they are not looking at, or
// the entry that needs its homograph number. What it inserts is plain text: the
// message is the record (see mentions.js).
//
// Two halves feed the list. `offer` is the SCREEN's, which knows what it is
// showing; the project's documents are read here, because no screen has them
// all.
//
// `enabled` is whether a mention can be started at all, which is whether a
// message can be sent.
export const useMentions = ({ client, projectId, enabled, text, setText, inputRef, offer }) => {
  // Where the caret is, which is the other half of knowing whether an `@` is
  // being typed (see mentions.js).
  const [caret, setCaret] = useState(0);
  // The offset of an `@` the reader dismissed with Escape. It stays dismissed
  // until they start another one, or the list would come back on the next
  // keystroke.
  const [dismissed, setDismissed] = useState(-1);
  const [activeId, setActiveId] = useState(null); // the highlighted row
  const [documents, setDocuments] = useState(null); // the project's documents, as last read

  const mention = enabled ? activeMention(text, caret) : null;
  const open = !!mention && mention.from !== dismissed;
  // Once that `@` is gone (sent, deleted, left), a new one at the same place
  // opens the list again.
  useEffect(() => {
    if (!mention) setDismissed(-1);
  }, [mention]);

  // The project's documents, read each time the list opens (the last read
  // showing meanwhile) and filtered here. There is no name
  // query on the endpoint, so this takes one page of the server's largest: a
  // project past that lists its first thousand, and the reader names the rest
  // the way they always have, by typing.
  useEffect(() => {
    setDocuments(null);
  }, [projectId]);
  useEffect(() => {
    if (!open || !client || !projectId) return undefined;
    let alive = true;
    client.projects
      .listDocumentsPage(projectId, { limit: 1000 })
      // By name in number order: core lists them in plain string order, which
      // files "(10)" before "(2)".
      .then(
        (page) =>
          alive &&
          setDocuments([...(page?.entries || [])].sort((a, b) => compareNames(a.name, b.name))),
      )
      // Without them the list still offers what the screen knows, which is
      // the half a reader is most likely to want.
      .catch(() => alive && setDocuments((was) => was ?? []));
    return () => {
      alive = false;
    };
  }, [open, client, projectId]);

  // What the screen offers first, then the project's documents: a reference to
  // what is in front of you is the common case.
  const groups = useMemo(() => {
    if (!open) return [];
    const own = offer?.(mention.query) || [];
    const docs = (documents || []).map((d) => ({ value: d.name, label: d.name }));
    const all = [...own, ...(docs.length ? [{ group: t('Documents'), items: docs }] : [])];
    // Ids before filtering: a value is not unique (two documents may share a
    // name), and the row the arrows are on has to be one row.
    return filterMentions(withMentionIds(normalizeOptions(all)), mention.query);
  }, [open, mention, offer, documents]);
  const items = useMemo(() => flattenOptions(groups), [groups]);

  // The highlight follows the list: the row it was on may not have survived
  // the last keystroke.
  useEffect(() => {
    if (!items.length) return;
    if (!items.some((m) => m.id === activeId)) setActiveId(items[0].id);
  }, [items, activeId]);

  // Where a pick left the caret, after the space it puts after the mention:
  // a space typed there next is that space again, and is not doubled.
  const pickedAt = useRef(null);
  const pick = (item) => {
    const next = insertMention(text, caret, item.value);
    pickedAt.current = next.text[next.caret - 1] === ' ' ? next.caret : null;
    // Drawn first, or the caret is set against the old value and the browser
    // puts it back at the end. And not left to the next frame: letters typed
    // right after the pick on a busy page went in at the end of the message.
    flushSync(() => {
      setText(next.text);
      setDismissed(-1);
      setCaret(next.caret);
    });
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(next.caret, next.caret);
  };

  // The list takes the keys it needs BEFORE the composer sees them, which is
  // the contract the shared Combobox documents at its head and the reason this
  // is arbitrated rather than left to bubble: Enter sends a message. True means
  // the list took the key.
  const handleKeyDown = (e) => {
    const after = pickedAt.current;
    pickedAt.current = null;
    if (e.key === ' ' && after != null && e.target?.selectionStart === after) {
      e.preventDefault();
      return true;
    }
    if (!open || !items.length) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const i = items.findIndex((m) => m.id === activeId);
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const at = (i + step + items.length) % items.length;
      setActiveId(items[at].id);
      return true;
    }
    if (isEnter(e) || e.key === 'Tab') {
      const picked = items.find((m) => m.id === activeId) || items[0];
      e.preventDefault();
      pick(picked);
      return true;
    }
    if (e.key === 'Escape') {
      // The typed text is left exactly as it is. Escape closes the list, it
      // does not undo what the reader wrote.
      e.preventDefault();
      setDismissed(mention.from);
      return true;
    }
    return false;
  };

  return {
    open,
    groups,
    items,
    activeId,
    setActiveId,
    loading: documents === null,
    pick,
    handleKeyDown,
    // The caret moves without the text changing (a click, an arrow key), and
    // the list has to follow.
    noteCaret: (pos) => setCaret(pos ?? 0),
    trackCaret: (e) => setCaret(e.target.selectionStart ?? 0),
  };
};
