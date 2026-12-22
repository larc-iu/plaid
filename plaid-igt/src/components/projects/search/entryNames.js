// The entries of a project's lexicons as a search shows them.

import { readVocabulary } from '@/domain/vocabCache';
import { buildItemNumbers, itemLabel } from '@/domain/vocabDictionary';

/**
 * A map from an entry's id to { id, form, number, vocab, shared, name }.
 * `number` is the dotted one the entry goes by now, `shared` whether another
 * entry of the project is spelled the same, `vocab` the name of its vocabulary
 * when one of those is in another, else null, and `name` all of it as text.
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
      const numbers = buildItemNumbers(vocab.items || []);
      return (vocab.items || []).map((item) => {
        const alike = spelled.get((item.form ?? '').normalize('NFC'));
        const elsewhere = alike.some((id) => id !== vocab.id) ? (vocab.name ?? '') : null;
        const label = itemLabel(item, numbers);
        return [
          String(item.id),
          {
            id: String(item.id),
            form: item.form ?? '',
            number: numbers.get(item.id) ?? '',
            vocab: elsewhere,
            shared: alike.length > 1,
            name: elsewhere ? `${label} (${elsewhere})` : label,
          },
        ];
      });
    }),
  );
}
