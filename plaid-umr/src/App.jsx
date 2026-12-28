import { HashRouter, Routes, Route, Navigate, useParams } from 'react-router-dom';
import { lazyNamed } from '@ui/lib/lazyNamed.js';
import { Suspended } from '@ui/components/shared/Suspended.jsx';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { Layout } from './components/Layout';
import { createProtectedRoute } from '@ui/components/shared/ProtectedRoute.jsx';
import { LoginForm } from '@ui/components/auth/LoginForm.jsx';
import { RedeemInvite } from '@ui/components/auth/RedeemInvite.jsx';
import { UserProfile } from '@ui/components/auth/UserProfile.jsx';
import { keys, KEY_GROUPS } from './lib/keymap.js';
import { ProjectList } from './components/projects/ProjectList';
import { DocumentList } from './components/documents/DocumentList';
import { AnnotationEditor } from './components/editor/AnnotationEditor.jsx';
import { DocumentEditorShell } from './components/editor/DocumentEditorShell.jsx';
import { DocumentDetailsPage } from '@ui/components/shared/DocumentDetailsPage.jsx';
import { UMR_COPY_CHOICES } from './components/editor/copyChoices.js';
import { ProjectTabs } from './components/projects/ProjectTabs.jsx';
import { UMR_ASSISTANT } from './components/assistant/adapter.js';
import { buildAnchorIndex } from './domain/commentAnchors.js';
import { t } from '@ui/lib/i18n.js';
import './App.css';

// Screens a session opens rarely download when first opened. The editor and
// the two lists stay eager, being where a session starts and spends its time.
const ProjectImportExport = lazyNamed(
  () => import('./components/projects/ProjectImportExport.jsx'),
  'ProjectImportExport',
);
const ProjectSettings = lazyNamed(
  () => import('./components/projects/ProjectSettings.jsx'),
  'ProjectSettings',
);
const ProjectGuidelinesPage = lazyNamed(
  () => import('@ui/components/shared/ProjectGuidelinesPage.jsx'),
  'ProjectGuidelinesPage',
);
const ProjectFilesPage = lazyNamed(
  () => import('@ui/components/shared/ProjectFilesPage.jsx'),
  'ProjectFilesPage',
);
const ProjectAssistantPage = lazyNamed(
  () => import('@ui/components/shared/ProjectAssistantPage.jsx'),
  'ProjectAssistantPage',
);
const ProjectActivity = lazyNamed(
  () => import('@ui/components/shared/ProjectActivityPage.jsx'),
  'ProjectActivityPage',
);
const ProjectValidation = lazyNamed(
  () => import('./components/validate/ProjectValidation.jsx'),
  'ProjectValidation',
);
const DocumentComments = lazyNamed(
  () => import('@ui/components/shared/DocumentCommentsPage.jsx'),
  'DocumentCommentsPage',
);
const ProjectConfiguration = lazyNamed(
  () => import('./components/projects/ProjectConfiguration.jsx'),
  'ProjectConfiguration',
);
const KeyboardSettings = lazyNamed(
  () => import('@ui/components/shared/KeyboardSettings.jsx'),
  'KeyboardSettings',
);
const ExportEditor = lazyNamed(
  () => import('./components/editor/ExportEditor.jsx'),
  'ExportEditor',
);
const CompareEditor = lazyNamed(
  () => import('./components/editor/CompareEditor.jsx'),
  'CompareEditor',
);

// Bound at module scope: App renders the AuthProvider, so there is no auth
// state above it to read.
const ProtectedRoute = createProtectedRoute(useAuth, { loginPath: '/login' });

// The Settings tab's sections (ProjectSettings.jsx's SECTIONS). Every path
// renders the same view, and the active section follows the path.
const settingsPaths = ['management', 'customization', 'services', 'general'];

// A typed or shared `/settings` link opens the Settings tab's first section.
const SettingsLink = () => {
  const { projectId } = useParams();
  return <Navigate to={`/projects/${projectId}/general`} replace />;
};

