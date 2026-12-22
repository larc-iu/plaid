import { useEffect, useRef, useState } from 'react';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { SegmentedControl } from '@ui/components/shared/SegmentedControl.jsx';
import { useUnsavedDraft } from '@ui/hooks/useUnsavedDraft.js';
import { humanizeError } from '@/utils/feedback';
import { PatternError, PatternField } from '@/components/projects/search/PatternBox.jsx';
import { PatternHelp } from '@/components/projects/search/PatternHelp.jsx';
import { t } from '@ui/lib/i18n.js';
import { ROLES } from './noteModel.js';

/** The three roles as a choice of one. */
export const RoleChoice = ({ value, onChange }) => (
  <SegmentedControl
    label={t('Role')}
    value={value}
    onChange={onChange}
    options={ROLES.map((r) => ({ value: r.value, label: t(r.label) }))}
  />
);

/**
 * A search of a note being written: its role, label and pattern. A pattern this
 * project cannot read is not saved, and its error shows under the box.
 * `check(pattern)` answers that error, or null. `hitsOf` is PatternField's, the
 * pattern of the sentences pinned under it.
 */
export const SearchEditor = ({
  search = null,
  loose,
  client,
  project,
  layerInfo,
  check,
  hitsOf = null,
  onSave,
  onCancel,
}) => {
  const [role, setRole] = useState(search?.role ?? 'evidence');
  const [label, setLabel] = useState(search?.label ?? '');
  const [pattern, setPattern] = useState(search?.pattern ?? '');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const typed =
    pattern !== (search?.pattern ?? '') ||
    label !== (search?.label ?? '') ||
    (search && !loose && role !== search.role);
  useUnsavedDraft(typed ? t('The search you have typed') : null, null, {
    one: t('The search is not saved.'),
  });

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
  const save = async () => {
    if (busy || !pattern.trim()) return;
    setBusy(true);
    try {
      const wrong = await check(pattern);
      if (wrong) setError(wrong);
      else onSave({ role, label: label.trim(), pattern: pattern.trim() });
    } catch (err) {
      setError({ message: humanizeError(err, t('Failed to save the search.')) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-md border bg-muted/30 p-3" data-search-editor>
      {(search || !loose) && (
        <div className="flex items-center gap-3">
          {search && (
            <span className="font-mono text-xs text-muted-foreground">{search.handle}</span>
          )}
          {!loose && <RoleChoice value={role} onChange={setRole} />}
        </div>
      )}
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
