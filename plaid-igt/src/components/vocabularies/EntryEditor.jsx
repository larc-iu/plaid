import { useId, useLayoutEffect, useRef } from 'react';
import { Trash2 } from 'lucide-react';
import { Input } from '@ui/components/ui/input';
import { Label } from '@ui/components/ui/label';
import { Button } from '@ui/components/ui/button';
import { morphTypeOptions } from '@/domain/affixMarkers';
import { FIELD_TYPES } from '@/domain/vocabFields';
import { fieldDisplayLabel, morphTypeDisplayLabel } from '@/domain/vocabFieldLabels';
import { TagsetField } from '@/components/shared/TagsetField.jsx';
import { ItemRefField, EntryPlace, HomographNumber } from './DictionaryPanels';
import { RolesetBand } from './RolesetBand';
import { FormLabel } from './FormLabel';
import { t, tx } from '@ui/lib/i18n.js';
import { isEnter } from '@ui/lib/chords.js';

// A titled band of the entry form. The grid is three across when the pane is
// wide, so a lexicon's dozen fields fit on one screen. Module-level, so a
// keystroke in a field does not remount the band it sits in.
const FormGroup = ({ title, children }) => (
  <div className="flex flex-col gap-2">
    {title && (
      <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
        {title}
      </p>
    )}
    <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">{children}</div>
  </div>
);