function App() {
  return (
    <HashRouter>
      <AuthProvider>
        <Routes>
          <Route
            path="/login"
            element={
              <LoginForm
                tagline={t('Uniform Meaning Representation editor')}
                homePath="/projects"
              />
            }
          />
          {/* Unauthenticated by necessity: whoever follows an invite link has
              no account yet. The code rides in the hash fragment, so it never
              reaches the server as part of a URL. */}
          <Route
            path="/invite/:code"
            element={
              <RedeemInvite
                loginPath="/login"
                homePath="/projects"
                projectPath={(id) => `/projects/${id}/documents`}
              />
            }
          />

          <Route
            path="/"
            element={
              <ProtectedRoute>
                <Layout />
              </ProtectedRoute>
            }
          >
            <Route index element={<Navigate to="/projects" replace />} />
            <Route
              path="profile"
              element={
                <UserProfile>
                  <Suspended>
                    <KeyboardSettings keymap={keys} groups={KEY_GROUPS} />
                  </Suspended>
                </UserProfile>
              }
            />
            <Route path="projects" element={<ProjectList />} />
            <Route path="projects/:projectId/documents" element={<DocumentList />} />
            <Route
              path="projects/:projectId/validate"
              element={
                <Suspended>
                  <ProjectValidation />
                </Suspended>
              }
            />
            <Route
              path="projects/:projectId/guidelines"
              element={
                <Suspended>
                  <ProjectGuidelinesPage tabs={ProjectTabs} />
                </Suspended>
              }
            />

            {/* The project's files. Anyone who can open the project downloads
                them, and the rest is gated inside the tab and by the server. */}
            <Route
              path="projects/:projectId/files"
              element={
                <Suspended>
                  <ProjectFilesPage tabs={ProjectTabs} />
                </Suspended>
              }
            />
            {/* The Assistant tab is hidden while no assistant is online, but
                the ROUTE always works: a link to a past conversation opens
                whether or not one is running. */}
            <Route
              path="projects/:projectId/assistant"
              element={
                <Suspended>
                  <ProjectAssistantPage tabs={ProjectTabs} adapter={UMR_ASSISTANT} />
                </Suspended>
              }
            />
            <Route
              path="projects/:projectId/activity"
              element={
                <Suspended>
                  <ProjectActivity tabs={ProjectTabs} />
                </Suspended>
              }
            />
            <Route
              path="projects/:projectId/import-export"
              element={
                <Suspended>
                  <ProjectImportExport />
                </Suspended>
              }
            />
            {settingsPaths.map((p) => (
              <Route
                key={p}
                path={`projects/:projectId/${p}`}
                element={
                  <Suspended>
                    <ProjectSettings />
                  </Suspended>
                }
              />
            ))}
            <Route path="projects/:projectId/settings" element={<SettingsLink />} />
            {/* UMR's layer setup, where every "Set it up" link points. */}
            <Route
              path="projects/:projectId/configuration"
              element={
                <Suspended>
                  <ProjectConfiguration />
                </Suspended>
              }
            />

            {/* The document tabs are CHILDREN of one shell route, so the shell
                stays mounted across tab switches and the document loads once. */}
            <Route
              path="projects/:projectId/documents/:documentId"
              element={<DocumentEditorShell />}
            >
              {/* A link to the document with no tab, such as a hand-trimmed
                  URL, opens the work surface rather than an empty body. */}
              <Route index element={<Navigate to="annotate" replace />} />
              <Route path="annotate" element={<AnnotationEditor />} />
              <Route
                path="details"
                element={<DocumentDetailsPage copyChoices={UMR_COPY_CHOICES} />}
              />
              <Route
                path="comments"
                element={
                  <Suspended>
                    <DocumentComments buildAnchors={buildAnchorIndex} />
                  </Suspended>
                }
              />
              <Route
                path="export"
                element={
                  <Suspended>
                    <ExportEditor />
                  </Suspended>
                }
              />
              <Route
                path="compare"
                element={
                  <Suspended>
                    <CompareEditor />
                  </Suspended>
                }
              />
            </Route>
          </Route>

          {/* An address that matches nothing goes to the project list, which
              sends a signed-out visitor on to the login page itself. Going
              straight to login tells someone already signed in that they are
              not. */}
          <Route path="*" element={<Navigate to="/projects" replace />} />
        </Routes>
      </AuthProvider>
    </HashRouter>
  );
}

export default App;
