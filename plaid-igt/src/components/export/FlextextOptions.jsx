import { Input } from '@ui/components/ui/input';
import { Label } from '@ui/components/ui/label';
import { Switch } from '@ui/components/ui/switch';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { resolveFieldLang, writingSystemTag } from '@/domain/fieldNames';
import { listOf, msg, t, tc, tx } from '@ui/lib/i18n.js';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@ui/components/ui/select';

const OMIT = '__omit__';

// FLEx <item type> choices per annotation scope.
const ITEM_TYPES = {
  sentence: [
    { id: 'gls', label: msg('Free translation (gls)') },
    { id: 'lit', label: msg('Literal translation (lit)') },
    { id: 'note', label: msg('Note (note)') },
  ],
  word: [
    { id: 'gls', label: msg('Word gloss (gls)') },
    { id: 'pos', label: msg('Word category (pos)') },
  ],
  morpheme: [
    { id: 'gls', label: msg('Morpheme gloss (gls)') },
    { id: 'msa', label: msg('Grammatical info (msa)') },
  ],
};

const LangInput = ({ id, label, value, onChange, placeholder }) => (
  <div className="flex items-center justify-between gap-2">
    <Label htmlFor={id} className="text-sm font-normal">
      {label}
    </Label>
    <Input
      id={id}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      className="h-8 w-40 font-mono text-xs"
    />
  </div>
);

const typeLabel = (types, id) => {
  const type = types.find((it) => it.id === id);
  return type ? t(type.label) : id;
};

// The scope a span layer records, from the key this UI groups by.
const SCOPE_NAMES = { sentence: 'Sentence', word: 'Word', morpheme: 'Morpheme' };

// What goes out as the same item type in the same writing system, among `rows`
// ({name, type, lang}, `type` as shown). FLEx keeps one value per (type,
// writing system), so the second one imported replaces the first: a real
// loss, and a silent one.
const ClashNotices = ({ rows }) => {
  const byTag = new Map();
  for (const row of rows) {
    const key = `${row.type}|${row.lang}`;
    if (!byTag.has(key)) byTag.set(key, []);
    byTag.get(key).push(row);
  }
  return [...byTag]
    .filter(([, same]) => same.length > 1)
    .map(([key, same]) => (
      <Notice key={key} tone="warning" className="p-2 text-xs">
        <span>
          {tx(
            '{fields} both go out as {type} in <code>{lang}</code>. FLEx keeps one value per writing system. Give one of them its own tag.',
            {
              fields: listOf(same.map((row) => row.name)),
              type: same[0].type,
              lang: same[0].lang,
              code: (x) => <code>{x}</code>,
            },
          )}
        </span>
      </Notice>
    ));
};

const FieldMapGroup = ({
  scope,
  title,
  fields,
  map,
  overrides,
  fieldLangs,
  analysis,
  onChange,
  onLang,
}) => {
  if (!fields.length) return null;
  const langs = { overrides, fieldLangs, analysis };
  return (
    <div className="flex flex-col gap-1.5">
      <Label>{title}</Label>
      {fields.map((f) => (
        <div key={f} className="flex items-center justify-between gap-2">
          <span className="truncate text-sm">{f}</span>
          <div className="flex shrink-0 items-center gap-2">
            <Select
              value={map[f] ?? OMIT}
              onValueChange={(v) => {
                const next = { ...map };
                if (v === OMIT) delete next[f];
                else next[f] = v;
                onChange(next);
              }}
            >
              <SelectTrigger className="h-8 w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ITEM_TYPES[scope].map((it) => (
                  <SelectItem key={it.id} value={it.id}>
                    {t(it.label)}
                  </SelectItem>
                ))}
                <SelectItem value={OMIT}>{t('Don’t export')}</SelectItem>
              </SelectContent>
            </Select>
            <Input
              aria-label={t('Language tag for {name}', { name: f })}
              value={overrides[f] ?? ''}
              // What the field goes out as when the box is empty: what the
              // field itself records, else the one for glosses and
              // translations.
              placeholder={resolveFieldLang(langs, SCOPE_NAMES[scope], f)}
              onChange={(e) => onLang(f, e.target.value)}
              className="h-8 w-16 font-mono text-xs"
            />
          </div>
        </div>
      ))}
      <ClashNotices
        rows={fields
          .filter((f) => map[f]) // the rest are not exported
          .map((f) => ({
            name: f,
            type: typeLabel(ITEM_TYPES[scope], map[f]),
            lang: resolveFieldLang(langs, SCOPE_NAMES[scope], f),
          }))}
      />
    </div>
  );
};

