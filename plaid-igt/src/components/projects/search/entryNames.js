// The entries of a project's lexicons as a search shows them.

import { readVocabulary } from '@/domain/vocabCache';
import { itemLabel } from '@/domain/vocabDictionary';
import { lexiconViewOf } from '@/domain/vocabLookup.js';
import { t } from '@ui/lib/i18n.js';

/**
 * A map from an entry's id to { id, form, number, vocab, headword, shared, name }.
 * `number` is the dotted one the entry goes by now, `shared` whether another
 * entry of the project is spelled the same, `vocab` the name of its vocabulary
 * when one of those is in another, else null, `headword` the form it is a sense
 * of when another sense of that spelling and number is under another, else
 * null, and `name` all of it as text.
 */
export async function readEntryNames(client, project) {
  const vocabs = await Promise.all((project.vocabs || []).map((v) => readVocabulary(client, v.id)));
  const spelled = new Map();
  for (const { id, items } of vocabs)
    for (const { form } of items || []) {
      const key = (form ?? '').normalize('NFC');
      if (!spelled.has(key)) spelled.set(key, []);
      spelled.get(key).push(id);
    }
  return new Map(
    vocabs.flatMap((vocab) => {
      const { numbers, tree } = lexiconViewOf(vocab.items);
      const labels = new Map();
      for (const item of vocab.items || []) {
        const label = itemLabel(item, numbers);
        labels.set(label, (labels.get(label) ?? 0) + 1);
      }
      return (vocab.items || []).map((item) => {
        const alike = spelled.get((item.form ?? '').normalize('NFC'));
        const elsewhere = alike.some((id) => id !== vocab.id) ? (vocab.name ?? '') : null;
        const label = itemLabel(item, numbers);
        const root = tree.byId.get(tree.rootOf.get(item.id));
        const headword = labels.get(label) > 1 && root && root !== item ? root.form : null;
        const from = [elsewhere, headword && t('sense of {headword}', { headword })];
        const told = from.filter(Boolean).join(', ');
        return [
          String(item.id),
          {
            id: String(item.id),
            form: item.form ?? '',
            number: numbers.get(item.id) ?? '',
            vocab: elsewhere,
            headword,
            shared: alike.length > 1,
            name: told ? `${label} (${told})` : label,
          },
        ];
      });
    }),
  );
}
