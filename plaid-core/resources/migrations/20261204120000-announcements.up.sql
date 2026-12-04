-- Announcements (#announcements).
--
-- A message a server admin posts to every user of the server, such as a
-- notice of upcoming downtime. Server-wide: no project, no document. `title`
-- is short plain text and `body` is Markdown, stored as given. `important`
-- asks the apps to show it in a dialog once per user. `expires_at` NULL means
-- it never expires. An expired announcement is kept and still read on
-- request, so people can look back at past ones.
--
-- Writes are NOT audited, like comments and private user data: an
-- announcement is a message to the people on the server, not part of the
-- record they annotate, and it changes nobody's access. `created_by` and
-- `updated_at` on the row say who posted it and when it last changed.
--
-- `created_by` has no ON DELETE clause, matching `comments.author_id`: it is
-- an attribution record, and users are deactivated, not deleted.
CREATE TABLE announcements (
  id         TEXT    NOT NULL PRIMARY KEY,
  title      TEXT    NOT NULL,
  body       TEXT    NOT NULL,
  important  INTEGER NOT NULL DEFAULT 0 CHECK (important IN (0, 1)),
  expires_at TEXT,
  created_by TEXT    NOT NULL REFERENCES users(id),
  created_at TEXT    NOT NULL,
  updated_at TEXT    NOT NULL
);
--;;
-- The list read and its keyset page order, newest first.
CREATE INDEX idx_announcements_created ON announcements(created_at, id);
--;;
-- Who has read which announcement, and when. One row per user and
-- announcement, written the first time that user marks it read and never
-- changed after. Rows go with the announcement and with the user.
CREATE TABLE announcement_reads (
  announcement_id TEXT NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at         TEXT NOT NULL,
  PRIMARY KEY (announcement_id, user_id)
);
