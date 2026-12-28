// What a plan asks for after its last request, decided once for the app's
// sender (runProjectImport.js) and the converter's reading of a plan:
// whether the import is recorded, and the rules put in force (`rulesAfter`,
// PLAN-SHAPE.md) over a server given as calls (clientRules in
// domain/igtConstraints.js gives a client's). Relative imports only: the
// converter runs this from plain node.

import { declareIgtRulesWith } from '../domain/igtLayerRules.js';
import { notInForceText } from '../domain/refusedValues.js';
import { humanizeError } from '../../ui/lib/errors.js';
import { message } from '../../messages.js';
import { otherRulesInForce } from './native/otherLayers.js';

/**
 * Whether the import of `structure`, sent as `parts` (splitForIngest), is
 * recorded: whenever anything is to be done after the first request, a
 * later request, rules to put in force, recordings or project files to send.
 */
export const isRecorded = (structure, parts) =>
  parts.length > 1 ||
  !!(structure.rulesAfter?.igt || structure.rulesAfter?.other?.length) ||
  !!structure.media?.length ||
  !!structure.files?.length;

/** The warning for IGT's rules the server refused to put in force with `err`, for `me`. */
const rulesNotSetNote = (err, me) =>
  message('The annotation rules were not set: {reason}', {
    reason: humanizeError(err, undefined, { me }),
  });

/**
 * Put in force the rules `rulesAfter` names: other apps' rules on the layers
 * the plan made, each where the data allows, then IGT's own on the project
 * as `readProject()` reads it now, repairing or not as the plan says.
 * `server` is `{ensure, refusedValues, doubles}` (declareIgtRulesWith).
 * Answers the warnings: each rule left out, or a failure to declare. Throws
 * only an error `passThrough` names: the documents are written whatever the
 * rules do. `me` is the person a refusal is worded for (humanizeError).
 */
export async function rulesAfterInForce(
  server,
  rulesAfter,
  readProject,
  { passThrough = () => false, me = null } = {},
) {
  const warnings = [];
  if (rulesAfter?.other?.length) {
    await otherRulesInForce(
      (wanted) => server.ensure(wanted, { repair: true }),
      rulesAfter.other,
      new Map(),
      warnings,
      passThrough,
      me,
    );
  }
  if (rulesAfter?.igt) {
    try {
      const { notInForce } = await declareIgtRulesWith(server, await readProject(), {
        repair: !!rulesAfter.igt.repair,
      });
      warnings.push(...notInForce.map((f) => notInForceText([f])));
    } catch (err) {
      if (passThrough(err)) throw err;
      warnings.push(rulesNotSetNote(err, me));
    }
  }
  return warnings;
}
