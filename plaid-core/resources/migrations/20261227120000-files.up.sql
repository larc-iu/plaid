-- Files (#files).
--
-- One row is one file a project holds. A document's recording is a file
-- whose row names the document (`document_id`, one a document), and nothing
-- else points at a file. The bytes are not here: they are at
-- `media/files/<id>` beside the database, one copy per row
-- (`plaid.media.storage`).
--
-- Written outside the audited write helpers, like `user_avatars`: the bytes
-- are not versioned, so a row brought back would name a file that is gone.
-- Uploading, renaming and deleting are operations of the audit log all the
-- same (`plaid.sql.file`).
--
-- Two files of a project may share a name. `duration` is a recording's
-- length in seconds, NULL where its header is not read, and it replaces
-- `document_media`, which is left as it is and read by nothing in the server.
-- Rows go with their document and with their project. `created_by` has no
-- ON DELETE clause, matching `announcements.created_by`.
CREATE TABLE files (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  document_id  TEXT NULL UNIQUE REFERENCES documents(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  type         TEXT NOT NULL,
  size         INTEGER NOT NULL,
  sha256       TEXT NOT NULL,
  duration     REAL NULL,
  created_by   TEXT NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL
);
--;;
-- A project's list, its keyset page order, and the project cascade.
CREATE INDEX idx_files_project_name ON files(project_id, name, id);
