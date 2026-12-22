import { useState, useEffect, useRef } from 'react';
import { notifyError } from '@/utils/feedback';
import { NOT_SENT, useSavesInTurn } from './useSavesInTurn.js';

/** `list` with the item at `from` moved to `to`. */
export const moveItem = (list, from, to) => {
  const next = [...list];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
};

// No data handed down yet, which is not the same as none.
const NOTHING = {};

// The list a settings or setup manager edits, stored under `listKey` in the
// data its parent hands down and saves. With no list in `initialData` it is
// read through `onLoadData`, and failing that it is `defaults()`, which the
// setup wizard (`autoSaveDefaults`) saves at once so its review shows them.
// A load that fails shows the defaults. `loadFailed` and `saveFailed` are
// the messages for a failed load and save.
export const useListManager = ({
  listKey,
  loadFailed,
  saveFailed,
  defaults,
  initialData,
  onLoadData,
  onSaveChanges,
  onError,
  autoSaveDefaults = false,
}) => {
  const [items, setItems] = useState([]);
  const [isInitialized, setIsInitialized] = useState(false);
  const { send, saving, idle } = useSavesInTurn(onSaveChanges);
  // The list as last loaded or saved, what a refused save goes back to.
  const stored = useRef([]);
  const loaded = useRef(NOTHING);

  const report = (error, title) => {
    if (onError) onError(error);
    else notifyError(error, title);
  };

  // Data that comes while a save is out is older than what is shown. The last
  // of it is taken in once the saves are done.
  useEffect(() => {
    if (saving || loaded.current === initialData) return;
    loaded.current = initialData;
    const show = (list) => {
      stored.current = list;
      setItems(list);
    };
    const load = async () => {
      try {
        let data = initialData;
        if (!data && onLoadData) data = await onLoadData();
        const usedDefaults = !data?.[listKey];
        if (usedDefaults) data = { [listKey]: defaults() };
        show(data[listKey]);
        setIsInitialized(true);
        if (usedDefaults && autoSaveDefaults && onSaveChanges) await onSaveChanges(data);
      } catch (error) {
        console.error(`${loadFailed}:`, error);
        show(defaults());
        setIsInitialized(true);
        report(error, loadFailed);
      }
    };
    load();
    // Runs once per initialData; the callbacks are read fresh and must not
    // start another load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialData, saving]);

  // Shown at once. Answers whether the list was saved. A refusal is reported here, so a
  // caller only has to skip what it would say or clear on success.
  const save = async (next) => {
    setItems(next);
    try {
      await send({ [listKey]: next });
      stored.current = next;
      return true;
    } catch (error) {
      if (idle()) setItems(stored.current);
      if (error === NOT_SENT) return false; // the save before it said why
      console.error(`${saveFailed}:`, error);
      report(error, saveFailed);
      return false;
    }
  };

  const move = async (from, to) => {
    if (from < 0 || to < 0 || to >= items.length) return;
    await save(moveItem(items, from, to));
  };

  return { items, isInitialized, save, move };
};
