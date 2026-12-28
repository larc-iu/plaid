import { useCallback, useEffect, useState } from 'react';
import { Button } from '@ui/components/ui/button';
import { Badge } from '@ui/components/ui/badge';
import { DataTable } from '@ui/components/shared/data-table';
import { formatNumber } from '@ui/lib/formatNumber.js';
import { timeAgo, fullTimestamp } from '@ui/lib/formatTime.js';
import { ownerOf } from '@ui/domain/appOwners.js';
import { notifySuccess, notifyError, humanizeError } from '@/utils/feedback';
import { findBaselineTextLayer, readInitialized } from '../../domain/igtConfig';
import { compareNames, textIncludes } from '@ui/domain/collation.js';
import { ProjectLink } from './ProjectLink';
import { projectRole } from '@larc-iu/plaid-client';
import { byteSize } from '@ui/lib/byteSize.js';
import { t, tm } from '@ui/lib/i18n.js';

// Every project on the server, including the ones this admin has no role in.
// An admin's project list already returns all of them; what is missing
// everywhere else is who is on each, which app owns it, and whether anyone has
// touched it lately.

// Which app owns the project. This one knows its own for certain, from its own
// config module; every other app is `ownerOf` in the shared package. A second
// copy of that table here is how two apps start disagreeing about what a
// project is, and how a fourth app is forgotten. Where its name leads is
// `projectTarget`, which every project link in the admin area shares.
const shapeOf = (project) => {
  if (readInitialized(project.config)) return 'IGT';
  const owner = ownerOf(project);
  if (owner) return owner.shape;
  return findBaselineTextLayer(project.textLayers || []) ? t('Other app') : t('Not set up');
};

const memberCount = (p) =>
  new Set([...(p.readers || []), ...(p.writers || []), ...(p.maintainers || [])]).size;

export const AdminProjects = ({ client, currentUser }) => {
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // documentCount and lastModified come back on the project itself, so
      // nothing else has to be asked per row. An admin's project list is every
      // project on the server.
      setProjects((await client.projects.list()) || []);
    } catch (err) {
      console.error('Error loading projects:', err);
      notifyError(humanizeError(err), t('Failed to load the projects'));
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    load();
  }, [load]);

  const joinAsMaintainer = async (project) => {
    try {
      await client.projects.addMaintainer(project.id, currentUser.id);
      notifySuccess(t('You are a maintainer of {project}', { project: project.name }));
      await load();
    } catch (err) {
      notifyError(humanizeError(err), t('Failed to add you to the project'));
    }
  };

  // Explicit membership, not what an admin may do: the offer below is "add me
  // to this project", and every project on this screen is one an admin reaches.
  const isMember = (p) => projectRole(p, currentUser?.id) !== null;

  const columns = [
    {
      key: 'name',
      label: t('Name'),
      sort: (p) => p.name,
      compare: compareNames,
      // A project's name is its way in, and it leads to the app that owns it.
      render: (p) => <ProjectLink project={p} className="font-medium hover:underline" />,
    },
    {
      key: 'shape',
      label: t('Shape'),
      sort: (p) => shapeOf(p),
      render: (p) => {
        const shape = shapeOf(p);
        return <Badge variant={shape === 'IGT' ? 'secondary' : 'outline'}>{shape}</Badge>;
      },
    },
    {
      key: 'members',
      label: t('People'),
      sort: memberCount,
      align: 'right',
      className: 'tabular-nums',
      render: memberCount,
    },
    {
      key: 'documents',
      label: t('Documents'),
      sort: (p) => p.documentCount ?? null,
      align: 'right',
      className: 'tabular-nums',
      render: (p) => (p.documentCount == null ? '' : formatNumber(p.documentCount)),
    },
    {
      key: 'files',
      label: t('Files'),
      sort: (p) => p.fileUsage?.usedBytes ?? null,
      align: 'right',
      className: 'whitespace-nowrap tabular-nums',
      render: ({ fileUsage: u }) => {
        if (!u) return '';
        const used = byteSize(u.usedBytes);
        return u.maxBytes == null
          ? tm(used)
          : t('{used} of {max}', { used, max: byteSize(u.maxBytes) });
      },
    },
    {
      key: 'updated',
      label: t('Last document change'),
      sort: (p) => (p.lastModified ? new Date(p.lastModified).getTime() : null),
      className: 'text-muted-foreground',
      render: (p) => (
        <span title={fullTimestamp(p.lastModified)}>
          {p.lastModified ? timeAgo(p.lastModified) : t('Never')}
        </span>
      ),
    },
    {
      key: 'actions',
      label: '',
      headerClassName: 'w-24',
      align: 'right',
      render: (p) =>
        isMember(p) ? null : (
          <Button size="sm" variant="ghost" onClick={() => joinAsMaintainer(p)}>
            {t('Join')}
          </Button>
        ),
    },
  ];

  return (
    <DataTable
      rows={projects}
      columns={columns}
      rowKey={(p) => p.id}
      id="admin-projects"
      defaultSort={{ key: 'updated', dir: 'desc' }}
      search={{
        placeholder: t('Search projects…'),
        match: (p, q) => textIncludes(p.name, q),
      }}
      countLabel={(v) => t('{total} {n, plural, one {project} other {projects}}', v)}
      empty={t('No projects.')}
      noMatch={t('No projects match.')}
      loading={loading}
    />
  );
};
