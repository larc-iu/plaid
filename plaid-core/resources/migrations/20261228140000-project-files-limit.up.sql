-- How much a project's files may take in all, set by an admin (#files).
--
-- NULL, which every project starts with, means the server's own setting
-- (`[media] max_project_files_mb`). A number is this project's limit in
-- bytes, and 0 is no limit. A column and not a key of `config`, which the
-- project's maintainers write.
--
-- What the files take is never stored: it is the sum of the `size` of the
-- project's `files` rows (`plaid.sql.file/usage`).
ALTER TABLE projects ADD COLUMN files_max_bytes INTEGER NULL;
