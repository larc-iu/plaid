import { useCallback, useEffect, useState, useRef } from 'react';
import { Megaphone } from 'lucide-react';
import { uuidv7 } from '@larc-iu/plaid-client';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { Label } from '@ui/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
} from '@ui/components/ui/dialog';
import { DataTable } from '@ui/components/shared/data-table';
import { Suspended } from '@ui/components/shared/Suspended.jsx';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { timeAgo, fullTimestamp } from '@ui/lib/formatTime.js';
import { lazyNamed } from '@ui/lib/lazyNamed.js';
import { textIncludes } from '@ui/domain/collation.js';
import { notifyError, humanizeError } from '@/utils/feedback';
import { t } from '@ui/lib/i18n.js';
import { createOnce } from '@ui/lib/createOnce.js';
import { useUnsavedDraft, useUnsavedGuard } from '@ui/hooks/useUnsavedDraft.js';

// What the server's admins post to every user: the bell in every app's header
// lists the current ones, and an important one opens in a dialog once per
// user. Every announcement is listed here, expired ones too.
//
// Writes are optimistic: the list changes at once and the server is told
// after. A refused write puts the list back and opens the form again on what
// was typed.

// The rich text editor guidelines use, loaded only when the form opens.
const GuidelineEditor = lazyNamed(
  () => import('@ui/components/guidelines/GuidelineEditor.jsx'),
  'GuidelineEditor',
);

// The fallbacks for a server that does not publish its caps on /info.
const TITLE_MAX = 200;
const BODY_MAX = 20000;

const EMPTY = { title: '', body: '', important: false, expires: '' };

// An instant as a `datetime-local` input holds it, in the reader's own time.
const toLocalInput = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

// What such an input holds, as an instant, or null when it is empty.
const fromLocalInput = (value) => (value ? new Date(value).toISOString() : null);

const isExpired = (a) => !!a.expiresAt && Date.parse(a.expiresAt) <= Date.now();

