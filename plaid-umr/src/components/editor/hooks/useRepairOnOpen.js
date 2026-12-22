import { useEffect } from 'react';
import { useReconcileOnOpen } from '@ui/hooks/useReconcileOnOpen.js';
import { useDocumentEditor } from '@ui/hooks/useDocumentEditor.js';
import { canEditProject } from '@ui/domain/permissions.js';
import { useAuth } from '../../../contexts/AuthContext.jsx';

// The repair a document gets when it opens (R3b), and the gate a tab holds
// its body behind while it runs: true until it has ended. Annotate and
// Export run it, so the Export tab opened first writes the names the repair
// gives (a sentence IGT moved renumbers its variables), as Annotate shows them.
//
// The repair's writes carry the version it was planned from, since the
// document's client is in strict mode from its first read (`useDocumentClient`).
//
// The shell's tab strip is locked while the repair runs: a tab switch
// mid-repair would leave it writing under a screen that has moved on.
export function useRepairOnOpen() {
  const { liveDoc, asOf, project, setChromeBusy } = useDocumentEditor();
  const { user } = useAuth();
  const reconciling = useReconcileOnOpen({
    doc: liveDoc,
    asOf,
    canWrite: canEditProject(project, user),
  });
  useEffect(() => {
    setChromeBusy?.(reconciling);
    return () => setChromeBusy?.(false);
  }, [reconciling, setChromeBusy]);
  return reconciling;
}
