import { fieldKey } from '@/domain/fieldNames';
import { useState, useEffect, useId, useRef } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import { Plus } from 'lucide-react';
import { Input } from '@ui/components/ui/input';
import { Button } from '@ui/components/ui/button';
import { Badge } from '@ui/components/ui/badge';
import { Switch } from '@ui/components/ui/switch';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@ui/components/ui/select';
import { notifySuccess, notifyError, notifyInfo } from '@/utils/feedback';
import { lexiconFieldChoices } from '@/domain/lexiconField';
import { SENTENCE_ROLE_CHOICES } from '@/domain/sentenceRole';
import { LanguageCodeInput } from '@/components/shared/LanguageCodeInput.jsx';
import { fieldDisplayName } from '@/domain/vocabFieldLabels';
import {
  IGNORED_TOKEN_MODES,
  SENTENCE_ROLES,
  defaultIgnoredTokensSetup,
  storedIgnoredTokens,
} from '@/domain/igtConfig';
import { ConfirmDeleteDialog } from '@ui/components/shared/ConfirmDeleteDialog';
import { Loading } from '@ui/components/shared/Loading.jsx';
import { scopeBadgeClass } from '@/domain/scopeColors';
import { t, tx, msg } from '@ui/lib/i18n.js';
import { nameKey } from '@ui/lib/nameKey.js';
import { scopedFieldLabel } from '@/domain/scopedFieldLabel.js';
import { sameNameIgnoringCase } from '@/domain/nameMatch';
import { RowControls } from '@/components/shared/RowControls';
import { useSavedOnLeave } from '@/components/documents/media/useSavedOnLeave.js';
import { moveItem } from './useListManager';
import { newProjectField } from '../../../domain/fieldChange.js';
import { TYPE } from '@ui/lib/typeScale.js';
import { isEnter } from '@ui/lib/chords.js';
import { useUnsavedDraft } from '@ui/hooks/useUnsavedDraft.js';

// A field's identity is its (scope, name) pair: the same name can exist at
// two scopes (a FieldWorks import gives "Gloss" and "POS" at both Word and
// Morpheme scope, and so do the defaults below), so nothing here may key on
// the name alone.

// Radix Select has no empty-string item value, so "no tagset" needs a sentinel.
const NO_TAGSET = '__none__';

// A select narrower than its value ends it with an ellipsis.
const CUT_LABEL = '[&>span]:block [&>span]:truncate';
const NO_LEXICON_FIELD = '__none__';
const NO_ROLE = '__none__';

// Default annotation fields: the set a FieldWorks import produces (see
// import/flex/config.js deriveImportConfig). Keep in sync with the
// setup wizard's seed in setup/FieldsStep.jsx.
// The sentence field whose role is the translation: its language box is the
// language its model trains for.
const isTranslationField = (f) =>
  f.scope === 'Sentence' && f.sentenceRole === SENTENCE_ROLES.TRANSLATION;

// Where a scope's fields stand in the Analyze grid, which the list follows.
const SCOPE_RANK = { Word: 0, Morpheme: 1, Sentence: 2 };
const scopeRank = (scope) => SCOPE_RANK[scope] ?? 3;

// A scope as shown. The stored value is the English word.
const SCOPE_LABELS = { Word: msg('Word'), Morpheme: msg('Morpheme'), Sentence: msg('Sentence') };
const scopeLabel = (scope) => (SCOPE_LABELS[scope] ? t(SCOPE_LABELS[scope]) : scope);
// A Word-scope badge inside a sentence.
const wordBadge = (c) => (
  <Badge variant="secondary" className={scopeBadgeClass('Word')}>
    {c}
  </Badge>
);

// i18n-ignore: default field names, stored in the project
const DEFAULT_FIELDS = [
  { name: 'Gloss', scope: 'Word', isCustom: false, lexiconField: 'gloss' },
  { name: 'POS', scope: 'Word', isCustom: false, lexiconField: 'pos' },
  { name: 'Gloss', scope: 'Morpheme', isCustom: false, lexiconField: 'gloss' },
  { name: 'POS', scope: 'Morpheme', isCustom: false, lexiconField: 'pos' },
  {
    name: 'Translation',
    scope: 'Sentence',
    isCustom: false,
    sentenceRole: SENTENCE_ROLES.TRANSLATION,
  },
  {
    name: 'Literal Translation', // i18n-ignore: a default field name, stored
    scope: 'Sentence',
    isCustom: false,
    sentenceRole: SENTENCE_ROLES.LITERAL_TRANSLATION,
  },
  { name: 'Note', scope: 'Sentence', isCustom: false, sentenceRole: SENTENCE_ROLES.NOTE },
];

// The letter-like exceptions are single CHARACTERS (see domain/igtConfig.js),
// so these read one comma-separated field two ways: what will be saved, and
// what was typed but cannot be a character.
const exceptionChars = (text) => splitEntries(text).filter((e) => [...e].length === 1);
const rejectedEntries = (text) => splitEntries(text).filter((e) => [...e].length !== 1);
const splitEntries = (text) =>
  String(text ?? '')
    .split(',')
    .map((e) => e.trim())
    .filter((e) => e.length > 0);
// The explicit list's entries, which are whole tokens, so a comma can be one.
// Commas separate the entries, and a comma standing where an entry begins,
// with another comma or the end after it, is the comma itself: "., ,, ;"
// lists ".", "," and ";", which is how the list is written back.
const explicitEntries = (text) => {
  const s = String(text ?? '');
  const out = [];
  let i = 0;
  const skipSpace = () => {
    while (i < s.length && /\s/.test(s[i])) i++;
  };
  while (i < s.length) {
    skipSpace();
    if (i >= s.length) break;
    if (s[i] === ',') {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      if (j >= s.length || s[j] === ',') {
        out.push(',');
        i = j + 1;
      } else {
        i += 1;
      }
      continue;
    }
    const end = s.indexOf(',', i);
    const entry = s.slice(i, end === -1 ? s.length : end).trim();
    if (entry) out.push(entry);
    i = end === -1 ? s.length : end + 1;
  }
  return out;
};
const sameChars = (a, b) => a.length === b.length && a.every((c, i) => c === b[i]);
// Why a change of the ignored-tokens rule is held: the annotated words it
// hides, null when they could not be counted.
const heldText = (hidden) =>
  hidden === null
    ? t('Not saved. The annotated words this change hides could not be counted.')
    : t(
        'Not saved. This change hides the annotations on {n, plural, one {# word} other {# words}}.',
        { n: hidden },
      );
