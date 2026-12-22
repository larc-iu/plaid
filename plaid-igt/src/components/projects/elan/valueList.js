// The download of the Import card: a CSV with a row for each annotation of
// every file, what it becomes or why it is not imported. A reading of the
// outcomes (outcomes.js), one row each, in the words the screen says them
// in, so it says what the drawings and the counts say.

import { KIND, NAMED } from '@/import/elan/settings';
import { isOrthographyKey, orthographyName } from '@/domain/igtConfig';
import { BOM, csvLine } from '@/utils/csv.js';
import { t, tc } from '@ui/lib/i18n.js';
import { becomesLabel } from './becomesLabels.js';
import { clock } from './drawnFile.js';
import {
  fromWordsSentence,
  joinedSentence,
  notImportedSentence,
  valueTip,
} from './importSentences.js';

const sentence = (part) => t('{part}.', { part });

/** What the value of `o` becomes, as its tier's menu says it, with its field's name. */
const destination = (o, setting) => {
  if (!o.to) return '';
  const choice = becomesLabel(setting.becomes);
  if (!NAMED.has(setting.becomes)) return choice;
  const field = isOrthographyKey(o.field) ? orthographyName(o.field) : o.field;
  return t('{choice}: {field}', { choice, field });
};

/**
 * Why the value of `o` is not imported, as its tooltip says it, or how it is
 * changed, as its tier's line says it.
 */
const note = (o, setting, words) => {
  const level = KIND[setting?.becomes]?.needs;
  if (!o.to)
    return o.why === 'sameAsWord'
      ? sentence(notImportedSentence(o.why, 1))
      : valueTip(o.why, level, o.blank, words, o.parentOff);
  if (o.lineTooLong) return sentence(notImportedSentence('tooLong', 1));
  if (o.kept) return sentence(fromWordsSentence(1));
  if (o.unit && o.joined > 1) return sentence(joinedSentence(o.joined, 1, level));
  return '';
};

// The rows written before the page gets its turn.
const ROWS = 4000;
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * The list as the pieces of a file, for a Blob. `outcomes` are those of
 * `files` in order (outcomesOf), `words` the host's (hostWords.js). The page
 * gets its turn between pieces, so a large upload does not hold it up.
 */
export async function valueList(files, outcomes, settings, words) {
  // The same few sentences over and over: each made once.
  const made = new Map();
  const once = (key, make) => {
    if (!made.has(key)) made.set(key, make());
    return made.get(key);
  };
  const parts = [
    BOM +
      csvLine([
        t('File'),
        t('Tier'),
        t('Value'),
        tc('time', 'Start'),
        tc('time', 'End'),
        t('Destination'),
        t('Note'),
      ]),
  ];
  let piece = [];
  let i = 0;
  for (const file of files) {
    for (const tier of file.tiers) {
      for (const a of tier.annotations) {
        const o = outcomes[i];
        i += 1;
        const setting = settings.get(o.key);
        const timed = a.beginMs != null && a.endMs != null;
        piece.push(
          csvLine([
            o.file,
            o.tier,
            o.value,
            timed ? clock(a.beginMs) : '',
            timed ? clock(a.endMs) : '',
            once(JSON.stringify([o.key, o.to, o.field]), () => destination(o, setting)),
            once(
              JSON.stringify([
                o.key,
                o.why,
                o.blank,
                o.parentOff,
                o.lineTooLong,
                !!o.kept,
                o.unit ? o.joined : null,
              ]),
              () => note(o, setting, words),
            ),
          ]),
        );
        if (piece.length < ROWS) continue;
        parts.push(piece.join(''));
        piece = [];
        await turn();
      }
    }
  }
  parts.push(piece.join(''));
  return parts;
}
