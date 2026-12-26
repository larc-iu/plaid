import { t } from '@ui/lib/i18n.js';
import { countOf } from '@ui/lib/plural.js';
import { isChangedElsewhere, isUnknownOutcome } from '@ui/lib/errors.js';
import { notifySuccess } from '@/utils/feedback';
import { itemLabel, mergeMorphType, planMergeRefs } from '@/domain/vocabDictionary';
import { metadataUpdates } from '@/domain/metadataPatch';
import { readVocabulary } from '@/domain/vocabCache';
import { planMerge, applyMerge } from './bulkRunner.js';
import { useRun } from './bulkShared.js';

/**
 * Merging lexicon entries, for the two places that do it: Bulk Edit's Merge
 * panel and the Entries screen's Merge dialog. `chosen` is the ids of the
 * entries to merge, `survivor` the one of them kept (or null), and `items`,
 * `fields` and `numbers` the vocabulary's as the caller shows them. `inputs`
 * is useRun's: all the preview is made from, as one string.
 *
 * `ready()` resolves once the caller's own entry writes have landed (and, for
 * a list that can be old, once it has been read again), and
 * `linked()` to whether a project this person can read links the vocabulary:
 * core refuses the link query when none does, and then there is no link here
 * to count.
 *
 * `onMerged(entries, survivorId)` gets the vocabulary's entries as the merge
 * leaves them. `onReread(entries)` gets them read again after a merge that was
 * refused because one of them changed or went, or whose answer never came.
 */
export const useMergeEntries = ({
  client,
  vocabId,
  items,
  fields,
  numbers,
  chosen,
  survivor,
  canMerge,
  inputs,
  ready = async () => {},
  linked = async () => true,
  onMerged,
  onReread,
}) => {
  const r = useRun(inputs);
  const losers = chosen.filter((id) => id !== survivor);
  // What type the survivor ends with (Luke 2026-11-01): an untyped survivor
  // takes the one type its losers go by, else the losers' morphemes go by
  // the survivor's.
  const typing =
    items && survivor && losers.length ? mergeMorphType(items, survivor, losers) : null;

  const count = async () =>
    (await linked())
      ? planMerge(client, vocabId, losers, survivor)
      : { links: 0, docs: 0, duplicates: 0 };

  // Resolves to whether there is a preview to show.
  const preview = async () => {
    if (!canMerge || !survivor || losers.length === 0) return false;
    const plan = await r.run(
      'Preview',
      async () => {
        await ready();
        return count();
      },
      { reset: true },
    );
    if (!plan) return false;
    r.setPlan(plan);
    return true;
  };

  const apply = async () => {
    if (!canMerge || !survivor || losers.length === 0) return;
    // Written out, as the History entry and the toast carry it: "dog 1".
    const survivorName = itemLabel(
      items.find((it) => it.id === survivor),
      numbers,
    );
    let now = null;
    let reread = false;
    const res = await r.run('Apply', async () => {
      await ready();
      // The vocabulary's own references to the losers (senses, reference
      // fields) follow the links to the survivor. They are planned against
      // the entries read now, so a reference made since this list was drawn
      // follows too. planMergeRefs returns the whole map each entry ends up
      // with. The write is the patch against what it carries, so a
      // vocabulary with a thousand references to a merged entry repoints
      // them in one request.
      now = (await readVocabulary(client, vocabId)).items || [];
      const refPlans = planMergeRefs(now, fields, survivor, losers);
      const refUpdates = metadataUpdates(refPlans, new Map(now.map((it) => [it.id, it.metadata])));
      // The links this person can see, counted again now: the merge moves
      // the ones in projects they cannot open as well, and the toast says
      // how many of those there were.
      const seen = await count();
      try {
        const out = await applyMerge(
          client,
          { refUpdates },
          {
            survivorId: survivor,
            loserIds: losers,
            // i18n-ignore: an audit label, stored on the server
            label: `Merge ${countOf(losers.length, 'lexicon entry')} into “${survivorName}”`,
          },
        );
        return { ...out, refPlans, seen };
      } catch (err) {
        reread = isChangedElsewhere(err) || isUnknownOutcome(err);
        throw err;
      }
    });
    if (!res) {
      if (!reread) return;
      try {
        const fresh = (await readVocabulary(client, vocabId)).items || [];
        r.setPlan(null);
        onReread(fresh);
      } catch (err) {
        console.error('Load vocabulary failed:', err);
      }
      return;
    }
    // The links moved that this person could not count: every link moved,
    // less the ones counted that were moved rather than dropped as
    // duplicates.
    const hidden = Math.max(0, res.linksMoved - (res.seen.links - res.seen.duplicates));
    const said = [
      t('{n, plural, one {# entry} other {# entries}} merged.', { n: res.entriesRemoved }),
      hidden
        ? t(
            '{n, plural, one {# link} other {# links}} moved to “{name}”, {hidden} of them in projects you cannot open.',
            { n: res.linksMoved, name: survivorName, hidden },
          )
        : t('{n, plural, one {# link} other {# links}} moved to “{name}”.', {
            n: res.linksMoved,
            name: survivorName,
          }),
    ];
    if (res.duplicatesRemoved)
      said.push(
        t('{n, plural, one {# duplicate link} other {# duplicate links}} removed.', {
          n: res.duplicatesRemoved,
        }),
      );
    if (res.entriesRepointed)
      said.push(
        t('{n, plural, one {# entry now points} other {# entries now point}} at it.', {
          n: res.entriesRepointed,
        }),
      );
    notifySuccess(said.join(' '), t('Merged'));
    // The maps the plan ends at, for the list on screen. The WRITE was the
    // patch against what each entry carried.
    const patched = new Map(res.refPlans.map((p) => [p.id, p.metadata]));
    r.setPlan(null);
    onMerged(
      now
        .filter((it) => !losers.includes(it.id))
        .map((it) => (patched.has(it.id) ? { ...it, metadata: patched.get(it.id) } : it)),
      survivor,
    );
  };

  return { r, losers, typing, preview, apply };
};
