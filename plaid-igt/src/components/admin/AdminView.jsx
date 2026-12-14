import { Navigate } from 'react-router-dom';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@ui/components/ui/tabs';
import { useAuth } from '../../contexts/AuthContext';
import { useDocumentTitle } from '@ui/hooks/useDocumentTitle.js';
import { useTabParam } from '@ui/hooks/useTabParam.js';
import { AdminUsers } from './AdminUsers';
import { AdminInvites } from './AdminInvites';
import { AdminAnnouncements } from './AdminAnnouncements';
import { AdminActivity } from './AdminActivity';
import { AdminProjects } from './AdminProjects';
import { AdminVocabularies } from './AdminVocabularies';
import { AdminServices } from './AdminServices';
import { AdminModelServer } from './AdminModelServer';
import { AdminJobs } from './AdminJobs';
import { AdminAssistant } from './AdminAssistant';
import { AdminServer } from './AdminServer';
import { AdminLogs } from './AdminLogs';
import { LOG_PARAMS } from './logFilters';
import { TYPE } from '@ui/lib/typeScale.js';
import { cn } from '@ui/lib/utils';
import { t } from '@ui/lib/i18n.js';

// The whole-server view, for whoever runs this instance. Everything a project
// maintainer needs lives on the project; what is here is the part that spans
// projects or sits below them.
const TABS = [
  'users',
  'invites',
  'announcements',
  'activity',
  'projects',
  'vocabularies',
  'services',
  'model-server',
  'jobs',
  'assistant',
  'server',
  'logs',
];

// What one tab has open: Users an account, Assistant a conversation, Logs its
// filters and pages. Moving to another tab leaves it behind, so the tab comes
// back to its list.
const DETAIL_PARAMS = ['user', 'conversation', ...LOG_PARAMS];

export const AdminView = () => {
  const { user, client } = useAuth();
  const [tab, setTab, tabHref] = useTabParam(TABS, 'users', { clears: DETAIL_PARAMS });
  useDocumentTitle(t('Administration'));

  // Not a permission check the server relies on — every endpoint behind this
  // screen is admin-gated on its own. This only keeps a non-admin from
  // landing on a page of 403s.
  if (user && !user.isAdmin) return <Navigate to="/projects" replace />;
  if (!client) return null;

  return (
    // The shell already pads the page and holds it to the list width.
    <div>
      <h1 className={cn('pb-4', TYPE.page)}>{t('Administration')}</h1>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="users" to={tabHref('/admin', 'users')}>
            {t('Users')}
          </TabsTrigger>
          <TabsTrigger value="invites" to={tabHref('/admin', 'invites')}>
            {t('Invites')}
          </TabsTrigger>
          <TabsTrigger value="announcements" to={tabHref('/admin', 'announcements')}>
            {t('Announcements')}
          </TabsTrigger>
          <TabsTrigger value="activity" to={tabHref('/admin', 'activity')}>
            {t('Activity')}
          </TabsTrigger>
          <TabsTrigger value="projects" to={tabHref('/admin', 'projects')}>
            {t('Projects')}
          </TabsTrigger>
          <TabsTrigger value="vocabularies" to={tabHref('/admin', 'vocabularies')}>
            {t('Vocabularies')}
          </TabsTrigger>
          <TabsTrigger value="services" to={tabHref('/admin', 'services')}>
            {t('Services')}
          </TabsTrigger>
          <TabsTrigger value="model-server" to={tabHref('/admin', 'model-server')}>
            {t('Model server')}
          </TabsTrigger>
          <TabsTrigger value="jobs" to={tabHref('/admin', 'jobs')}>
            {t('Jobs')}
          </TabsTrigger>
          <TabsTrigger value="assistant" to={tabHref('/admin', 'assistant')}>
            {t('Assistant')}
          </TabsTrigger>
          <TabsTrigger value="server" to={tabHref('/admin', 'server')}>
            {t('Server')}
          </TabsTrigger>
          <TabsTrigger value="logs" to={tabHref('/admin', 'logs')}>
            {t('Logs')}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="users">
          <AdminUsers client={client} currentUser={user} />
        </TabsContent>
        <TabsContent value="invites">
          <AdminInvites client={client} />
        </TabsContent>
        <TabsContent value="announcements">
          <AdminAnnouncements client={client} currentUser={user} />
        </TabsContent>
        <TabsContent value="activity">
          <AdminActivity client={client} />
        </TabsContent>
        <TabsContent value="projects">
          <AdminProjects client={client} currentUser={user} />
        </TabsContent>
        <TabsContent value="vocabularies">
          <AdminVocabularies client={client} />
        </TabsContent>
        <TabsContent value="services">
          <AdminServices client={client} currentUser={user} />
        </TabsContent>
        <TabsContent value="model-server">
          <AdminModelServer client={client} />
        </TabsContent>
        <TabsContent value="jobs">
          <AdminJobs client={client} />
        </TabsContent>
        <TabsContent value="assistant">
          <AdminAssistant client={client} />
        </TabsContent>
        <TabsContent value="server">
          <AdminServer client={client} />
        </TabsContent>
        <TabsContent value="logs">
          <AdminLogs client={client} />
        </TabsContent>
      </Tabs>
    </div>
  );
};
