import { useEffect, useState } from 'react';
import { ActivityPanel } from '@ui/components/shared/ActivityPanel';
import { documentTarget, projectTarget } from './projectTarget';

// The instance-wide half of the activity view. The roster it passes is the
// account directory, so "no changes in this window" names people who exist
// and have not worked, which the tally alone cannot say. The directory also
// says when each account last made a request, which only an admin reads, for
// both tables' "Last seen". The project list, read once, says where the
// feed's links lead.
export const AdminActivity = ({ client }) => {
  const [roster, setRoster] = useState([]);
  const [lastSeen, setLastSeen] = useState(new Map());
  const [projectsById, setProjectsById] = useState(new Map());

  useEffect(() => {
    let alive = true;
    client.users
      .list()
      .then((all) => {
        if (!alive) return;
        setRoster((all || []).filter((u) => !u.deactivatedAt));
        setLastSeen(new Map((all || []).map((u) => [u.id, u.lastSeenAt ?? null])));
      })
      .catch(() => {});
    client.projects
      .list()
      .then((all) => {
        if (alive) setProjectsById(new Map((all || []).map((p) => [p.id, p])));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [client]);

  return (
    <ActivityPanel
      client={client}
      roster={roster}
      lastSeen={lastSeen}
      projectHref={(project) => projectTarget(projectsById.get(project.id) ?? project)}
      documentHref={(document, project) =>
        documentTarget(document, projectsById.get(project.id) ?? project)
      }
    />
  );
};
