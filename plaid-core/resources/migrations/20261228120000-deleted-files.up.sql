-- The ids of deleted files (#files).
--
-- The server removes a file's bytes from `media/files/` once the delete of
-- its row has committed, and a crash in between leaves the bytes behind. An
-- id here is this database's own word that the file was deleted, and the
-- only thing that lets the sweep at start remove bytes no row names
-- (`plaid.media.storage/sweep-orphaned-media!`). A missing row says nothing:
-- in a database put back from a backup, every file uploaded since has none.
--
-- Filled by a trigger, in the transaction that deletes the row, because most
-- rows go by a cascade (with their document or their project) and not by a
-- DELETE of ours. SQLite fires it for those too. A later migration that
-- rebuilds `files` must make the trigger again.
--
-- An id stays for good and says nothing but itself. It outlives the project
-- and its history, and bytes of a deleted file that come back with an older
-- copy of the media folder are removed by it as well. No new file is given an
-- id that is here (`plaid.sql.file/create`), and a file with a row is never
-- swept.
CREATE TABLE deleted_files (
  id TEXT NOT NULL PRIMARY KEY
) WITHOUT ROWID;
--;;
CREATE TRIGGER files_deleted AFTER DELETE ON files
BEGIN
  INSERT OR IGNORE INTO deleted_files (id) VALUES (OLD.id);
END;
