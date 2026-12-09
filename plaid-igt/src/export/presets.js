// Moved to plaid-convert/src/igt/export/presets.js, but for the write of a
// project's presets to a server, which is the app's.
import '../../../plaid-ui/src/lib/i18n.js';
import { statusOf } from '../../../plaid-ui/src/lib/errors.js';
import { IGT_NAMESPACE } from '../domain/igtConfig.js';
import {
  applyExportPresets,
  readExportPresets,
} from '../../../plaid-convert/src/igt/export/presets.js';

export * from '../../../plaid-convert/src/igt/export/presets.js';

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