// What a document metadata field goes out as, the FLEx text field it lands in.
const METADATA_TYPES = [
  { id: 'title', label: msg('Title') },
  { id: 'title-abbreviation', label: msg('Abbreviation') },
  { id: 'source', label: msg('Source') },
  { id: 'comment', label: msg('Description') },
];
const AS_COMMENT = '__comment__';

// The tag a mapped metadata field goes out under: its own, else the
// baseline's for a title and the analysis one for the rest.
const metadataLang = (entry, langs) =>
  writingSystemTag(entry.lang) ||
  (entry.type === 'title'
    ? writingSystemTag(langs.baseline) || 'und'
    : writingSystemTag(langs.analysis) || 'en');

const MetadataMapGroup = ({ fields, map, langs, onChange }) => {
  if (!fields.length) return null;
  const set = (field, patch) => {
    const next = { ...map };
    const entry = { ...next[field], ...patch };
    if (!entry.type) delete next[field];
    else {
      if (!entry.lang) delete entry.lang;
      next[field] = entry;
    }
    onChange(next);
  };
  return (
    <div className="flex flex-col gap-1.5">
      <Label>{t('Document metadata')}</Label>
      {fields.map((f) => (
        <div key={f} className="flex items-center justify-between gap-2">
          <span className="truncate text-sm">{f}</span>
          <div className="flex shrink-0 items-center gap-2">
            <Select
              value={map[f]?.type ?? AS_COMMENT}
              onValueChange={(v) => set(f, { type: v === AS_COMMENT ? null : v })}
            >
              <SelectTrigger
                className="h-8 w-56"
                aria-label={t('FLEx field for {name}', { name: f })}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {METADATA_TYPES.map((mt) => (
                  <SelectItem key={mt.id} value={mt.id}>
                    {t(mt.label)}
                  </SelectItem>
                ))}
                <SelectItem value={AS_COMMENT}>{t('Description, with its name')}</SelectItem>
              </SelectContent>
            </Select>
            <Input
              aria-label={t('Language tag for {name}', { name: f })}
              value={map[f]?.lang ?? ''}
              disabled={!map[f]?.type}
              placeholder={
                map[f]?.type === 'title' ? langs.baseline || 'und' : langs.analysis || 'en' // i18n-ignore: language tags
              }
              onChange={(e) => set(f, { lang: e.target.value.trim() })}
              className="h-8 w-16 font-mono text-xs"
            />
          </div>
        </div>
      ))}
      <ClashNotices
        rows={[
          // The document's name is the text's title.
          {
            name: t('Document name'),
            type: typeLabel(METADATA_TYPES, 'title'),
            lang: writingSystemTag(langs.baseline) || 'und',
          },
          ...fields
            // Descriptions of one language are joined into one.
            .filter((f) => map[f]?.type && map[f].type !== 'comment')
            .map((f) => ({
              name: f,
              type: typeLabel(METADATA_TYPES, map[f].type),
              lang: metadataLang(map[f], langs),
            })),
        ]}
      />
    </div>
  );
};

