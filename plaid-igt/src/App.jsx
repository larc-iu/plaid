import { HashRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { createProtectedRoute } from '@ui/components/shared/ProtectedRoute.jsx';
import { LoginForm } from '@ui/components/auth/LoginForm.jsx';
import { RedeemInvite } from '@ui/components/auth/RedeemInvite.jsx';
import { ProjectList } from './components/projects/ProjectList';
import { ProjectDetail } from './components/projects/ProjectDetail';
import { NewProjectChooser } from './components/projects/NewProjectChooser';
import { StrictModeProvider } from './components/documents/contexts/StrictModeContext.jsx';
import { DocumentDetail } from './components/documents/DocumentDetail';
import { AppLayout } from './components/layout/AppLayout';
import { ConfirmProvider } from '@ui/components/shared/ConfirmProvider';
import { Suspended } from '@ui/components/shared/Suspended';
import { lazyNamed } from '@ui/lib/lazyNamed';
import { keys, KEY_GROUPS } from './lib/keymap.js';
import { t } from '@ui/lib/i18n.js';

// Screens most visits never open ride in their own chunks: the import wizards
// (and the parsers behind them), the lexicon area, the admin area, the setup
// wizard, and the profile. Everything on the way to a document loads at once.
const ProjectSetup = lazyNamed(() => import('./components/projects/ProjectSetup'), 'ProjectSetup');
const ImportFlexProject = lazyNamed(
  () => import('./components/projects/ImportFlexProject'),
  'ImportFlexProject',
);
const ImportNativeProject = lazyNamed(
  () => import('./components/projects/ImportNativeProject'),
  'ImportNativeProject',
);
const ImportCldfProject = lazyNamed(
  () => import('./components/projects/ImportCldfProject'),
  'ImportCldfProject',
);
const ImportElanProject = lazyNamed(
  () => import('./components/projects/ImportElanProject'),
  'ImportElanProject',
);
const ImportElanDocuments = lazyNamed(
  () => import('./components/projects/ImportElanDocuments'),
  'ImportElanDocuments',
);
const ImportElanNewProject = lazyNamed(
  () => import('./components/projects/ImportElanNewProject'),
  'ImportElanNewProject',
);
const ImportElanWizard = lazyNamed(
  () => import('./components/projects/ImportElanWizard'),
  'ImportElanWizard',
);
const UserProfile = lazyNamed(() => import('@ui/components/auth/UserProfile.jsx'), 'UserProfile');
const KeyboardSettings = lazyNamed(
  () => import('@ui/components/shared/KeyboardSettings.jsx'),
  'KeyboardSettings',
);
const AdminView = lazyNamed(() => import('./components/admin/AdminView'), 'AdminView');
const VocabularyList = lazyNamed(
  () => import('./components/vocabularies/VocabularyList'),
  'VocabularyList',
);
const VocabularyDetail = lazyNamed(
  () => import('./components/vocabularies/VocabularyDetail'),
  'VocabularyDetail',
);

// Bound here, at module scope: App is what renders the AuthProvider, so there
// is no auth state above it to read.
const ProtectedRoute = createProtectedRoute(useAuth, { loginPath: '/login' });

function App() {
  return (
    <HashRouter>
      <AuthProvider>
        <ConfirmProvider>
          <Suspended>
            <Routes>
              {/* Public routes */}
              <Route
                path="/login"
                element={
                  <LoginForm tagline={t('Plaid Annotation Interface')} homePath="/projects" />
                }
              />
              {/* Unauthenticated by necessity: whoever follows an invite link
                has no account yet, or has lost the password to the one they
                have. The code rides in the hash fragment, so it never reaches
                the server as part of a URL. */}
              <Route
                path="/invite/:code"
                element={
                  <RedeemInvite
                    loginPath="/login"
                    homePath="/projects"
                    projectPath={(id) => `/projects/${id}`}
                  />
                }
              />

              {/* Protected routes, all inside ONE shell.

                Every one of these used to carry its own
                `<ProtectedRoute><AppLayout>…</AppLayout></ProtectedRoute>`,
                so the shell was re-declared 20-odd times and its survival
                across a navigation was a matter of how React happened to
                reconcile two different elements of the same type. The
                assistant panel lives in the shell now and has to hold a
                conversation while the reader walks from one screen to the
                next, so the shell is declared once, as a layout route, and
                the screens swap inside its Outlet. */}
              <Route
                element={
                  <ProtectedRoute>
                    <AppLayout />
                  </ProtectedRoute>
                }
              >
                <Route path="/" element={<Navigate to="/projects" replace />} />
                <Route path="/projects" element={<ProjectList />} />
                <Route path="/projects/new" element={<NewProjectChooser />} />
                <Route path="/projects/new/blank" element={<ProjectSetup />} />
                <Route
                  path="/projects/import"
                  element={<ImportFlexProject key="fwbackup" format="fwbackup" />}
                />
                <Route
                  path="/projects/import-flextext"
                  element={<ImportFlexProject key="flextext" format="flextext" />}
                />
                <Route path="/projects/import-archive" element={<ImportNativeProject />} />
                <Route path="/projects/import-cldf" element={<ImportCldfProject />} />
                <Route path="/projects/import-elan" element={<ImportElanNewProject />} />
                <Route path="/projects/import-praat-subtitles" element={<ImportElanProject />} />
                <Route path="/projects/:projectId/import-elan" element={<ImportElanWizard />} />
                <Route
                  path="/projects/:projectId/import-praat-subtitles"
                  element={<ImportElanDocuments />}
                />
                <Route path="/projects/:projectId/setup" element={<ProjectSetup />} />
                <Route
                  path="/projects/:projectId/documents/:documentId"
                  element={
                    <StrictModeProvider>
                      <DocumentDetail />
                    </StrictModeProvider>
                  }
                />
                <Route path="/projects/:projectId" element={<ProjectDetail />} />

                {/* Project administration is the Settings tab of ProjectDetail; the
                section suffixes keep each settings section deep-linkable. */}
                <Route path="/projects/:projectId/access" element={<ProjectDetail />} />
                <Route path="/projects/:projectId/services" element={<ProjectDetail />} />
                <Route path="/projects/:projectId/export" element={<ProjectDetail />} />
                <Route path="/projects/:projectId/export/:presetId" element={<ProjectDetail />} />
                {/* A job's page, under the project's Jobs tab. */}
                <Route path="/projects/:projectId/jobs/:jobId" element={<ProjectDetail />} />
                <Route path="/projects/:projectId/general" element={<ProjectDetail />} />
                <Route path="/projects/:projectId/text-and-vocab" element={<ProjectDetail />} />
                <Route path="/projects/:projectId/annotation" element={<ProjectDetail />} />

                <Route path="/vocabularies" element={<VocabularyList />} />
                <Route path="/vocabularies/new" element={<VocabularyDetail />} />
                <Route path="/vocabularies/:vocabularyId" element={<VocabularyDetail />} />

                <Route path="/admin" element={<AdminView />} />
                <Route
                  path="/profile"
                  element={
                    <UserProfile>
                      <KeyboardSettings keymap={keys} groups={KEY_GROUPS} />
                    </UserProfile>
                  }
                />
                {/* Catch all. INSIDE the protected layout on purpose: a route
                  the router does not know is usually a typo, a stale bookmark
                  or a guess at a scheme the app does not use
                  (`/projects/:id/search`, which is `?tab=search`). Sending
                  that to /login showed a signed-in reader a password form and
                  read as "you have been logged out and may have lost your
                  work". From in here a reader keeps their session and lands on
                  Projects, and someone genuinely signed out still gets the
                  login form, from ProtectedRoute. */}
                <Route path="*" element={<Navigate to="/projects" replace />} />
              </Route>
            </Routes>
          </Suspended>
        </ConfirmProvider>
      </AuthProvider>
    </HashRouter>
  );
}

export default App;
