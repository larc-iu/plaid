// Moved to plaid-convert/src/igt/export/presets.js, but for the write of a
// project's presets to a server and a new preset's random id, which are the
// app's.
import { uuidv4 } from '../../../plaid-client-js/src/ids.js';
import { statusOf } from '../../../plaid-ui/src/lib/errors.js';
import { IGT_NAMESPACE } from '../domain/igtConfig.js';
import {
  applyExportPresets,
  newPreset as presetOf,
  readExportPresets,
} from '../../../plaid-convert/src/igt/export/presets.js';

export * from '../../../plaid-convert/src/igt/export/presets.js';

/** The package's newPreset, with a new random id unless `id` is given. */
export const newPreset = (format, layers, name, languages, id = uuidv4()) =>
  presetOf(format, layers, name, languages, id);

/**
 * Change a project's preset list by `change(list)`, which returns the list to
 * store. The write expects the list as `project` holds it. When another save
 * came in between, the list is read again and `change` made to it once more,
 * so a preset someone else added or edited meanwhile stays. `change` throws to
 * refuse (a preset it edits was changed or removed meanwhile). Resolves to the
 * project with the list as stored, and the list. `auditMessage` names the write
 * in History and Activity.
 */
export async function updateExportPresets(client, project, change, auditMessage) {
  const attempt = async (p) => {
    const presets = change(readExportPresets(p));
    await client.projects.setConfig(p.id, IGT_NAMESPACE, 'export', { presets }, auditMessage, {
      expected: p.config?.[IGT_NAMESPACE]?.export,
    });
    return { project: applyExportPresets(p, presets), presets };
  };
  try {
    return await attempt(project);
  } catch (err) {
    if (statusOf(err) !== 409) throw err;
    return attempt(await client.projects.get(project.id));
  }
}