// The entry card: the form and its bands, its place among the entries, and
// the save, cancel, and delete controls. `draft` and `dispatch` are the
// screen's reducer; the writes are the callbacks.
export const EntryEditor = ({
  fields,
  items,
  numbers,
  tree,
  selectedId,
  selectedItem,
  isNew,
  liveNewParent,
  draft,
  dispatch,
  dirty,
  saveAllowed,
  onRolesetProblem,
  // A writer edits the fields and the entry's place, and makes entries. A
  // maintainer (`canManage`) also changes an entry's form, merges and deletes it.
  canEdit,
  canManage,
  readOnlyNote,
  tagsetFor,
  statusKey,
  formGroups,
  umrLinked,
  homographs,
  usageCounts,
  usageKinds,
  itemTo,
  newSenseTo,
  onSave,
  onCancel,
  onDelete,
  onMerge,
  onMoveUnder,
  onRaiseHeadword,
  onSenseDrop,
  onOpenHomographs,
}) => {
  // Prefix for the input ids, so every label addresses its own field
  // (clicking the label focuses it) even with another copy on the page.
  const uid = useId();
  const formRef = useRef(null);
  // The form of a new entry opens with the caret in it. The same form goes on
  // as the entry's once it is created, which moves nothing.
  useLayoutEffect(() => {
    if (isNew) formRef.current?.focus();
  }, [isNew]);
  const setFields = (fieldsNext) => dispatch({ type: 'draft/fields', fields: fieldsNext });

  // One field input for the entry form. morphType is a controlled vocab, a
  // reference field a picker, a tagset field its own control, the rest text.
  const renderField = (field, values, onChange, disabled) => {
    // Index, not the field name: a name is free text and may not be a legal
    // id fragment.
    const fieldId = `${uid}-field-${fields.indexOf(field)}`;
    const label = fieldDisplayLabel(field);
    return (
      <div key={field.name} className="flex min-w-0 flex-col gap-1">
        <Label htmlFor={fieldId} className="text-xs font-medium text-muted-foreground">
          {label}
        </Label>
        {field.type === FIELD_TYPES.ITEM ? (
          <ItemRefField
            id={fieldId}
            field={field}
            values={values}
            onChange={onChange}
            items={items}
            numbers={numbers}
            itemTo={itemTo}
            selfId={isNew ? null : selectedId}
            disabled={disabled}
          />
        ) : // name-ok: A15 built-in entry key
        field.name === 'morphType' ? (
          <select
            id={fieldId}
            className="h-8 rounded-md border border-input bg-background px-2 text-sm disabled:cursor-not-allowed disabled:opacity-50"
            value={values.morphType || ''}
            disabled={disabled}
            onChange={(event) =>
              onChange({ ...values, morphType: event.target.value || undefined })
            }
          >
            <option value="">—</option>
            {morphTypeOptions(values.morphType).map((type) => (
              <option key={type} value={type}>
                {morphTypeDisplayLabel(type)}
              </option>
            ))}
          </select>
        ) : tagsetFor(field.name) ? (
          <TagsetField
            id={fieldId}
            field={field}
            value={values[field.name] || ''}
            tagset={tagsetFor(field.name)}
            placeholder={label}
            className="h-8 font-text"
            spellCheck={false}
            disabled={disabled}
            onChange={(v) => onChange({ ...values, [field.name]: v })}
          />
        ) : (
          <Input
            compose
            id={fieldId}
            className="h-8 font-text"
            placeholder={label}
            spellCheck={false}
            value={values[field.name] || ''}
            disabled={disabled}
            onChange={(event) => onChange({ ...values, [field.name]: event.target.value })}
          />
        )}
      </div>
    );
  };

  const uses = usageCounts?.[selectedItem?.id] ?? 0;

  // Saving greys out Save (nothing is left to save), which would drop the
  // caret on the page. It goes to the Form field instead.
  const save = () => {
    onSave();
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (!at || at === document.body || at.disabled) formRef.current?.focus();
    });
  };

  // One key path for the whole form: Enter in a one-line field saves, and so
  // does Ctrl/Cmd+Enter anywhere in it. A picker or list that takes Enter for
  // itself marks the key handled, and a key that finishes an IME composition
  // is the composition's.
  const onFormKeyDown = (e) => {
    if (!isEnter(e) || e.defaultPrevented) return;
    if (e.shiftKey || e.altKey) return;
    const mod = e.ctrlKey || e.metaKey;
    const target = e.target;
    const oneLine =
      target.tagName === 'INPUT' && ['text', 'search', ''].includes(target.type ?? '');
    if (!mod && !oneLine) return;
    e.preventDefault();
    if (canEdit && dirty) save();
  };

  return (
    <div className="rounded-lg border bg-card p-4">
      <div className="mb-3 flex items-start justify-between gap-2">
        <h3 className="text-base font-semibold">
          {isNew ? (
            t('New entry')
          ) : homographs.length > 1 && !tree.parentOf.get(selectedId) ? (
            <>
              {selectedItem?.form ?? ''}
              <HomographNumber
                number={numbers.get(selectedItem?.id)}
                onOpen={onOpenHomographs}
                className="ml-1 text-[0.85em] font-normal"
              />
            </>
          ) : (
            <FormLabel form={selectedItem?.form ?? ''} index={numbers.get(selectedItem?.id)} />
          )}
        </h3>
        {!isNew && selectedItem && usageCounts && (
          <div className="text-right text-xs text-muted-foreground">
            <span>{t('{n, plural, one {# use} other {# uses}}', { n: uses })}</span>
            {usageKinds?.[selectedItem.id] && (
              <span className="ml-1.5" title={t('Linked from this many words and morphemes')}>
                ·{' '}
                {['word', 'morpheme']
                  .filter((k) => usageKinds[selectedItem.id][k])
                  .map((k) => {
                    const n = usageKinds[selectedItem.id][k];
                    return k === 'word'
                      ? t('{n, plural, one {# word} other {# words}}', { n })
                      : t('{n, plural, one {# morpheme} other {# morphemes}}', { n });
                  })
                  .join(', ')}
              </span>
            )}
          </div>
        )}
      </div>

      {!isNew && selectedItem && (
        <div className="mb-3">
          <EntryPlace
            item={selectedItem}
            tree={tree}
            items={items}
            numbers={numbers}
            itemTo={itemTo}
            canEdit={canEdit}
            onMoveUnder={onMoveUnder}
            onRaiseHeadword={onRaiseHeadword}
            onDrop={onSenseDrop}
            onReorderHomographs={homographs.length > 1 ? onOpenHomographs : null}
            newSenseTo={newSenseTo}
            onMerge={canManage ? onMerge : null}
          />
        </div>
      )}
      {isNew && liveNewParent && (
        <p className="mb-3 text-xs text-muted-foreground">
          {tx('A new sense of <strong>{form}</strong>', {
            form: tree.byId.get(liveNewParent).form,
            strong: (c) => <strong>{c}</strong>,
          })}
        </p>
      )}

      {/* The role's line, on the present only: a past state is read-only for
          everyone, and the banner over the tab says so. */}
      {readOnlyNote && <p className="mb-3 text-xs text-muted-foreground">{readOnlyNote}</p>}
      <div className="flex flex-col gap-4 [&>*+*]:border-t [&>*+*]:pt-3" onKeyDown={onFormKeyDown}>
        <FormGroup>
          <div className="flex min-w-0 flex-col gap-1">
            <Label htmlFor={`${uid}-form`} className="text-xs font-medium text-muted-foreground">
              {t('Form')} <span className="text-destructive">*</span>
            </Label>
            <Input
              id={`${uid}-form`}
              compose
              className="h-8 font-text"
              value={draft.form}
              placeholder={t('Form')}
              spellCheck={false}
              disabled={!(canEdit && (isNew || canManage))}
              ref={formRef}
              onChange={(e) => dispatch({ type: 'draft/form', form: e.target.value })}
            />
          </div>
          {/* Status belongs here, with everything else Save governs. Beside
            the headword and the usage count, both read-only, it would read as
            a chip that saves itself when picked. It dirties the draft like any
            other field, and every editable value on this panel is below the
            divider. */}
          {formGroups.status && (
            <div className="flex min-w-0 flex-col gap-1">
              <Label
                htmlFor={`${uid}-status`}
                className="text-xs font-medium text-muted-foreground"
              >
                {t('Status')}
              </Label>
              <TagsetField
                id={`${uid}-status`}
                field={formGroups.status}
                value={draft.fields[statusKey] || ''}
                tagset={tagsetFor(statusKey)}
                className="h-8"
                disabled={!canEdit}
                onChange={(v) => setFields({ ...draft.fields, [statusKey]: v })}
              />
            </div>
          )}
          {formGroups.builtIn.map((f) => renderField(f, draft.fields, setFields, !canEdit))}
        </FormGroup>
        {formGroups.custom.length > 0 && (
          <FormGroup title={t('Fields')}>
            {formGroups.custom.map((f) => renderField(f, draft.fields, setFields, !canEdit))}
          </FormGroup>
        )}
        {formGroups.refs.length > 0 && (
          <FormGroup title={t('References')}>
            {formGroups.refs.map((f) => renderField(f, draft.fields, setFields, !canEdit))}
          </FormGroup>
        )}
        {umrLinked && (
          <RolesetBand
            uid={uid}
            fields={draft.fields}
            seed={draft.seeds}
            setFields={setFields}
            disabled={!canEdit}
            onProblem={onRolesetProblem}
          />
        )}
      </div>
      {canEdit && (
        <div className="mt-4 flex items-center justify-between">
          <div>
            {!isNew && canManage && (
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground hover:text-destructive"
                onClick={onDelete}
              >
                <Trash2 className="h-4 w-4" /> {t('Delete')}
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={onCancel} disabled={!dirty}>
              {t('Cancel')}
            </Button>
            <Button
              size="sm"
              onClick={save}
              disabled={!dirty || !draft.form.trim() || !saveAllowed}
            >
              {isNew ? t('Create') : t('Save')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
