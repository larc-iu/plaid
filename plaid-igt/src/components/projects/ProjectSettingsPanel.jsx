import { useSearchParams } from 'react-router-dom';
import { ProjectSettingsLayout } from '@ui/components/shared/ProjectSettingsLayout.jsx';
import { ProjectAccessSettings } from '@ui/components/shared/ProjectAccessSettings.jsx';
import { ServicesSettings } from './settings/ServicesSettings';
import { GeneralSettings } from './settings/GeneralSettings.jsx';
import { OrthographyVocabSettings } from './settings/OrthographyVocabSettings.jsx';
import { AnnotationSettings } from './settings/AnnotationSettings.jsx';
import { ROLE_OPTIONS } from '@/domain/roleGrants.js';
import { t, msg } from '@ui/lib/i18n.js';

// The Annotation section, which a link from the Models page opens on a
// translation field's language picker (?language=<field name>).
const AnnotationSection = ({ project, projectId, client, onProjectUpdate }) => {
  const [params] = useSearchParams();
  return (
    <AnnotationSettings
      project={project}
      projectId={projectId}
      client={client}
      onProjectUpdate={onProjectUpdate}
      focusLanguage={params.get('language')}
    />
  );
};

// What the project is, then what it annotates with, then who may touch it: the
// order every app lists its settings in. Access holds the members and the API
// tokens, two answers to one question. A section shows the page's `project`
// and calls `onProjectUpdate` after a save and after a refused one, which
// reads the page's project again, so every section shows the same project.
// Services is plaid-ui's own screen and reads the project for itself.
const SECTIONS = [
  {
    value: 'general',
    label: msg('General'),
    body: ({ project, projectId, client, onProjectUpdate }) => (
      <GeneralSettings
        project={project}
        projectId={projectId}
        client={client}
        onProjectUpdate={onProjectUpdate}
      />
    ),
  },
  {
    value: 'text-and-vocab',
    label: msg('Text and vocab'),
    body: ({ project, projectId, client, onProjectUpdate }) => (
      <OrthographyVocabSettings
        project={project}
        projectId={projectId}
        client={client}
        onProjectUpdate={onProjectUpdate}
      />
    ),
  },
  {
    value: 'annotation',
    label: msg('Annotation'),
    body: (props) => <AnnotationSection {...props} />,
  },
  {
    value: 'access',
    label: msg('Access'),
    body: ({ onProjectUpdate }) => (
      <ProjectAccessSettings
        roleOptions={ROLE_OPTIONS}
        profileHref="/profile"
        onProjectUpdate={onProjectUpdate}
      />
    ),
  },
  {
    value: 'services',
    label: msg('Services'),
    body: ({ projectId, client }) => <ServicesSettings projectId={projectId} client={client} />,
  },
];

// The Settings tab's body: project administration in the shared settings
// layout, the same one plaid-ud and plaid-umr draw. Route-backed by the caller:
// the active section follows /general, /text-and-vocab, /annotation, /access,
// /services, so deep links and the browser back button keep working, and each
// section in the list is a link to its path.
export const ProjectSettingsPanel = ({ project, projectId, client, section, onProjectUpdate }) => {
  const sections = SECTIONS.map((s) => ({ ...s, label: t(s.label) }));
  return (
    <ProjectSettingsLayout
      sections={sections}
      active={sections.find((s) => s.value === section) ?? sections[0]}
      href={(value) => `/projects/${projectId}/${value}`}
      bodyProps={{ project, projectId, client, onProjectUpdate }}
    />
  );
};
