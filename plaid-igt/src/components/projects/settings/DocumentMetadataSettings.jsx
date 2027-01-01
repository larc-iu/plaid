import { useMemo, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { DocumentMetadataManager } from './DocumentMetadataManager.jsx';
import { notifyError } from '@/utils/feedback';
import { isConfigConflict, storedConfig, withStoredConfig } from '@ui/domain/configCells.js';
import { useConfigCell } from '@ui/hooks/useConfigCell.js';
import { PREDEFINED_FIELDS, readDocumentMetadata, IGT_NAMESPACE } from '@/domain/igtConfig';
import { TYPE } from '@ui/lib/typeScale.js';
import { readTagsets } from '@/domain/tagsets';
import { queueStated, tagsetsChangedError } from '@/domain/tagsetsSave';
import { refusedMetadataBySave } from '@/domain/refusedMetadata.js';
import { REFUSED_TITLE, refusedValuesText } from '../../../domain/refusedValues.js';
import { t, tm } from '@ui/lib/i18n.js';

// A save refused because what it read changed elsewhere: the fields, or the
// tagsets it points them at.
const isStale = (error) => isConfigConflict(error) || !!error?.tagsetsChanged;

// What each built-in field switched off in this browser tab was set to, by name
// (`{tagset, inList}`), put back when it is switched on again. Only fields that
// are on are stored.
const offKey = (projectId) => `igt:metadata-switched-off:${projectId}`;
const readSwitchedOff = (projectId) => {
  try {
    return new Map(Object.entries(JSON.parse(sessionStorage.getItem(offKey(projectId)) || '{}')));
  } catch {
    return new Map();
  }
};
const keepSwitchedOff = (projectId, switchedOff) => {
  try {
    sessionStorage.setItem(offKey(projectId), JSON.stringify(Object.fromEntries(switchedOff)));
  } catch {
    // No storage here: the page remembers until it is reloaded.
  }
};

// What DocumentMetadataManager shows, read off a project's config. Null means
// "use the defaults".
const extractMetadata = (project, switchedOff) => {
  const current = readDocumentMetadata(project?.config);
  if (!current || !Array.isArray(current)) return null;
  const enabled = current.map((field) => ({
    name: field.name,
    tagset: field.tagset ?? null,
    inList: field.inList === true,
    enabled: true, // only enabled fields are stored
    isCustom: !(field.name in PREDEFINED_FIELDS),
  }));
  // A predefined field absent from the config is switched off, not gone: keep
  // it in the table so it can be switched back on. (Only enabled fields are
  // stored, so these used to vanish from the table on reload.)
  // With the tagset and the list choice it had when it was switched off, which
  // are stored again if it is switched back on.
  const tagsets = readTagsets(project?.config);
  const tagsetOf = (name) => {
    const tagset = switchedOff.get(name)?.tagset;
    return tagset && tagsets[tagset] ? tagset : null;
  };
  const have = new Set(enabled.map((f) => f.name));
  const disabled = Object.keys(PREDEFINED_FIELDS)
    .filter((name) => !have.has(name))
    .map((name) => ({
      name,
      tagset: tagsetOf(name),
      inList: switchedOff.get(name)?.inList === true,
      enabled: false,
      isCustom: false,
    }));
  return { enabledFields: [...enabled, ...disabled] };
};

// `project` and `tagsetNames` come from AnnotationSettings, which holds the
// live project, so a tagset created in the section above is pickable here
// immediately.
export const DocumentMetadataSettings = ({
  project,
  projectId,
  client,
  tagsetNames = [],
  violations = {},
  onProjectUpdate,
}) => {
  const [hasError, setHasError] = useState(false);

  // Read off the LIVE project rather than fetched once on mount, so the table
  // re-syncs whenever the project changes under it — in particular after the
  // Tagsets section renames a tagset and repoints the fields that used it. A
  // table still holding the old name would write it back on its next save.
  const [switchedOff] = useState(() => readSwitchedOff(projectId));
  const initialData = useMemo(() => extractMetadata(project, switchedOff), [project, switchedOff]);
  // Each write expects the fields this page last read or wrote, so a page
  // opened before another maintainer's save is refused rather than writing
  // over it.
  const metadataCell = useConfigCell(storedConfig(project, IGT_NAMESPACE, 'documentMetadata'));

  // Save changes to the API
  const handleSaveChanges = async (data) => {
    try {
      setHasError(false);

      // Convert to API format (only store enabled fields)
      const enabledFields = data.enabledFields.filter((field) => field.enabled);
      for (const field of data.enabledFields) {
        if (!field.enabled) {
          switchedOff.set(field.name, { tagset: field.tagset ?? null, inList: !!field.inList });
        }
      }
      keepSwitchedOff(projectId, switchedOff);
      const apiConfig = enabledFields.map((field) => ({
        name: field.name,
        // Only stored when set, so a field with no tagset stays a bare {name}.
        ...(field.tagset ? { tagset: field.tagset } : {}),
        // A column of the project's document list (listedDocumentFields).
        ...(field.inList ? { inList: true } : {}),
      }));

      // A closed list over values documents hold that are not in it is not
      // saved: say which.
      const refused = await refusedMetadataBySave(
        client,
        projectId,
        withStoredConfig(project, IGT_NAMESPACE, 'documentMetadata', apiConfig).config,
        project?.config,
      );
      if (refused.length) {
        throw Object.assign(new Error('Values in use are not in the list'), {
          refusedValues: refused,
        });
      }

      // A save that points a field at a tagset states the tagsets this page
      // read, so one changed elsewhere since refuses it.
      const tagsetsRead = storedConfig(project, IGT_NAMESPACE, 'tagsets');
      try {
        await metadataCell.write(async (expected) => {
          await client.withOperation('Change the document metadata fields', () =>
            client.batched((b) => {
              if (apiConfig.some((f) => f.tagset)) {
                queueStated(b.projects, projectId, 'tagsets', tagsetsRead);
              }
              b.projects.setConfig(
                projectId,
                IGT_NAMESPACE,
                'documentMetadata',
                apiConfig,
                undefined,
                { expected },
              );
            }),
          );
          return apiConfig;
        });
      } catch (error) {
        throw await tagsetsChangedError(error, tagsetsRead, async () =>
          storedConfig(await client.projects.get(projectId), IGT_NAMESPACE, 'tagsets'),
        );
      }
      // The Tagsets section reads which fields point at which tagset off the
      // project: its "used by" line and seed button for a tagset used only by
      // a metadata field stayed stale until a reload without this.
      await onProjectUpdate?.();
    } catch (error) {
      console.error('Failed to save document metadata configuration:', error);
      // Someone else saved since: show what is stored now.
      if (isStale(error)) {
        onProjectUpdate?.();
      } else if (!error?.refusedValues) {
        // A refused list wrote nothing, and the table puts the field back.
        setHasError(true);
      }
      throw error;
    }
  };

  // Handle errors
  const handleError = (error) => {
    if (error?.refusedValues) {
      notifyError(tm(refusedValuesText(error.refusedValues)), t(REFUSED_TITLE));
      return;
    }
    if (!isStale(error)) setHasError(true);
    notifyError(error, t('Failed to save the metadata fields'));
  };

  if (hasError) {
    return (
      <div className="rounded-lg border border-destructive/50 bg-destructive/5 p-4">
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 text-destructive" />
          <div>
            <p className="text-sm font-medium text-destructive">
              {t('Failed to load or save the metadata fields')}
            </p>
            <p className="text-sm text-muted-foreground">{t('Refresh the page and try again.')}</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <h2 className={TYPE.card}>{t('Document metadata')}</h2>
      <p className="mb-4 mt-1 text-sm text-muted-foreground">
        {t(
          'Configure the metadata fields available when creating or editing documents in this project.',
        )}
      </p>

      <DocumentMetadataManager
        initialData={initialData}
        onSaveChanges={handleSaveChanges}
        onError={handleError}
        tagsetNames={tagsetNames}
        violations={violations}
        projectId={projectId}
        showTitle={false}
        listChoice
      />
    </div>
  );
};
