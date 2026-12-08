// The loss lists of the formats that are a recording's times and little
// else: TextGrid, SRT and VTT (./formats/textgrid.js, srt.js, vtt.js). Each
// names what it keeps, and everything else in the catalog is lost to it, so
// a feature added to the catalog is lost to these three until someone says
// otherwise. `bb convert-losses` checks them by reading each export back;
// the fidelity suite's round trips do not run them.

import { FEATURE_KEYS } from './catalog.js';

const UNDECIDED_WHY =
  'Not yet measured: no fixture and no real file read back so far holds it in this format.';

/**
 * A list for format `id`, keeping `kept` (key to `true` or a `changed`
 * entry), leaving the keys in `undecided` undecided, and losing everything
 * else for the reason `why`.
 */
export const timedList = ({ id, name, why, kept, undecided = [] }) => ({
  id,
  name,
  check: 'roundTrip',
  stamps: { projectConfig: [], documentMetadata: [], tokenMetadata: [], itemMetadata: [] },
  features: Object.fromEntries(
    FEATURE_KEYS.map((key) => [
      key,
      kept[key] === true
        ? { carried: true }
        : (kept[key] ??
          (undecided.includes(key)
            ? { carried: false, kind: 'undecided', why: UNDECIDED_WHY }
            : { carried: false, kind: 'inherent', why })),
    ]),
  ),
});