// Step 2 (flextext): language tags + field → FLEx item-type mapping.
// We don't store ISO writing-system codes, so the preset carries them; FLEx
// prompts to map unknown tags at import time, so imperfect tags are fine.
export const FlextextOptions = ({ options, layers, onChange }) => {
  const langs = options.langs || {};
  const fieldMap = options.fieldMap || {};
  const overrides = langs.fieldOverrides || {};
  const setLangs = (patch) => onChange({ ...options, langs: { ...langs, ...patch } });
  const setMap = (scope, map) => onChange({ ...options, fieldMap: { ...fieldMap, [scope]: map } });
  // An empty box is not a tag: it drops the override and the field falls back
  // to the language it records or the analysis one.
  const setFieldLang = (field, value) => {
    const next = { ...overrides };
    if (value.trim() === '') delete next[field];
    else next[field] = value.trim();
    setLangs({ fieldOverrides: next });
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label>{t('Language tags')}</Label>
        <p className="text-xs text-muted-foreground">
          {tx(
            'Writing-system codes FLEx will see (e.g. <code>lez</code>, <code>en</code>). Unknown tags can be remapped in FLEx at import time. A field goes out under the language it records. Set another tag below.',
            { code: (x) => <code>{x}</code> },
          )}
        </p>
        <LangInput
          id="ft-lang-baseline"
          label={t('Baseline text')}
          value={langs.baseline ?? ''}
          placeholder="und" // i18n-ignore: a language tag
          onChange={(v) => setLangs({ baseline: v })}
        />
        {layers.orthographies.map((name) => (
          <LangInput
            key={name}
            id={`ft-lang-orth-${name}`}
            label={t('Orthography: {name}', { name })}
            value={langs.orthographies?.[name] ?? ''}
            placeholder={tc('orthography', 'Not exported')}
            onChange={(v) => setLangs({ orthographies: { ...langs.orthographies, [name]: v } })}
          />
        ))}
        <ClashNotices
          rows={[
            { name: t('Baseline text'), tag: langs.baseline || 'und' },
            ...layers.orthographies.map((name) => ({ name, tag: langs.orthographies?.[name] })),
          ]
            .filter(({ tag }) => tag)
            .map(({ name, tag }) => ({
              name,
              type: t('Word text (txt)'),
              lang: writingSystemTag(tag),
            }))}
        />
        <LangInput
          id="ft-lang-analysis"
          label={t('Glosses and translations')}
          value={langs.analysis ?? ''}
          placeholder="en" // i18n-ignore: a language tag
          onChange={(v) => setLangs({ analysis: v })}
        />
      </div>

      <FieldMapGroup
        scope="sentence"
        title={t('Sentence fields')}
        fields={layers.sentFields}
        map={fieldMap.sentence || {}}
        overrides={overrides}
        fieldLangs={layers.fieldLangs}
        analysis={langs.analysis}
        onChange={(m) => setMap('sentence', m)}
        onLang={setFieldLang}
      />
      <FieldMapGroup
        scope="word"
        title={t('Word fields')}
        fields={layers.wordFields}
        map={fieldMap.word || {}}
        overrides={overrides}
        fieldLangs={layers.fieldLangs}
        analysis={langs.analysis}
        onChange={(m) => setMap('word', m)}
        onLang={setFieldLang}
      />
      <FieldMapGroup
        scope="morpheme"
        title={t('Morpheme fields')}
        fields={layers.morphFields}
        map={fieldMap.morpheme || {}}
        overrides={overrides}
        fieldLangs={layers.fieldLangs}
        analysis={langs.analysis}
        onChange={(m) => setMap('morpheme', m)}
        onLang={setFieldLang}
      />

      <MetadataMapGroup
        fields={layers.documentMetadata || []}
        map={options.metadataMap || {}}
        langs={langs}
        onChange={(m) => onChange({ ...options, metadataMap: m })}
      />

      <div className="flex flex-col gap-3 border-t pt-3">
        <label className="flex cursor-pointer items-center justify-between gap-2 text-sm">
          <span>
            <span className="font-medium">{t('Include the lexicon (.lift)')}</span>
            <span className="block text-xs text-muted-foreground">
              {t(
                'The project’s vocabularies as a LIFT file, FLEx’s lexicon format. A .flextext on its own cannot carry one.',
              )}
            </span>
          </span>
          <Switch
            checked={options.lexicon !== false}
            onCheckedChange={(v) => onChange({ ...options, lexicon: v })}
          />
        </label>
        <label className="flex cursor-pointer items-center justify-between gap-2 text-sm">
          <span>{t('Citation forms from linked lexicon entries')}</span>
          <Switch
            checked={options.citationForms !== false}
            onCheckedChange={(v) => onChange({ ...options, citationForms: v })}
          />
        </label>
      </div>
    </div>
  );
};
