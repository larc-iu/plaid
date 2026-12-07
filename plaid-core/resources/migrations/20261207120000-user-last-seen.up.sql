-- When each account last made a request, for an admin's list of accounts.
--
-- Set by `plaid.sql.last-seen` from requests signed with the user's own
-- session or named API token, never a delegated or job token, which is a
-- service at work and not the person. It is written at most once a minute per
-- user, off the request thread, and is NOT audited: it is not project data,
-- and `plaid.sql.audit-write` leaves it out of every post-image of a user row.
-- NULL means the account has made no request since the column was added.
-- Same fixed-width ISO-8601 text as the table's other times.
ALTER TABLE users ADD COLUMN last_seen_at TEXT NULL;
