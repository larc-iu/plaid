import { useEffect, useState } from 'react';
import {
  PLAID_NAMESPACE,
  RESEARCH_KEY,
  TARTAN_KEY,
  readResearchTelemetry,
} from '@larc-iu/plaid-client';
import { useAuth } from '../../contexts/useAuth.js';
import { humanizeError } from '../../lib/errors.js';
import { expectStored, isConfigConflict } from '../../domain/configCells.js';
import { useUnsavedDraft } from '../../hooks/useUnsavedDraft.js';
import { notifySuccess, notifyError } from '../../lib/notify.js';
import { t } from '../../lib/i18n.js';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { DeleteProjectCard } from './DeleteProjectCard.jsx';
import { ProjectTartan } from './ProjectTartan.jsx';
import { showsTartan } from '../../domain/projectTartan.js';

/**
 * A project's General settings, the same page in every app: its name, the
 * language it annotates when the app keeps one, the app's own sections, and
 * the delete card at the foot. Every Save is the default button, disabled
 * until its own section differs from what is stored.
 *
 * Props:
 * - `project`: the loaded project. The caller guards loading and permission.
 * - `onSaved()`: refreshes the caller's copy after any save here. The name
 *   shows in the breadcrumb and the project list, so a rename has to reach
 *   the screens above this one.
 * - `language`: when given, a Language card for one BCP-47 tag on the
 *   project, kept at `config.<namespace>.language` in the app's own half of
 *   the project's config. `saved` is the stored tag as the app reads it ('' for
 *   none), and a Save sets the cell, or removes it when the field is cleared.
 *   `description` is the line under the heading, and `note(savedTag)` an
 *   optional line under the field about what the SAVED tag does.
 * - `children`: the app's own sections, drawn between Language and Delete.
 * The Tartan card, in every app, turns the project's tartan on and off
 * (`config.plaid.tartan`, see domain/projectTartan.js showsTartan).
 * - `research`: when true, a Research card with the project's telemetry
 *   switch (`config.plaid.research.telemetry`, the core manual's "Research
 *   telemetry"), drawn after the app's sections. Only the apps that record
 *   events pass it.
 * - `deleteNote`: what the Delete project confirm says besides the
 *   consequence, about the app's own data (DeleteProjectCard `note`).
 * - `beforeDelete`: an app's own card drawn directly above the delete card
 *   (igt's Copy project).
 */
