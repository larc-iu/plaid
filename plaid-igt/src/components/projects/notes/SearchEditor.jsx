import { useEffect, useRef, useState } from 'react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { useUnsavedDraft } from '@ui/hooks/useUnsavedDraft.js';
import { humanizeError } from '@/utils/feedback';
import { PatternError, PatternField } from '@/components/projects/search/PatternBox.jsx';
import { PatternHelp } from '@/components/projects/search/PatternHelp.jsx';
import { t } from '@ui/lib/i18n.js';
import { Checkbox } from '../../shared/Checkbox.jsx';

/**
 * A search of a note being written: its pattern and label, and
 * whether it is expected to find nothing. A pattern this
 * project cannot read is not saved, and its error shows under the box.
 * `check(pattern)` answers that error, or null. `hitsOf` is PatternField's, the
 * pattern of the sentences pinned under it.
 */
export const SearchEditor = ({
  search = null,
  client,
  project,
  layerInfo,
  check,
  hitsOf = null,
  onSave,
  onCancel,
}) => {
  const [label, setLabel] = useState(search?.label ?? '');
  const [expectNone, setExpectNone] = useState(!!search?.expectNone);
  const [pattern, setPattern] = useState(search?.pattern ?? '');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const typed =
    pattern !== (search?.pattern ?? '') ||
    label !== (search?.label ?? '') ||
    expectNone !== !!search?.expectNone;
  useUnsavedDraft(typed ? t('The search you have typed') : null, null, {
    one: t('The search is not saved.'),
  });

  // One the assistant's plan changed while it is open is read again, or saving
  // would put the old one back.
  useEffect(() => {
    setPattern(search?.pattern ?? '');
    setLabel(search?.label ?? '');
    setExpectNone(!!search?.expectNone);
    setError(null);
  }, [search?.pattern, search?.label, search?.expectNone]);

  const box = useRef(null);
  useEffect(() => {
    const field = box.current.querySelector('textarea');
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, []);

  const edit = (value) => {
    setPattern(value);
    setError(null);
  };
  // The box as it is once the check is answered, null when it was closed meanwhile.
  const now = useRef(null);
  useEffect(() => {
    now.current = { pattern, label, expectNone };
    return () => {
      now.current = null;
    };
  }, [pattern, label, expectNone]);
  const save = async () => {
    if (busy || !pattern.trim()) return;
    setBusy(true);
    try {
      const wrong = await check(pattern);
      const held = now.current;
      // A pattern typed since is not the one checked: it waits for its own Save.
      if (held?.pattern !== pattern) return;
      if (wrong) setError(wrong);
      else onSave({ ...held, label: held.label.trim(), pattern: pattern.trim() });
    } catch (err) {
      setError({ message: humanizeError(err, t('Failed to save the search.')) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-md border bg-muted/30 p-3" data-search-editor>
      {search && <span className="font-mono text-xs text-muted-foreground">{search.handle}</span>}
      <div ref={box} className="flex flex-col gap-2">
        <PatternField
          value={pattern}
          onChange={edit}
          onRun={save}
          client={client}
          project={project}
          layerInfo={layerInfo}
          hitsOf={hitsOf}
        />
        {error && <PatternError error={error} />}
      </div>
      <PatternHelp layerInfo={layerInfo} onPick={edit} />
      <div className="flex flex-col gap-1">
        <label htmlFor="note-search-label" className="text-sm font-medium">
          {t('Label')}
        </label>
        <Input
          id="note-search-label"
          value={label}
          placeholder={t('Optional')}
          onChange={(e) => setLabel(e.target.value)}
          className="bg-background"
        />
      </div>
      <div className="flex flex-col gap-0.5">
        <label className="flex items-center gap-2 self-start text-sm">
          <Checkbox checked={expectNone} onChange={setExpectNone} />
          {t('Expect no hits')}
        </label>
        <p className="ps-6 text-xs text-muted-foreground">
          {t('For something the claim rules out. A hit is then marked.')}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" onClick={save} disabled={busy || !pattern.trim()}>
          {t('Save')}
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>
          {t('Cancel')}
        </Button>
      </div>
    </div>
  );
};