export const AdminAnnouncements = ({ client, currentUser }) => {
  const confirm = useConfirm();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  // The form: `{ id, draft, original }`, `id` null for a new announcement and
  // `original` the draft it opened with, or null when shut.
  const [form, setForm] = useState(null);
  // The id of the new announcement, kept while its form is open, so a press
  // after an answer that never came does not post a second.
  const newId = useRef(null);
  const typed = !!form && JSON.stringify(form.draft) !== JSON.stringify(form.original);
  useUnsavedDraft(typed ? 'The announcement you have typed' : null, null, {
    one: t('The announcement you have typed is not saved. Leaving loses it.'),
  });
  const guardLeaving = useUnsavedGuard();
  const [caps, setCaps] = useState({ titleMax: TITLE_MAX, bodyMax: BODY_MAX });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows((await client.announcements.list({ includeExpired: true })) || []);
      setLoadFailed(false);
    } catch (err) {
      console.error('Error loading announcements:', err);
      setLoadFailed(true);
      notifyError(humanizeError(err), t('Failed to load the announcements'));
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    let alive = true;
    Promise.resolve()
      .then(() => client.server.limits())
      .then((limits) => {
        if (!alive || !limits) return;
        setCaps({
          titleMax: limits.announcementTitleLength || TITLE_MAX,
          bodyMax: limits.announcementBodyLength || BODY_MAX,
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [client]);

  const setDraft = (patch) => setForm((f) => ({ ...f, draft: { ...f.draft, ...patch } }));

  const save = async () => {
    const { id, draft, original } = form;
    if ([...draft.body].length > caps.bodyMax) {
      notifyError(
        t('At most {n, plural, one {# character} other {# characters}}.', { n: caps.bodyMax }),
        t('Body too long'),
      );
      return;
    }
    // A year of five digits, say, which the box takes.
    if (draft.expires && Number.isNaN(Date.parse(draft.expires))) {
      notifyError(t('Enter a valid date and time.'), t('Expires'));
      return;
    }
    const fields = {
      title: draft.title.trim(),
      body: draft.body,
      important: draft.important,
      expiresAt: fromLocalInput(draft.expires),
    };
    setForm(null);
    if (id) {
      // Only what changed is sent, so an expiry set to the second elsewhere is
      // not cut to the minute by a fix to the title.
      const changed = {};
      if (draft.title.trim() !== original.title) changed.title = fields.title;
      if (draft.body !== original.body) changed.body = fields.body;
      if (draft.important !== original.important) changed.important = fields.important;
      if (draft.expires !== original.expires) changed.expiresAt = fields.expiresAt;
      if (!Object.keys(changed).length) return;
      const before = rows.find((r) => r.id === id);
      setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...changed } : r)));
      try {
        const saved = await client.announcements.update(id, changed);
        setRows((rs) => rs.map((r) => (r.id === id ? saved : r)));
      } catch (err) {
        setRows((rs) => rs.map((r) => (r.id === id ? before : r)));
        notifyError(humanizeError(err), t('Failed to save the announcement'));
        setForm({ id, draft, original });
      }
      return;
    }
    newId.current ??= uuidv7();
    const id0 = newId.current;
    const now = new Date().toISOString();
    setRows((rs) => [
      {
        id: id0,
        ...fields,
        createdAt: now,
        updatedAt: now,
        createdBy: currentUser?.id,
        read: false,
        readAt: null,
      },
      ...rs,
    ]);
    try {
      let saved = await createOnce(newId, (newRowId) =>
        client.announcements.create(fields.title, fields.body, {
          important: fields.important,
          expiresAt: fields.expiresAt ?? undefined,
          id: newRowId,
        }),
      );
      if (saved.title === undefined) {
        // An earlier press posted it, with what the form held then.
        newId.current = saved.id;
        saved = await client.announcements.update(saved.id, fields);
        newId.current = null;
      }
      setRows((rs) => rs.map((r) => (r.id === id0 ? saved : r)));
    } catch (err) {
      setRows((rs) => rs.filter((r) => r.id !== id0));
      notifyError(humanizeError(err), t('Failed to post the announcement'));
      setForm({ id: null, draft, original });
    }
  };

  const openNew = () => {
    newId.current = null;
    setForm({ id: null, draft: EMPTY, original: EMPTY });
  };

  const remove = async (a) => {
    const ok = await confirm({
      title: t('Delete this announcement?'),
      description: t('"{title}" is removed for every user.', { title: a.title }),
      confirmLabel: t('Delete'),
      destructive: true,
    });
    if (!ok) return;
    setRows((rs) => rs.filter((r) => r.id !== a.id));
    try {
      await client.announcements.delete(a.id);
    } catch (err) {
      setRows((rs) => (rs.some((r) => r.id === a.id) ? rs : [a, ...rs]));
      notifyError(humanizeError(err), t('Failed to delete the announcement'));
    }
  };

  const openEdit = (a) => {
    const draft = {
      title: a.title,
      body: a.body,
      important: !!a.important,
      expires: toLocalInput(a.expiresAt),
    };
    setForm({ id: a.id, draft, original: draft });
  };

  const columns = [
    {
      key: 'title',
      label: t('Title'),
      sort: (a) => (a.title || '').toLowerCase(),
      render: (a) => (
        <span dir="auto" className="font-medium">
          {a.title}
        </span>
      ),
    },
    {
      key: 'posted',
      label: t('Posted'),
      sort: (a) => (a.createdAt ? new Date(a.createdAt).getTime() : null),
      className: 'text-muted-foreground',
      render: (a) => <span title={fullTimestamp(a.createdAt)}>{timeAgo(a.createdAt)}</span>,
    },
    {
      key: 'expires',
      label: t('Expires'),
      sort: (a) => (a.expiresAt ? new Date(a.expiresAt).getTime() : null),
      className: 'text-muted-foreground',
      render: (a) =>
        a.expiresAt ? (
          <span title={fullTimestamp(a.expiresAt)}>
            {isExpired(a) ? t('Expired') : timeAgo(a.expiresAt)}
          </span>
        ) : (
          t('Never')
        ),
    },
    {
      key: 'important',
      label: t('Important'),
      sort: (a) => (a.important ? 1 : 0),
      render: (a) => (a.important ? t('Yes') : ''),
    },
    {
      key: 'actions',
      label: '',
      headerClassName: 'w-36',
      align: 'right',
      render: (a) => (
        <span className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" onClick={() => openEdit(a)}>
            {t('Edit')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => remove(a)}>
            {t('Delete')}
          </Button>
        </span>
      ),
    },
  ];

  const draft = form?.draft;
  const ready = !!draft && draft.title.trim() !== '' && draft.body.trim() !== '';

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        {t(
          "Announcements appear in every user's Notifications, under the bell at the top of each page.",
        )}
      </p>
      <DataTable
        rows={rows}
        columns={columns}
        rowKey={(a) => a.id}
        id="admin-announcements"
        defaultSort={{ key: 'posted', dir: 'desc' }}
        search={{
          placeholder: t('Search announcements…'),
          match: (a, q) => textIncludes(a.title || '', q),
        }}
        countLabel={(v) => t('{total} {n, plural, one {announcement} other {announcements}}', v)}
        showCount={!loadFailed}
        empty={loadFailed ? t('Not loaded.') : t('No announcements.')}
        noMatch={t('No announcements match.')}
        loading={loading}
        actions={
          <Button size="sm" onClick={openNew}>
            <Megaphone className="h-4 w-4" /> {t('New announcement')}
          </Button>
        }
      />

      <Dialog
        open={!!form}
        onOpenChange={async (open) => {
          if (!open && (await guardLeaving())) setForm(null);
        }}
      >
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>{form?.id ? t('Edit announcement') : t('New announcement')}</DialogTitle>
          </DialogHeader>
          {draft && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="announcement-title">{t('Title')}</Label>
                <Input
                  id="announcement-title"
                  dir="auto"
                  maxLength={caps.titleMax}
                  value={draft.title}
                  onChange={(e) => setDraft({ title: e.target.value })}
                  autoFocus
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>{t('Body')}</Label>
                <Suspended>
                  <GuidelineEditor
                    key={form.id ?? 'new'}
                    compact
                    value={draft.body}
                    onChange={(body) => setDraft({ body })}
                  />
                </Suspended>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="announcement-expires">{t('Expires')}</Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="announcement-expires"
                    type="datetime-local"
                    className="w-auto"
                    max="9999-12-31T23:59"
                    value={draft.expires}
                    onChange={(e) => setDraft({ expires: e.target.value })}
                  />
                  {draft.expires && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setDraft({ expires: '' })}
                    >
                      {t('Clear')}
                    </Button>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  {t('In your local time. Empty for never.')}
                </p>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={draft.important}
                  onChange={(e) => setDraft({ important: e.target.checked })}
                />
                {t('Show this to every user in a dialog')}
              </label>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>
              {t('Cancel')}
            </Button>
            <Button onClick={save} disabled={!ready}>
              {form?.id ? t('Save') : t('Post')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