export const ProjectGeneralPage = ({
  project,
  onSaved,
  language = null,
  research = false,
  deleteNote = null,
  beforeDelete = null,
  children,
}) => {
  const { getClient } = useAuth();

  const [name, setName] = useState(project.name ?? '');
  const [savingName, setSavingName] = useState(false);
  // Follow the stored name whenever it changes (our own rename included), so
  // the field shows what the server has rather than a stale edit.
  useEffect(() => setName(project.name ?? ''), [project.name]);

  const trimmedName = name.trim();
  // Against the stored name trimmed too: an imported name with a trailing space
  // is not a change waiting to be saved.
  const nameChanged = trimmedName !== (project.name ?? '').trim();
  const nameValid = trimmedName.length > 0;
  useUnsavedDraft(nameChanged && nameValid ? 'The name you have typed' : null, null, {
    one: t('The name you have typed is not saved. Leaving loses it.'),
  });

  const handleRename = async (event) => {
    event.preventDefault();
    if (!nameChanged || !nameValid || savingName) return;
    setSavingName(true);
    try {
      await getClient().projects.update(project.id, trimmedName);
      await onSaved?.();
      notifySuccess(t('Project renamed'));
    } catch (err) {
      console.error('Error renaming project:', err);
      notifyError(humanizeError(err, t('Failed to rename the project.')));
    } finally {
      setSavingName(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t('Name')}</CardTitle>
        </CardHeader>
        <CardContent>
          <form className="flex max-w-md items-start gap-2" onSubmit={handleRename}>
            <div className="flex flex-1 flex-col gap-1">
              <Label htmlFor="project-name" className="sr-only">
                {t('Project name')}
              </Label>
              <Input
                id="project-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={savingName}
              />
              {nameChanged && !nameValid && (
                <p className="text-xs text-destructive">{t('Project name cannot be empty')}</p>
              )}
            </div>
            <Button type="submit" disabled={!nameChanged || !nameValid || savingName}>
              {savingName ? t('Saving…') : t('Save')}
            </Button>
          </form>
        </CardContent>
      </Card>

      {language && <LanguageCard project={project} onSaved={onSaved} {...language} />}

      {children}

      {research && <ResearchCard project={project} onSaved={onSaved} />}

      <TartanCard project={project} onSaved={onSaved} />

      {beforeDelete}

      <DeleteProjectCard project={project} note={deleteNote} />
    </div>
  );
};

// One BCP-47 tag on the project itself, not on a layer: it is a fact about the
// project, and readers of it (a parse spot, a frame file) need no layer config.
const LanguageCard = ({ project, onSaved, namespace, saved, description, note }) => {
  const { getClient } = useAuth();
  const [tag, setTag] = useState(saved);
  const [saving, setSaving] = useState(false);
  useEffect(() => setTag(saved), [saved]);

  const changed = tag.trim() !== saved;
  useUnsavedDraft(changed ? 'The language you have typed' : null, null, {
    one: t('The language you have typed is not saved. Leaving loses it.'),
  });

  const handleSave = async (event) => {
    event.preventDefault();
    if (!changed || saving) return;
    setSaving(true);
    try {
      const next = tag.trim();
      const client = getClient();
      const expected = expectStored(project, namespace, 'language');
      if (next)
        await client.projects.setConfig(
          project.id,
          namespace,
          'language',
          next,
          'Change the project language',
          expected,
        );
      else
        await client.projects.deleteConfig(
          project.id,
          namespace,
          'language',
          'Change the project language',
          expected,
        );
      await onSaved?.();
      notifySuccess(t('Language saved'));
    } catch (err) {
      console.error('Failed to save project language:', err);
      notifyError(humanizeError(err, t('Failed to save the language.')));
      // Someone else saved since: show what is stored now.
      if (isConfigConflict(err)) onSaved?.();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('Language')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
        <form className="flex items-end gap-2" onSubmit={handleSave}>
          <Input
            value={tag}
            onChange={(e) => setTag(e.target.value)}
            placeholder={t('Not set')}
            className="w-56"
            spellCheck={false}
            aria-label={t('Project language')}
            dir="ltr"
          />
          <Button type="submit" disabled={!changed || saving}>
            {saving ? t('Saving…') : t('Save')}
          </Button>
        </form>
        {note && <p className="text-sm text-muted-foreground">{note(saved)}</p>}
      </CardContent>
    </Card>
  );
};

// The project's tartan switch, as the research switch below: a checkbox that
// saves on its own, shown at once and put back if the save fails. Off is
// stored as false, and on as true, since absent already means on.
const TartanCard = ({ project, onSaved }) => {
  const { getClient } = useAuth();
  const saved = showsTartan(project);
  const [on, setOn] = useState(saved);
  const [saving, setSaving] = useState(false);
  useEffect(() => setOn(saved), [saved]);

  const toggle = async (next) => {
    setOn(next);
    setSaving(true);
    try {
      await getClient().projects.setConfig(
        project.id,
        PLAID_NAMESPACE,
        TARTAN_KEY,
        next,
        next ? 'Turn on “Project plaid”' : 'Turn off “Project plaid”',
        expectStored(project, PLAID_NAMESPACE, TARTAN_KEY),
      );
      await onSaved?.();
    } catch (err) {
      console.error('Failed to save the project plaid setting:', err);
      setOn(!next);
      notifyError(humanizeError(err, t('Failed to save the project plaid setting.')));
      if (isConfigConflict(err)) onSaved?.();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('Project plaid')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="h-4 w-4 cursor-pointer accent-primary disabled:cursor-not-allowed"
            checked={on}
            disabled={saving}
            onChange={(e) => toggle(e.target.checked)}
          />
          {on && <ProjectTartan project={{ id: project.id }} size={16} className="shrink-0" />}
          {t("Show the project's plaid")}
        </label>
        <p className="text-sm text-muted-foreground">
          {t("Beside the project's name and in the browser tab.")}
        </p>
      </CardContent>
    </Card>
  );
};

// The project's research-telemetry switch. A checkbox that saves on its own,
// shown at once and put back if the save fails. The recorder in this tab is
// told straight away, so the editors in it start or stop at once rather than
// when they next read the project.
const ResearchCard = ({ project, onSaved }) => {
  const { getClient } = useAuth();
  const saved = readResearchTelemetry(project.config);
  const [on, setOn] = useState(saved);
  const [saving, setSaving] = useState(false);
  useEffect(() => setOn(saved), [saved]);

  const toggle = async (next) => {
    setOn(next);
    setSaving(true);
    try {
      const client = getClient();
      await client.projects.setConfig(
        project.id,
        PLAID_NAMESPACE,
        RESEARCH_KEY,
        { telemetry: next },
        next
          ? 'Turn on “Record responses to suggestions”'
          : 'Turn off “Record responses to suggestions”',
        expectStored(project, PLAID_NAMESPACE, RESEARCH_KEY),
      );
      client.events?.setEnabled?.(project.id, next);
      await onSaved?.();
    } catch (err) {
      console.error('Failed to save research telemetry:', err);
      setOn(!next);
      notifyError(humanizeError(err, t('Failed to save the research setting.')));
      if (isConfigConflict(err)) onSaved?.();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('Research')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="h-4 w-4 cursor-pointer accent-primary disabled:cursor-not-allowed"
            checked={on}
            disabled={saving}
            onChange={(e) => toggle(e.target.checked)}
          />
          {t('Record responses to suggestions')}
        </label>
        <p className="text-sm text-muted-foreground">
          {t(
            'Records each suggestion shown to a member, accepted or replaced, and each assistant plan expanded.',
          )}
        </p>
      </CardContent>
    </Card>
  );
};
