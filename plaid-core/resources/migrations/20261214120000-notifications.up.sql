-- Notifications (#notifications).
--
-- A notice to one person, shown in the bell of every app. A project's
-- maintainer or an admin sends one to members of a project, and the server
-- writes one row per recipient. `kind` is a short name the sender chooses
-- (`models.training-failed`), which an app may know and render in the
-- reader's language from `data`, a small JSON object. `title` and `body` are
-- plain text, shown as sent by an app that does not know the kind. `link` is
-- a path inside the apps (`/igt/projects/<id>?tab=models`). `read_at` NULL
-- means unread.
--
-- Writes are NOT audited, like comments and announcements: a notice is a
-- message to a person, not part of the record they annotate.
--
-- A recipient keeps their 100 newest notices, and older ones are deleted
-- when a new one is written (`plaid.sql.notification`). Rows go with their
-- recipient and with their project. Deleting a project deletes its notices
-- at once (`plaid.sql.project/delete`), and the cascade covers the row.
-- `created_by` has no ON DELETE clause, matching `announcements.created_by`.
CREATE TABLE notifications (
  id           TEXT NOT NULL PRIMARY KEY,
  recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id   TEXT REFERENCES projects(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,
  title        TEXT NOT NULL,
  body         TEXT,
  link         TEXT,
  data         TEXT,
  created_by   TEXT NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL,
  read_at      TEXT
);
--;;
-- A recipient's list, its keyset page order (newest first) and the
-- retention sweep.
CREATE INDEX idx_notifications_recipient ON notifications(recipient_id, created_at, id);
--;;
-- A project's notices, for its delete and the FK cascade.
CREATE INDEX idx_notifications_project ON notifications(project_id);
