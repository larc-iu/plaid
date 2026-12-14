"""Whose token a host runs on, and which projects it covers.

``train`` and ``serve`` run on one person's named API token. An admin's
covers every project the server lists. Anyone else's covers the projects
that person maintains: a maintainer can already do by hand everything the
host does there (read the documents, write the project's status, register
its services, forget the ones it stopped serving).

A project the token's owner is only a writer or a reader of, or one the
token does not see at all, is not covered. The host reads none of its
documents, trains nothing, publishes nothing and registers no service on
it, and says so in one log line. What the home holds of a project no
longer covered stays on disk: only an admin's pass deletes, and only the
projects the server no longer lists.
"""

import base64
import binascii
import json
from dataclasses import dataclass
from typing import Optional


def token_account(token) -> Optional[str]:
    """The account a Plaid token signs for: its ``user/id`` claim, read as
    the app reads it, or None for anything that is not such a token."""
    parts = token.split('.') if isinstance(token, str) else []
    if len(parts) != 3:
        return None
    try:
        payload = json.loads(base64.urlsafe_b64decode(parts[1] + '=' * (-len(parts[1]) % 4)))
    except (binascii.Error, ValueError):
        return None
    account = payload.get('user/id') if isinstance(payload, dict) else None
    return account if isinstance(account, str) and account else None


@dataclass(frozen=True)
class Reach:
    """The projects a host covers: every one for an admin, otherwise those
    ``account`` maintains."""
    account: Optional[str]
    admin: bool

    def covers(self, project: dict) -> bool:
        if self.admin:
            return True
        return self.account is not None and self.account in ((project or {}).get('maintainers') or [])

    def skipped(self, project: dict) -> str:
        """The one log line for a project this host leaves alone."""
        return (f'{project.get("name")} ({project.get("id")}): skipped, {self.account} does not maintain it.')

    def describe(self) -> str:
        if self.admin:
            return f'Running as {self.account}, an admin: every project is covered.'
        return f'Running as {self.account}: only the projects {self.account} maintains are covered.'


#: Every project: the reach of a host made without a token to read, as in tests.
EVERY = Reach(None, True)


def token_refused(e: BaseException) -> bool:
    """Whether the server refused the token itself (revoked, expired, or
    signed by another server): waiting will not help."""
    return getattr(e, 'status', None) == 401


def refused_token_exit(e: BaseException) -> SystemExit:
    """The one line a command stops with when the server refuses its token."""
    return SystemExit(f'The server refused the token (HTTP {getattr(e, "status", None)}): it was revoked or is not '
                      'valid there. Make a new named API token on your profile page, put it in the token file, '
                      'and start again.')


def reach_of(client) -> Reach:
    """The reach of the client's token, as the server says now."""
    account = token_account(getattr(client, 'token', None))
    if account is None:
        raise SystemExit('The token file does not hold a Plaid API token.')
    try:
        user = client.users.get(account) or {}
    except Exception as e:  # noqa: BLE001 - any other error is the caller's
        if token_refused(e):
            raise refused_token_exit(e) from None
        raise
    return Reach(account, user.get('is_admin') is True)