// Two ignored-token rules (the shape edited here) that store the same.
const ruleKey = (rule) => JSON.stringify(storedIgnoredTokens(rule));
const sameRule = (a, b) => ruleKey(a) === ruleKey(b);
export const FieldsManager = ({
  initialData,
  onLoadData,
  onSaveChanges,
  onError,
  // Async (field) => number|null of existing annotations in the field's span
  // layer. When provided (settings mode), deletion asks for confirmation with
  // the count; when absent (setup mode — no layers exist yet), deletion is
  // immediate.
  onCountFieldUsage,
  // Async (before, after) => number|null: how many words that carry
  // annotations a change of the ignored-tokens rule (both in the shape edited
  // here) would hide. When provided (settings mode), such a change waits for a
  // Save that names the count, and one that hides nothing saves at once.
  onCountHiddenWords,
  // Async (field, 'up'|'down'). When provided (settings mode) the server owns
  // the order and a move is a shift of the field's span layer; the table then
  // re-syncs from the project. When absent (setup mode) the list order is the
  // creation order and the move is local.
  onMoveField,
  // Names of the project's tagsets, for the per-field Tagset picker. Empty in
  // setup mode (tagsets are configured in settings, after the fields exist).
  tagsetNames = [],
  // The entry fields a field's Lexicon field can name, as lexiconFieldChoices
  // gives them. Setup mode has no vocabulary yet: a new one's fields.
  lexiconChoices = lexiconFieldChoices([]),
  // "scope:field" -> how many of the field's values its tagset refuses. The
  // count is a link into the Validation tab, which is where you can see and fix
  // them; a field with no tagset, or no violations, gets nothing.
  violations = {},
  projectId,
  showTitle = true,
  // Whether a Baseline save splits the text it adds into words, and the save
  // of a change of it, async, throwing when refused. Settings mode only.
  tokenizeNewText = true,
  onTokenizeNewTextChange,
  // "Enable morphemes": the stored value, whether the project's morpheme
  // fields force it on (morphemesEnabled), and the save of a change of it,
  // async, throwing when refused. Settings mode with a morpheme layer only.
  showMorphemes = true,
  morphemesForced = false,
  onShowMorphemesChange,
  // The name of a translation field whose language picker takes the focus
  // once the fields are in (a link from the Models page), or null.
  focusLanguage = null,
}) => {
  const [fields, setFields] = useState([]);
  const [ignoredTokens, setIgnoredTokens] = useState(defaultIgnoredTokensSetup);
  const [newFieldName, setNewFieldName] = useState('');
  const typedNameRef = useRef('');
  typedNameRef.current = newFieldName;
  // Typed and not added: leaving the screen or the setup step asks first.
  useUnsavedDraft(newFieldName.trim() ? 'The name you have typed' : null, null, {
    one: t('The name you have typed is not saved. Leaving loses it.'),
  });
  const [newFieldScope, setNewFieldScope] = useState('Word');
  const [isInitialized, setIsInitialized] = useState(false);
  // { name, count } — count: undefined while counting, null if unknown.
  const [pendingDelete, setPendingDelete] = useState(null);
  // The letter-like characters as TYPED, so a two-character entry can be
  // corrected where it stands rather than vanishing on the next keystroke.
  // `rejectedExceptions` are the entries that were not saved. The ref lets the
  // reload effect below see the current text without re-running on every
  // keystroke.
  const [exceptionsText, setExceptionsText] = useState('');
  const [rejectedExceptions, setRejectedExceptions] = useState([]);
  const exceptionsTextRef = useRef('');
  const writeExceptionsText = (text) => {
    exceptionsTextRef.current = text;
    setExceptionsText(text);
  };
  // The explicit list as TYPED, for the same reason, and so a comma can be
  // typed before the next entry.
  const [explicitText, setExplicitText] = useState('');
  const explicitTextRef = useRef('');
  const writeExplicitText = (text) => {
    explicitTextRef.current = text;
    setExplicitText(text);
  };
  // The list typed in and not left since, 'exceptions' or 'explicit', or null.
  const typedListRef = useRef(null);
  // Saves go one after another, each checked against what the one before it
  // stored (`saved`), never against what the screen showed when it was typed:
  // a key typed while the last key's save was out made a save whose
  // `previous` was older than the store, refused as "Changed elsewhere".
  // A project read back while any save or move is out or waiting is older than
  // what is shown, so it is taken in only once the last has settled
  // (`settled` counts those times), and once each (`taken`).
  // `shown` is what the table shows, for a step that waited since its click.
  // The translation fields' language boxes by field name, for focusLanguage.
  const languageInputs = useRef(new Map());
  const focusedRef = useRef(false);
  useEffect(() => {
    if (!focusLanguage || focusedRef.current || !fields.length) return;
    const el = languageInputs.current.get(focusLanguage) ?? [...languageInputs.current.values()][0];
    if (!el) return;
    focusedRef.current = true;
    el.scrollIntoView?.({ block: 'center' });
    el.focus();
  }, [focusLanguage, fields]);
  const savedRef = useRef(null);
  const shownRef = useRef(null);
  const takenRef = useRef(null);
  const [settled, setSettled] = useState(0);
  const pendingRef = useRef(0);
  const chainRef = useRef(Promise.resolve());
  // A change of the ignored-tokens rule that hides annotated words, held for
  // a Save: { next, hidden } (hidden undefined while it is counted, null when
  // it could not be).
  const [heldIgnored, setHeldIgnored] = useState(null);
  const ignoredSeq = useRef(0);
  // "Tokenize new text" as changed here, shown at once and put back when the
  // save is refused. Null: what is saved.
  const [tokenizeChanged, setTokenizeChanged] = useState(null);
  const tokenizeShown = tokenizeChanged ?? tokenizeNewText;
  // "Enable morphemes" the same way.
  const [morphemesChanged, setMorphemesChanged] = useState(null);
  const morphemesShown = morphemesChanged ?? showMorphemes;
  const morphemesSwitchId = useId();

  // Define scope options (morpheme layer is always present)
  const scopeOptions = [
    { value: 'Word', label: scopeLabel('Word') },
    { value: 'Morpheme', label: scopeLabel('Morpheme') },
    { value: 'Sentence', label: scopeLabel('Sentence') },
  ];

  const show = (next) => {
    setFields(next.fields);
    setIgnoredTokens(next.ignoredTokens);
    shownRef.current = next;
  };

  // The project as read, put into the table and the boxes.
  const takeIn = (fieldsData) => {
    const loadedIgnored = fieldsData.ignoredTokens || defaultIgnoredTokensSetup();
    const known = savedRef.current?.ignoredTokens;
    const unchanged = !!known && sameRule(known, loadedIgnored);
    const next = {
      fields: fieldsData.fields,
      ignoredTokens: unchanged ? known : loadedIgnored,
    };
    show(next);
    savedRef.current = next;
    if (unchanged) return;
    // Adopting the stored list unconditionally would wipe the field
    // mid-edit: typing "-ab" saves nothing, the reload arrives, and
    // the two characters already typed disappear before a third can
    // be. Adopt it only when it says something the field does not
    // already say.
    const incoming = loadedIgnored.unicodePunctuationExceptions || [];
    if (!sameChars(incoming, exceptionChars(exceptionsTextRef.current))) {
      writeExceptionsText(incoming.join(', '));
    }
    const incomingExplicit = loadedIgnored.explicitIgnoredTokens || [];
    if (!sameChars(incomingExplicit, explicitEntries(explicitTextRef.current))) {
      writeExplicitText(incomingExplicit.join(', '));
    }
  };

  useEffect(() => {
    const given = initialData ?? 'defaults';
    if (pendingRef.current || takenRef.current === given) return;
    takenRef.current = given;
    const initializeData = async () => {
      try {
        let fieldsData = initialData;

        // If no initial data provided, try loading from callback
        if (!fieldsData && onLoadData) {
          fieldsData = await onLoadData();
        }

        // If still no data, use defaults
        if (!fieldsData?.fields) {
          fieldsData = {
            fields: DEFAULT_FIELDS,
            ignoredTokens: defaultIgnoredTokensSetup(),
          };
        }

        takeIn(fieldsData);
        setIsInitialized(true);
      } catch (error) {
        console.error('Failed to load fields configuration:', error);
        // Still set as initialized even on error, so we show the default fields
        show({ fields: DEFAULT_FIELDS, ignoredTokens: defaultIgnoredTokensSetup() });
        writeExceptionsText('');
        writeExplicitText('');
        setIsInitialized(true);

        if (onError) {
          onError(error);
        } else {
          notifyError(error, t('Failed to load the fields'));
        }
      }
    };

    initializeData();
    // Runs once per initialData, after any save of it has settled; the callbacks are read fresh and must not
    // start another load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialData, settled]);

  // One save or move, in its turn: shown at once, and put back when it is
  // refused. `send` resolves to whether it stored everything shown. Resolves
  // to whether it landed.
  const sendInTurn = (shown, send, failed) => {
    const before = shownRef.current;
    show(shown);
    pendingRef.current += 1;
    const run = chainRef.current.then(async () => {
      // What this page last stored, so a save can write only what the user
      // changed here, and a change made elsewhere is refused.
      const previous = savedRef.current ?? before;
      try {
        if (await send(previous)) savedRef.current = shown;
        return true;
      } catch (error) {
        // Values in use that a closed list refuses are an answer, not a fault.
        if (!error?.refusedValues) console.error('Failed to save fields configuration:', error);
        // Put back what is stored, unless a later change is shown: that one
        // saves next, against what is stored.
        if (shownRef.current === shown) show(previous);
        if (onError) {
          onError(error);
        } else {
          notifyError(error, failed);
        }
        return false;
      } finally {
        pendingRef.current -= 1;
        if (pendingRef.current === 0) setSettled((n) => n + 1);
      }
    });
    chainRef.current = run;
    return run;
  };

  const saveChanges = (newFields, newIgnoredTokens) => {
    const shown = { fields: newFields, ignoredTokens: newIgnoredTokens };
    const send = async (previous) => {
      await onSaveChanges?.({ ...shown, previous });
      return true;
    };
    return sendInTurn(shown, send, t('Not saved'));
  };

  const handleAddField = async () => {
    // composed, as the server stores a name, so the duplicate check below
    // finds a field typed in another spelling
    const trimmedName = nameKey(newFieldName).trim();

    if (!trimmedName) {
      notifyError(t('Field name cannot be empty'), t('Invalid field name'));
      return;
    }

    if (wouldBeDuplicate()) {
      notifyError(
        t(
          '{scope, select, Word {A Word field with this name already exists} Morpheme {A Morpheme field with this name already exists} Sentence {A Sentence field with this name already exists} other {A {scope} field with this name already exists}}',
          { scope: newFieldScope },
        ),
        t('Duplicate field'),
      );
      return;
    }

    const newField = newProjectField({ name: trimmedName, scope: newFieldScope, lexiconChoices });

    const updatedFields = [...fields, newField];
    setNewFieldName('');
    setNewFieldScope('Word');
    if (!(await saveChanges(updatedFields, ignoredTokens))) {
      // What was typed goes back in the box, to be added again, unless the
      // next name is being typed there.
      if (typedNameRef.current) return;
      setNewFieldName(trimmedName);
      setNewFieldScope(newField.scope);
      return;
    }
    notifySuccess(
      t(
        '{scope, select, Word {Word field “{name}” added} Morpheme {Morpheme field “{name}” added} Sentence {Sentence field “{name}” added} other {{scope} field “{name}” added}}',
        { scope: newField.scope, name: trimmedName },
      ),
    );
  };

  // Read off what is shown now: the annotations were counted since the click.
  const handleDeleteField = async (key) => {
    const shown = shownRef.current;
    const field = shown.fields.find((f) => fieldKey(f) === key);
    const updatedFields = shown.fields.filter((f) => fieldKey(f) !== key);
    if (!(await saveChanges(updatedFields, shown.ignoredTokens))) return;

    notifyInfo(t('Field “{name}” removed', { name: field?.name ?? key }));
  };

  // The language a field's values are in, as the FLEx export labels them,
  // and on the translation field the language its model trains for. Typed
  // freely (or picked from the suggestions), kept as typed, and saved when
  // the box is left or a suggestion is picked, so a code is not written
  // letter by letter.
  const [langDrafts, setLangDrafts] = useState({});
  const handleSetLang = async (key, picked) => {
    const draft = picked ?? langDrafts[key];
    if (draft === undefined) return;
    setLangDrafts((d) => {
      const { [key]: _gone, ...rest } = d;
      return rest;
    });
    const lang = draft.trim() || null;
    const field = fields.find((f) => fieldKey(f) === key);
    if (!field) return;
    if (isTranslationField(field)) {
      if ((field.language ?? null) === lang) return;
      await handleSetTranslationLanguage(key, lang);
      return;
    }
    if ((field.lang ?? null) === lang) return;
    const updated = fields.map((f) => (fieldKey(f) === key ? { ...f, lang } : f));
    await saveChanges(updated, ignoredTokens);
  };

  // Point a field at a tagset (or at none). The reference is by name, so this
  // stores a string rather than a copy of the list.
  const handleSetTagset = async (key, choice) => {
    const tagset = choice === NO_TAGSET ? null : choice;
    const updated = fields.map((f) => (fieldKey(f) === key ? { ...f, tagset } : f));
    await saveChanges(updated, ignoredTokens);
  };

  // Pair a field with an entry field of the lexicon (or with none).
  const handleSetLexiconField = async (key, choice) => {
    const lexiconField = choice === NO_LEXICON_FIELD ? null : choice;
    const updated = fields.map((f) => (fieldKey(f) === key ? { ...f, lexiconField } : f));
    await saveChanges(updated, ignoredTokens);
  };

  // What a sentence field holds (or nothing).
  // A field that stops being the translation loses its confirmed translation
  // language in the same save. Its `lang` stays.
  const handleSetSentenceRole = async (key, choice) => {
    const sentenceRole = choice === NO_ROLE ? null : choice;
    const updated = fields.map((f) =>
      fieldKey(f) === key
        ? {
            ...f,
            sentenceRole,
            ...(sentenceRole === SENTENCE_ROLES.TRANSLATION ? {} : { language: null }),
          }
        : f,
    );
    await saveChanges(updated, ignoredTokens);
  };

  // Whether the project's document list shows how much of the field is filled.
  const handleSetInList = async (key, inList) => {
    const updated = fields.map((f) => (fieldKey(f) === key ? { ...f, inList } : f));
    await saveChanges(updated, ignoredTokens);
  };

  // The language a translation field is confirmed in, typed by a person and
  // never filled in by the app. It is written as the confirmed language
  // trained models read and as `lang`, the tag the exports label the field
  // by, in one save. Clearing it (null) removes the confirmation and leaves
  // `lang`.
  const handleSetTranslationLanguage = async (key, tag) => {
    const updated = fields.map((f) =>
      fieldKey(f) === key ? { ...f, language: tag, ...(tag ? { lang: tag } : {}) } : f,
    );
    await saveChanges(updated, ignoredTokens);
  };

  // Entry point for the trash button: in settings mode open the confirm
  // dialog right away and fill in the annotation count as it resolves.
  const requestDeleteField = (key) => {
    if (!onCountFieldUsage) {
      handleDeleteField(key);
      return;
    }
    const field = fields.find((f) => fieldKey(f) === key);
    const base = { key, name: field?.name ?? key, scope: field?.scope };
    setPendingDelete({ ...base, count: undefined });
    Promise.resolve(onCountFieldUsage(field))
      .then((n) => setPendingDelete((p) => (p?.key === key ? { ...base, count: n } : p)))
      .catch(() => setPendingDelete((p) => (p?.key === key ? { ...base, count: null } : p)));
  };

  // Counted again at the click: annotations added since the dialog opened
  // are deleted too, so a count that changed is shown and asked again.
  const handleConfirmDelete = async (event) => {
    const asked = pendingDelete;
    if (!asked?.key) return;
    if (onCountFieldUsage && typeof asked.count === 'number') {
      event?.preventDefault?.();
      const field = fields.find((f) => fieldKey(f) === asked.key);
      const now = await Promise.resolve(onCountFieldUsage(field)).catch(() => null);
      if (now !== asked.count) {
        setPendingDelete((p) => (p?.key === asked.key ? { ...asked, count: now } : p));
        return;
      }
    }
    setPendingDelete(null);
    await handleDeleteField(asked.key);
  };

  // A field only ever moves among the fields of its own scope: the grid shows
  // each scope's fields as a group, so crossing into another scope's rows
  // would reorder nothing on screen. Its neighbor is the next field of its
  // scope that way, past any of another scope stored between them, which
  // left a field that could not be moved at all.
  const neighborInScope = (key, direction) => {
    const i = fields.findIndex((field) => fieldKey(field) === key);
    if (i === -1) return -1;
    const step = direction === 'up' ? -1 : 1;
    for (let j = i + step; j >= 0 && j < fields.length; j += step) {
      if (fields[j].scope === fields[i].scope) return j;
    }
    return -1;
  };

  const handleMoveField = async (key, direction) => {
    const currentIndex = fields.findIndex((field) => fieldKey(field) === key);
    const newIndex = neighborInScope(key, direction);
    if (currentIndex === -1 || newIndex === -1) return;

    const newFields = moveItem(fields, currentIndex, newIndex);
    const movedField = fields[currentIndex];

    if (onMoveField) {
      await sendInTurn(
        { fields: newFields, ignoredTokens },
        async () => {
          await onMoveField(movedField, direction);
          return false; // the order only
        },
        t('Not moved'),
      );
      return;
    }

    await saveChanges(newFields, ignoredTokens);
  };

  const handleKeyPress = (event) => {
    if (isEnter(event)) {
      handleAddField();
    }
  };

  // Would the new field collide with one at the SAME scope? Name alone is not
  // a collision: Gloss and POS exist at both Word and Morpheme scope by
  // default, and this used to stop a project without a Word-scope Gloss from
  // ever adding one.
  const wouldBeDuplicate = () => {
    const trimmedName = newFieldName.trim();
    if (!trimmedName) return false;
    return fields.some(
      (field) => field.scope === newFieldScope && sameNameIgnoringCase(field.name, trimmedName),
    );
  };

  // The rule as the section shows it: a held change, else what is saved.
  const shownIgnored = heldIgnored?.next ?? ignoredTokens;

  // Every change of the ignored-tokens rule comes here. One that hides words
  // carrying annotations is held until Save, with the count, and one that
  // hides none saves at once. Only the latest change acts, since a count can
  // take a moment. The lists are typed, and change the rule when the box is
  // left or Enter is pressed: a word half typed is no entry.
  const changeIgnored = async (next) => {
    if (sameRule(next, ignoredTokens)) {
      dropHeldIgnored();
      return;
    }
    const seq = (ignoredSeq.current += 1);
    if (!onCountHiddenWords) {
      await saveChanges(fields, next);
      return;
    }
    // Shown at once, as counting, so the choice stays where it was made.
    setHeldIgnored({ next, hidden: undefined });
    let hidden;
    try {
      hidden = await onCountHiddenWords(ignoredTokens, next);
    } catch (error) {
      console.error('Failed to count the annotated words:', error);
      hidden = null;
    }
    if (seq !== ignoredSeq.current) return;
    if (hidden === 0) {
      setHeldIgnored(null);
      // The table as it is now: a field may have changed during the count.
      await saveChanges(shownRef.current.fields, next);
    } else if (goneRef.current) {
      notifyError(heldText(hidden), t('Ignored tokens'));
    } else {
      setHeldIgnored({ next, hidden });
    }
  };

  // Typed back to what is saved: nothing to save, and nothing held.
  const dropHeldIgnored = () => {
    ignoredSeq.current += 1;
    setHeldIgnored(null);
  };

  const saveHeldIgnored = async () => {
    const { next } = heldIgnored;
    dropHeldIgnored();
    await saveChanges(fields, next);
  };

  // The lists go back to what is saved.
  const cancelHeldIgnored = () => {
    dropHeldIgnored();
    typedListRef.current = null;
    writeExceptionsText((ignoredTokens.unicodePunctuationExceptions || []).join(', '));
    setRejectedExceptions([]);
    writeExplicitText((ignoredTokens.explicitIgnoredTokens || []).join(', '));
  };

  const handleTokenizeNewTextChange = async (next) => {
    setTokenizeChanged(next);
    try {
      await onTokenizeNewTextChange(next);
    } catch (error) {
      if (onError) onError(error);
      else notifyError(error, t('Not saved'));
    } finally {
      setTokenizeChanged(null);
    }
  };

  const handleShowMorphemesChange = async (next) => {
    setMorphemesChanged(next);
    try {
      await onShowMorphemesChange(next);
    } catch (error) {
      if (onError) onError(error);
      else notifyError(error, t('Not saved'));
    } finally {
      setMorphemesChanged(null);
    }
  };

  const handleIgnoredTokensModeChange = async (mode) => {
    await changeIgnored({ ...shownIgnored, mode });
  };

  // The list is single CHARACTERS, each of which behaves as a letter (see
  // domain/igtConfig.js). A longer entry cannot: nothing ever compares a whole
  // string against a character, so it would sit in the config doing nothing —
  // which is what "-ab" was doing in a real project. The field keeps what was
  // typed so an entry can be corrected in place, saves the characters, and
  // names what it would not take.
  const commitExceptions = async () => {
    typedListRef.current = null;
    const chars = exceptionChars(exceptionsText);
    if (sameChars(chars, shownIgnored.unicodePunctuationExceptions || [])) return;
    await changeIgnored({ ...shownIgnored, unicodePunctuationExceptions: chars });
  };

  const commitExplicitTokens = async () => {
    typedListRef.current = null;
    const tokens = explicitEntries(explicitText);
    if (sameChars(tokens, shownIgnored.explicitIgnoredTokens || [])) return;
    await changeIgnored({ ...shownIgnored, explicitIgnoredTokens: tokens });
  };

  // A change held for Save is lost with the screen, so every way out asks.
  // One still being counted is not asked about: it saves when it hides
  // nothing, and otherwise says that it was not saved (changeIgnored).
  useUnsavedDraft(
    heldIgnored && heldIgnored.hidden !== undefined ? 'The change to the ignored tokens' : null,
    null,
    { one: t('The change to the ignored tokens is not saved. Leaving loses it.') },
  );
  const goneRef = useRef(false);
  useEffect(() => {
    goneRef.current = false;
    return () => {
      goneRef.current = true;
    };
  }, []);

  // A list typed in, and a change held for Save, are not stored yet: a reload
  // asks first, and the screen going with no blur (Back) saves the list.
  useSavedOnLeave(
    () => typedListRef.current !== null || heldIgnored !== null,
    () => {
      if (typedListRef.current === 'exceptions') commitExceptions();
      if (typedListRef.current === 'explicit') commitExplicitTokens();
    },
  );

  if (!isInitialized) {
    return <Loading />;
  }

  // Prepare data for the table: grouped by scope in the grid's order (word,
  // morpheme, sentence), each scope's fields in their own order.
  const lexiconKeys = [...new Set(lexiconChoices.map((c) => c.key))];
  const tableData = fields
    .map((field, index) => ({
      ...field,
      id: `${fieldKey(field)}-${index}`, // Unique ID for table
      key: fieldKey(field),
    }))
    .sort((a, b) => scopeRank(a.scope) - scopeRank(b.scope));

  // Settings mode: the setup wizard leaves the document list for later. The
  // column takes its room from the others', so that every control stays in
  // reach at 1000 px (e2e/fields-table-width.spec.js).
  const listed = !!onCountFieldUsage;
  const pad = listed ? 'px-1 xl:px-1.5' : 'px-1.5 xl:px-2';
  const roleWidth =
    tagsetNames.length === 0
      ? listed
        ? 'max-w-32'
        : ''
      : listed
        ? 'max-w-24 xl:max-w-28'
        : 'max-w-28 xl:max-w-32';

  return (
    <div className="flex flex-col gap-8">
      {/* Annotation Fields Section. In setup (showTitle) the step supplies the
          lead-in text; embedded in settings the section carries its own
          title + description. */}
      <div>
        {showTitle ? (
          <p className="mb-4 text-sm font-medium">{t('Annotation fields')}</p>
        ) : (
          <>
            <h2 className={TYPE.card}>{t('Annotation fields')}</h2>
            <p className="mb-4 mt-1 text-sm text-muted-foreground">
              {t(
                'Configure annotation fields for your project. Word scope fields apply to words, Morpheme scope fields apply to morphemes, and Sentence scope fields apply to entire sentences.',
              )}
            </p>
          </>
        )}

        {/* Fields table. Its columns hold their boxes narrow so that it fits the
            card from a 1000 px window up, and where long names still make it wider it scrolls, with the
            move and remove buttons pinned at its edge. */}
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={`py-2 ${pad} text-left font-medium`}>
                  <span
                    title={t('Whether the field applies at the morpheme, word, or sentence level.')}
                  >
                    {t('Scope')}
                  </span>
                </th>
                <th className={`py-2 ${pad} text-left font-medium`}>
                  <span title={t('A descriptive name for the field.')}>{t('Field name')}</span>
                </th>
                <th className={`py-2 ${pad} text-left font-medium`}>
                  <span
                    title={t(
                      'The language of the values held in this field. ISO 639-3 if possible, other values accepted.',
                    )}
                  >
                    {t('Language (ISO 639-3)')}
                  </span>
                </th>
                <th className={`py-2 ${pad} text-left font-medium`}>
                  <span
                    title={t(
                      'The value in a lexicon entry that corresponds to this field. Used to make suggestions based on vocabulary values.',
                    )}
                  >
                    {t('Lexicon field')}
                  </span>
                </th>
                <th className={`py-2 ${pad} text-left font-medium`}>
                  <span
                    title={t(
                      'A sentence field’s contents: the translation, the literal translation, or a note. Needed by some export formats and services.',
                    )}
                  >
                    {t('Role')}
                  </span>
                </th>
                {tagsetNames.length > 0 && (
                  <th className={`py-2 ${pad} text-left font-medium`}>
                    <span title={t('A list of permitted values for the field.')}>
                      {t('Tagset')}
                    </span>
                  </th>
                )}
                {listed && (
                  <th className={`py-2 ${pad} text-left font-medium`}>
                    <span
                      title={t(
                        'Show how much of the field is filled in for each document of the project’s document list.',
                      )}
                    >
                      {t('In document list')}
                    </span>
                  </th>
                )}
                <th className={`sticky right-0 w-px bg-card py-2 ${pad}`} />
              </tr>
            </thead>
            <tbody>
              {tableData.map((record) => (
                <tr key={record.id} className="group hover:bg-muted/50">
                  <td className={`border-t py-2 ${pad} align-middle`}>
                    <Badge variant="secondary" className={scopeBadgeClass(record.scope)}>
                      {scopeLabel(record.scope)}
                    </Badge>
                  </td>
                  <td className={`border-t py-2 ${pad} align-middle`}>
                    {record.name}
                    {violations[`${record.scope.toLowerCase()}:${record.name}`] > 0 && (
                      <Link
                        to={`/projects/${projectId}?tab=validate`}
                        className="ml-2 inline-flex items-center gap-1 rounded-sm bg-destructive/10 px-1.5 py-0.5 align-middle text-xs text-destructive hover:underline"
                        title={t('Show these in the Validation tab')}
                      >
                        <AlertTriangle className="h-3 w-3" />
                        {t('{n, number} outside the tagset', {
                          n: violations[`${record.scope.toLowerCase()}:${record.name}`],
                        })}
                      </Link>
                    )}
                  </td>
                  <td className={`border-t py-2 ${pad} align-middle`}>
                    {/* The translation field's language starts empty until
                        typed, whatever `lang` holds: a tag typed for the
                        exports, or a default, is not a person's
                        confirmation of the language, so the box never fills
                        itself in from it. */}
                    {/* A fixed width, so a name under a box never moves the
                        other columns. */}
                    <div
                      className={`flex flex-col gap-0.5 ${listed ? 'w-16 xl:w-20' : 'w-20 xl:w-28'}`}
                    >
                      <LanguageCodeInput
                        value={
                          langDrafts[record.key] ??
                          (isTranslationField(record) ? record.language : record.lang) ??
                          ''
                        }
                        aria-label={t('Language of {field}', {
                          field: scopedFieldLabel(record.scope, record.name),
                        })}
                        data-testid={
                          isTranslationField(record) ? 'translation-language' : undefined
                        }
                        ref={(el) => {
                          if (!isTranslationField(record)) return;
                          if (el) languageInputs.current.set(record.name, el);
                          else languageInputs.current.delete(record.name);
                        }}
                        showName
                        className="h-8"
                        onChange={(text) => setLangDrafts((d) => ({ ...d, [record.key]: text }))}
                        onPick={(code) => handleSetLang(record.key, code)}
                        onBlur={() => handleSetLang(record.key)}
                      />
                    </div>
                  </td>
                  <td className={`border-t py-2 ${pad} align-middle`}>
                    {record.scope !== 'Sentence' && (
                      <Select
                        value={record.lexiconField ?? NO_LEXICON_FIELD}
                        onValueChange={(v) => handleSetLexiconField(record.key, v)}
                      >
                        <SelectTrigger
                          className={`h-8 max-w-32 px-2 ${CUT_LABEL}`}
                          aria-label={t('Lexicon field of {field}', {
                            field: scopedFieldLabel(record.scope, record.name),
                          })}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NO_LEXICON_FIELD}>{t('None')}</SelectItem>
                          {lexiconKeys.map((k) => (
                            <SelectItem key={k} value={k}>
                              {fieldDisplayName(k)}
                            </SelectItem>
                          ))}
                          {record.lexiconField && !lexiconKeys.includes(record.lexiconField) && (
                            <SelectItem value={record.lexiconField}>
                              {t('{name} (missing)', {
                                name: fieldDisplayName(record.lexiconField),
                              })}
                            </SelectItem>
                          )}
                        </SelectContent>
                      </Select>
                    )}
                  </td>
                  <td className={`border-t py-2 ${pad} align-middle`}>
                    {record.scope === 'Sentence' && (
                      <Select
                        value={record.sentenceRole ?? NO_ROLE}
                        onValueChange={(v) => handleSetSentenceRole(record.key, v)}
                      >
                        <SelectTrigger
                          className={`h-8 px-2 ${CUT_LABEL} ${roleWidth}`}
                          aria-label={t('Role of {field}', {
                            field: scopedFieldLabel(record.scope, record.name),
                          })}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NO_ROLE}>{t('None')}</SelectItem>
                          {SENTENCE_ROLE_CHOICES.map((c) => (
                            <SelectItem key={c.role} value={c.role}>
                              {t(c.label)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </td>
                  {tagsetNames.length > 0 && (
                    <td className={`border-t py-2 ${pad} align-middle`}>
                      <Select
                        value={record.tagset ?? NO_TAGSET}
                        onValueChange={(v) => handleSetTagset(record.key, v)}
                      >
                        <SelectTrigger
                          className={`h-8 px-2 ${CUT_LABEL} ${listed ? 'max-w-20 xl:max-w-24' : 'max-w-24 xl:max-w-32'}`}
                          aria-label={t('Tagset of {field}', {
                            field: scopedFieldLabel(record.scope, record.name),
                          })}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NO_TAGSET}>{t('No tagset')}</SelectItem>
                          {tagsetNames.map((n) => (
                            <SelectItem key={n} value={n}>
                              {n}
                            </SelectItem>
                          ))}
                          {/* A field can point at a tagset that has since been
                              renamed or deleted. Keep the dangling name
                              selectable so the picker shows what is actually
                              stored rather than silently reading as "none". */}
                          {record.tagset && !tagsetNames.includes(record.tagset) && (
                            <SelectItem value={record.tagset}>
                              {t('{name} (missing)', { name: record.tagset })}
                            </SelectItem>
                          )}
                        </SelectContent>
                      </Select>
                    </td>
                  )}
                  {listed && (
                    <td className={`border-t py-2 ${pad} align-middle`}>
                      <input
                        type="checkbox"
                        className="h-4 w-4 cursor-pointer align-middle accent-primary"
                        checked={!!record.inList}
                        aria-label={t('Show {name} in document list', {
                          name: scopedFieldLabel(record.scope, record.name),
                        })}
                        onChange={(event) => handleSetInList(record.key, event.target.checked)}
                      />
                    </td>
                  )}
                  <td
                    className={`sticky right-0 w-px whitespace-nowrap border-t bg-card py-2 ${pad} align-middle`}
                  >
                    <RowControls
                      // Two scopes may hold a field of one name.
                      name={scopedFieldLabel(record.scope, record.name)}
                      onUp={() => handleMoveField(record.key, 'up')}
                      onDown={() => handleMoveField(record.key, 'down')}
                      canUp={neighborInScope(record.key, 'up') !== -1}
                      canDown={neighborInScope(record.key, 'down') !== -1}
                      onRemove={() => requestDeleteField(record.key)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {onShowMorphemesChange &&
          (() => {
            // A morpheme field, saved or just added in the table, holds the
            // switch on, as morphemesEnabled does everywhere else.
            const forced = morphemesForced || fields.some((f) => f.scope === 'Morpheme');
            const why = forced ? t('The project has morpheme fields') : undefined;
            return (
              <div className="mt-4 flex items-center gap-3" title={why}>
                <Switch
                  id={morphemesSwitchId}
                  checked={forced || morphemesShown}
                  disabled={forced}
                  title={why}
                  onCheckedChange={handleShowMorphemesChange}
                />
                <label htmlFor={morphemesSwitchId} className="text-sm font-medium">
                  {t('Enable morphemes')}
                </label>
              </div>
            );
          })()}

        {/* Add Field Form */}
        <div className="mt-4 flex flex-col gap-4">
          <p className="text-sm font-medium">{t('Add field')}</p>
          <div className="flex items-center gap-2">
            <Input
              placeholder={t('Enter field name')}
              value={newFieldName}
              onChange={(event) => setNewFieldName(event.currentTarget.value)}
              onKeyDown={handleKeyPress}
              className="flex-1"
            />
            <Select value={newFieldScope} onValueChange={setNewFieldScope}>
              <SelectTrigger className="w-[120px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {scopeOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button onClick={handleAddField} disabled={!newFieldName.trim() || wouldBeDuplicate()}>
              <Plus className="h-4 w-4" /> {t('Add field')}
            </Button>
          </div>
        </div>
      </div>

      {/* Ignored Tokens Section, separated from Annotation Fields by a rule. */}
      <div className="border-t pt-6">
        <p className={showTitle ? 'mb-4 text-sm font-medium' : 'mb-1 text-lg font-semibold'}>
          {t('Ignored tokens')}
        </p>
        <div className="mb-6 text-sm text-muted-foreground">
          {tx(
            'Tokens, usually punctuation, that take no <badge>Word</badge> scope annotations. The built-in tokenizer splits words by the same rule.',
            { badge: wordBadge },
          )}
        </div>

        <div className="flex flex-col gap-6">
          {onTokenizeNewTextChange && (
            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={tokenizeShown}
                onChange={(event) => handleTokenizeNewTextChange(event.currentTarget.checked)}
                className="mt-1"
              />
              <span>
                <span className="text-sm font-medium">{t('Tokenize new text')}</span>
                <span className="block text-xs text-muted-foreground">
                  {t(
                    'New text from the Baseline and Media tabs and the assistant is split into words, except in scripts written without spaces, such as Chinese or Thai.',
                  )}
                </span>
              </span>
            </label>
          )}

          <label className="flex items-start gap-3">
            <input
              type="radio"
              name="ignored-tokens-mode"
              value={IGNORED_TOKEN_MODES.punctuation}
              checked={shownIgnored.mode === IGNORED_TOKEN_MODES.punctuation}
              onChange={() => handleIgnoredTokensModeChange(IGNORED_TOKEN_MODES.punctuation)}
              className="mt-1"
            />
            <span>
              <span className="text-sm font-medium">{t('Unicode punctuation (recommended)')}</span>
              <span className="block text-xs text-muted-foreground">
                {t(
                  'Ignore punctuation and symbols, except ∅, tone letters such as ˥ and pictographs such as ★',
                )}
              </span>
            </span>
          </label>

          {shownIgnored.mode === IGNORED_TOKEN_MODES.punctuation && (
            <div className="ml-8 rounded-md border p-4">
              <p className="mb-1 text-sm font-medium">{t('Characters that behave as letters')}</p>
              <div className="mb-4 text-xs text-muted-foreground">
                {tx(
                  "Typed between letters, these join the word instead of splitting it. They stay on the word's form in the lexicon, and a token spelled with them takes <badge>Word</badge> scope annotations.",
                  { badge: wordBadge },
                )}
              </div>
              <Input
                placeholder={t('Separate with commas (e.g. {examples})', { examples: "ʼ, ', -" })}
                value={exceptionsText}
                onChange={(event) => {
                  typedListRef.current = 'exceptions';
                  writeExceptionsText(event.currentTarget.value);
                  setRejectedExceptions(rejectedEntries(event.currentTarget.value));
                }}
                onBlur={commitExceptions}
                onKeyDown={(event) => {
                  if (isEnter(event)) commitExceptions();
                }}
              />
              {rejectedExceptions.length > 0 && (
                <p className="mt-2 text-xs text-destructive">
                  {t('One character each. Not saved: {entries}', {
                    entries: rejectedExceptions.join(', '),
                  })}
                </p>
              )}
            </div>
          )}

          <label className="flex items-start gap-3">
            <input
              type="radio"
              name="ignored-tokens-mode"
              value={IGNORED_TOKEN_MODES.explicit}
              checked={shownIgnored.mode === IGNORED_TOKEN_MODES.explicit}
              onChange={() => handleIgnoredTokensModeChange(IGNORED_TOKEN_MODES.explicit)}
              className="mt-1"
            />
            <span>
              <span className="text-sm font-medium">{t('Explicit list')}</span>
              <span className="block text-xs text-muted-foreground">
                {t('Manually specify the tokens to ignore')}
              </span>
            </span>
          </label>

          {shownIgnored.mode === IGNORED_TOKEN_MODES.explicit && (
            <div className="ml-8 rounded-md border p-4">
              <p className="mb-1 text-sm font-medium">{t('Ignored tokens')}</p>
              <div className="mb-4 text-xs text-muted-foreground">
                {tx(
                  'These specific tokens will be ignored for <badge>Word</badge> scope annotations:',
                  { badge: wordBadge },
                )}
              </div>
              <Input
                placeholder={t('Separate with commas (e.g. {examples})', {
                  examples: '., ,, ;, !',
                })}
                value={explicitText}
                onChange={(event) => {
                  typedListRef.current = 'explicit';
                  writeExplicitText(event.currentTarget.value);
                }}
                onBlur={commitExplicitTokens}
                onKeyDown={(event) => {
                  if (isEnter(event)) commitExplicitTokens();
                }}
              />
            </div>
          )}

          {heldIgnored && (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/50 bg-destructive/5 px-3 py-2 text-sm"
            >
              <AlertTriangle aria-hidden="true" className="h-4 w-4 text-destructive" />
              <span className="flex-1">
                {heldIgnored.hidden === undefined
                  ? t('Counting the annotated words this change hides…')
                  : heldText(heldIgnored.hidden)}
              </span>
              <Button
                size="sm"
                variant="outline"
                // The box is not left by this press, which would save what is
                // typed in it.
                onMouseDown={(event) => event.preventDefault()}
                onClick={cancelHeldIgnored}
              >
                {t('Cancel')}
              </Button>
              <Button
                size="sm"
                onClick={saveHeldIgnored}
                disabled={heldIgnored.hidden === undefined}
              >
                {t('Save')}
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* Field-deletion confirmation (settings mode only). Deleting a field
          deletes its span layer and every annotation in it, project-wide. */}
      <ConfirmDeleteDialog
        open={pendingDelete !== null}
        onOpenChange={(o) => {
          if (!o) setPendingDelete(null);
        }}
        title={t('Delete field “{name}”?', { name: pendingDelete?.name ?? '' })}
        confirmLabel={t('Delete')}
        confirmDisabled={pendingDelete?.count === undefined}
        onConfirm={handleConfirmDelete}
      >
        <p>{t('All of its annotations, in every document in this project, are deleted.')}</p>
        <p>
          {pendingDelete?.count === undefined && t('Counting existing annotations…')}
          {pendingDelete?.count === null &&
            t(
              'The number of existing annotations could not be determined. The field may still contain data.',
            )}
          {typeof pendingDelete?.count === 'number' &&
            (pendingDelete.count === 0
              ? t('This field has no annotations yet.')
              : tx(
                  'This field currently has <strong>{n, plural, one {# annotation} other {# annotations}}</strong>. This cannot be undone.',
                  { n: pendingDelete.count, strong: (c) => <strong>{c}</strong> },
                ))}
        </p>
        {/* The last morpheme field held the switch on (morphemesEnabled). */}
        {onShowMorphemesChange &&
          !morphemesShown &&
          pendingDelete?.scope === 'Morpheme' &&
          fields.filter((f) => f.scope === 'Morpheme').length === 1 && (
            <p>{t('Enable morphemes is off, so Analyze will no longer show morphemes.')}</p>
          )}
      </ConfirmDeleteDialog>
    </div>
  );
};
