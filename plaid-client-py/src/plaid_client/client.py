from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
import unicodedata
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote, urlencode

import requests as req_lib

from plaid_client import services as svc
from plaid_client.batch import MAX_BATCH_OPS, PlaidBatch, send_chunks
from plaid_client.document_lock import with_document_lock
from plaid_client.operations import _Operations
from plaid_client.http import (
    _UNSET as _HTTP_UNSET, PlaidAPIError, make_request, build_api_error, is_unknown_outcome, minted_taken,
    network_error, DEFAULT_TIMEOUT_S, DEFAULT_BATCH_TIMEOUT_S, json_body, wire_timeout, query_timeout, segment,
)
from plaid_client.ids import normalize_user_id, uuid7
from plaid_client.pagination import iter_pages, list_all, list_page
from plaid_client.transforms import transform_response
from plaid_client.sse import SSEConnection

# How long ``admin.backup()`` waits for the server to finish writing a backup:
# minutes on a large database, past the usual per-request timeout.
BACKUP_TIMEOUT_S = 30 * 60
# Sentinel for "argument not supplied". The clients follow a three-state
# convention that mirrors the server: an omitted argument is left out of the
# request body entirely (the server leaves that field unchanged), an explicit
# ``None`` is sent as JSON ``null`` (the server clears / sets the field to
# null), and any other value is sent as-is. ``None`` is therefore a meaningful
# value distinct from "not supplied", so every optional/nullable body parameter
# defaults to ``_UNSET`` rather than ``None``. (This matches the JS client,
# where ``undefined`` is omitted and ``null`` is sent through.)
_UNSET = _HTTP_UNSET


def _body_of(**kwargs):
    return {k: v for k, v in kwargs.items() if v is not _UNSET}


def _config_request(audit_message, value, expected):
    """The request options of a config write (``value`` is ``_UNSET`` for a
    delete). With ``expected`` given (``None`` meaning the key was absent) the
    write is a compare-and-set: ``?if-unchanged=true`` and the body
    ``{expected, value}``, which the server refuses with a 409 when the stored
    value is no longer ``expected``. Without it the body is the value itself.
    Config is opaque, so neither body is re-cased. The answer is a 204 with no
    body."""
    opts = {'audit_message': audit_message}
    if expected is _UNSET:
        if value is not _UNSET:
            opts['raw_body'] = value
        return opts
    body = {'expected': expected}
    if value is not _UNSET:
        body['value'] = value
    opts['raw_body'] = body
    opts['query_params'] = {'if-unchanged': True}
    return opts


def _constraints_body(constraints, expected):
    body = {} if constraints is _UNSET else {'constraints': constraints}
    if expected is not _UNSET:
        body['expected'] = expected
    return body


class _ConstraintMethods:
    """The four layer-constraint methods of a layer resource, on
    ``/api/v1/<_kind>``. See ``plaid_client.constraints`` and the core manual,
    "Layer constraints"."""

    _kind = None

    def _constraints_path(self, layer_id):
        return f'/api/v1/{segment(self._kind)}/{segment(layer_id)}/constraints'

    def set_constraints(self, layer_id: str, namespace: str, constraints: list, audit_message=None,
                        expected: Any = _UNSET) -> Any:
        """Declare an app namespace's constraints on this layer, replacing that
        namespace's list. Refused with 422 and the violations when the layer's
        stored data breaks them (see ``violations_of``).

        Args:
            layer_id: The layer ID
            namespace: The declaring app's namespace, e.g. ``'igt'``
            constraints: e.g. ``[{'type': 'single-span'}, {'type': 'value-set', 'values': ['N']}]``
            expected: The list read for this namespace (``None`` when it was absent). When given,
                the write is refused with a 409 when the stored list differs.

        Returns the layer's whole constraint map as ``{'constraints': {...}}``.
        """
        return self._request('PUT', f'{self._constraints_path(layer_id)}/{segment(namespace)}',
                             body=_constraints_body(constraints, expected), audit_message=audit_message)

    def delete_constraints(self, layer_id: str, namespace: str, audit_message=None,
                           expected: Any = _UNSET) -> Any:
        """Remove an app namespace's constraints from this layer.

        Args:
            layer_id: The layer ID
            namespace: The declaring app's namespace
            expected: As on ``set_constraints``.
        """
        body = _constraints_body(_UNSET, expected)
        kwargs = {'body': body} if body else {}
        return self._request('DELETE', f'{self._constraints_path(layer_id)}/{segment(namespace)}',
                             audit_message=audit_message, **kwargs)

    def check_constraints(self, layer_id: str, constraints: list, limit: int = None) -> Any:
        """The violations the given constraints would meet in this layer's
        stored data, as ``{'violations', 'violation_count'}``. Writes nothing.

        Args:
            layer_id: The layer ID
            constraints: The list to check
            limit: How many violations to list (default 100)
        """
        body = {'constraints': constraints}
        if limit is not None:
            body['limit'] = limit
        # out_of_band: a read that travels as a POST (see the note at the top
        # of http.py), so it goes over the wire from a batch, takes no key and
        # never joins an open operation.
        return self._request('POST', f'{self._constraints_path(layer_id)}/check', body=body,
                             out_of_band=True)

    def repair_constraints(self, layer_id: str, constraints: list, audit_message=None,
                           document: str = None) -> Any:
        """Apply the remedies of the given constraints' remediable types
        (coextensive, single-span, single-link, same-ancestor) to every
        violation in this layer's stored data, one operation per document.
        With ``document``, only that document is repaired, and a writer may
        ask. A document another user holds the lock on is left as it is and
        listed under ``locked``. Answers ``{'repaired', 'locked',
        'violations', 'violation_count'}``.

        Args:
            layer_id: The layer ID
            constraints: The list to repair for
            document: The one document to repair, or None for every one
        """
        body = {'constraints': constraints}
        if document:
            body['document'] = document
        return self._request('POST', f'{self._constraints_path(layer_id)}/repair',
                             body=body, audit_message=audit_message)


class _ValueSetMethods:
    """The value-set read of a span or relation layer resource, on
    ``/api/v1/<_kind>/<layer_id>/constraints/refused-values``."""

    _kind = None

    def refused_values(self, layer_id: str, rule: dict, limit: int = None) -> Any:
        """The stored values of this layer that a value-set rule would refuse,
        before it is declared: exactly what a declaration of it would meet,
        with the rule's exemptions (an unconfirmed machine value, a value an
        import, a document copy or a restore set). Writes nothing, and a
        reader may ask. Answers ``{'count', 'value_count', 'values'}``: how
        many stored values it refuses, how many distinct ones, and the most
        frequent as ``{'value', 'parts', 'count'}``.

        Args:
            layer_id: The layer ID
            rule: The list as a value-set declaration takes it: ``values``,
                and optionally ``delimiters`` and ``parts`` (``'all'`` or ``'first'``)
            limit: How many values to list, the most frequent first (default 20, at most 100)
        """
        body = {k: rule[k] for k in ('values', 'delimiters', 'parts') if rule.get(k) is not None}
        if limit is not None:
            body['limit'] = limit
        # out_of_band, as check_constraints.
        return self._request('POST', f'/api/v1/{segment(self._kind)}/{segment(layer_id)}/constraints/refused-values', body=body,
                             out_of_band=True)


class _MetadataMethods:
    """The three metadata methods of a resource whose entities carry
    metadata, on ``/api/v1/<_kind>/<id>/metadata``. Metadata is opaque, so no
    body is re-cased."""

    _kind = None

    def set_metadata(self, id: str, body: Any, audit_message=None) -> Any:
        """Replace all metadata of an entity. Keys left out of the new map are
        removed.

        Args:
            id: The entity's ID
            body: The new metadata map
        """
        return self._request('PUT', f'/api/v1/{segment(self._kind)}/{segment(id)}/metadata',
                             raw_body=body, audit_message=audit_message)

    def delete_metadata(self, id: str, audit_message=None) -> Any:
        """Remove all metadata from an entity.

        Args:
            id: The entity's ID
        """
        return self._request('DELETE', f'/api/v1/{segment(self._kind)}/{segment(id)}/metadata',
                             audit_message=audit_message)

    def patch_metadata(self, id: str, body: Any, audit_message=None) -> Any:
        """Edit an entity's metadata with a list of ops applied in order, in
        one operation.

        ``{"op": "set", "path": [...], "value": v}`` writes v at the path,
        creating missing objects along it; ``{"op": "delete", "path": [...]}``
        removes the key at the path (a no-op when absent). A path is a
        non-empty list of keys, the first a top-level key. A path through a
        non-object is refused (400). See :func:`metadata_ops` and
        :func:`apply_metadata_ops`.

        Args:
            id: The entity's ID
            body: The metadata ops
        """
        return self._request('PATCH', f'/api/v1/{segment(self._kind)}/{segment(id)}/metadata',
                             raw_body=body, audit_message=audit_message)


class _ConfigMethods:
    """The two config methods of a resource whose records carry editor
    config, on ``/api/v1/<_kind>/<id>/config/<namespace>/<key>``."""

    _kind = None

    def set_config(self, id: str, namespace: str, config_key: str, config_value: Any, audit_message=None,
                   expected: Any = _UNSET) -> Any:
        """Set a configuration value in an editor namespace.

        Args:
            id: The record's ID
            namespace: The config namespace
            config_key: The config key
            config_value: Configuration value to set
            expected: The value read for this key (``None`` when it was absent). When given, the
                write is refused with a 409 when the stored value is no longer ``expected``. A value
                the key already holds is not written and leaves no audit row, so the value read,
                expecting it, states in a batch that the key is unchanged.
        """
        return self._request('PUT', f'/api/v1/{segment(self._kind)}/{segment(id)}/config/{segment(namespace)}/{segment(config_key)}',
                             **_config_request(audit_message, config_value, expected))

    def delete_config(self, id: str, namespace: str, config_key: str, audit_message=None,
                      expected: Any = _UNSET) -> Any:
        """Remove a configuration value.

        Args:
            id: The record's ID
            namespace: The config namespace
            config_key: The config key
            expected: As on ``set_config``. A key that is absent is not written, so expecting
                ``None`` states in a batch that it is still absent.
        """
        return self._request('DELETE', f'/api/v1/{segment(self._kind)}/{segment(id)}/config/{segment(namespace)}/{segment(config_key)}',
                             **_config_request(audit_message, _UNSET, expected))


class _LayerMethods:
    """The get, delete, update and shift methods of the four layer resources,
    on ``/api/v1/<_kind>/<layer_id>``."""

    _kind = None

    def get(self, layer_id: str) -> Any:
        """Get a layer by ID.

        Args:
            layer_id: The layer ID
        """
        return self._request('GET', f'/api/v1/{segment(self._kind)}/{segment(layer_id)}')

    def delete(self, layer_id: str, audit_message=None) -> Any:
        """Delete a layer.

        Args:
            layer_id: The layer ID
        """
        return self._request('DELETE', f'/api/v1/{segment(self._kind)}/{segment(layer_id)}', audit_message=audit_message)

    def update(self, layer_id: str, name: str, audit_message=None) -> Any:
        """Rename a layer.

        Args:
            layer_id: The layer ID
            name: The new name
        """
        return self._request('PATCH', f'/api/v1/{segment(self._kind)}/{segment(layer_id)}',
                             body=_body_of(name=name), audit_message=audit_message)

    def shift(self, layer_id: str, direction: str, audit_message=None) -> Any:
        """Move a layer one place in its display order.

        Args:
            layer_id: The layer ID
            direction: The direction ("up" or "down")
        """
        return self._request('POST', f'/api/v1/{segment(self._kind)}/{segment(layer_id)}/shift',
                             body=_body_of(direction=direction), audit_message=audit_message)


def _csv_param(values):
    """A list filter in the wire's comma-separated form (``layers``,
    ``op-types``, ``kinds``, an event's ``types``). Accepts a list or a
    ready-made string, and anything empty becomes ``None`` so the key is not
    sent at all.
    """
    if values is None:
        return None
    joined = values if isinstance(values, str) else ','.join(str(x) for x in values)
    return joined or None


def _audit_query(start_time, end_time, op_types, kinds, *, order=None, ops_limit=None,
                 entry_id=None, item_id=None):
    """The query of an audit read: the window, the op-type and kind filters,
    for one page its order, ops limit and entry id, and the one vocabulary
    entry. A key left None is not sent. Every audit read builds its query
    here, so a new filter is one key. The readers keep their own signatures:
    a Python parameter name can be passed by keyword, so each resource's
    (``document_id``, ``project_id``, ``user_id``, ``id``) is its own."""
    return {'start-time': start_time, 'end-time': end_time,
            'op-types': _csv_param(op_types), 'kinds': _csv_param(kinds),
            'order': order, 'ops-limit': ops_limit, 'entry-id': entry_id, 'item-id': item_id}


AVATAR_TOKEN_RENEW_S = 600
"""An avatar token is minted again once less than this many seconds are left
of it."""


def _parse_instant(s: str) -> datetime:
    """An ISO-8601 instant as the server writes it (nanoseconds, a ``Z``)."""
    m = re.match(r'(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$', s)
    if not m:
        raise ValueError(f'Not an ISO-8601 instant: {s!r}')
    base, frac, zone = m.groups()
    dt = datetime.fromisoformat(base + ('+00:00' if zone == 'Z' else zone))
    if frac:
        dt = dt.replace(microsecond=int(frac[:6].ljust(6, '0')))
    return dt


class _Resource:
    def __init__(self, client):
        self._client = client

    def _request(self, method, path, **kwargs):
        # The client's, or the batch's (see PlaidBatch): the same resource
        # built on a batch queues instead of sending.
        return self._client._request(method, path, **kwargs)


class VocabLinksResource(_MetadataMethods, _Resource):
    _kind = 'vocab-links'

    def get(self, id: str) -> Any:
        """Get a vocab link by ID.

        Args:
            id: The resource ID
        """
        return self._request('GET', f'/api/v1/vocab-links/{segment(id)}')

    def create(self, vocab_item: str, tokens: list, metadata: Any = _UNSET, audit_message=None,
               *, id: str | None = None) -> Any:
        """Create a new vocab link between tokens and a vocab item.

        Args:
            vocab_item: The vocab item to link
            tokens: The tokens to link
            metadata: Metadata for the link. Omit to leave unset; pass ``None``
                to send JSON null.
            id: Optional. The id to create it under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
        """
        return self._request('POST', '/api/v1/vocab-links',
                             body=_body_of(id=_UNSET if id is None else id, vocab_item=vocab_item, tokens=tokens, metadata=metadata), audit_message=audit_message)

    def delete(self, id: str, audit_message=None) -> Any:
        """Delete a vocab link.

        Args:
            id: The resource ID
        """
        return self._request('DELETE', f'/api/v1/vocab-links/{segment(id)}', audit_message=audit_message)

    def bulk_create(self, body: list, audit_message=None) -> dict:
        """Create multiple vocab links in a single operation.

        Entries may reference different vocab items, but all tokens across the
        call must belong to one document. Each entry is a dict with keys
        ``vocab_item``, ``tokens``, and optional ``metadata``.

        Args:
            body: The vocab links to create

        Returns:
            ``{"ids": [...]}`` — the created link IDs, in input order. (All
            bulk_create endpoints share this shape; bulk_delete returns no body.)
        """
        return self._request('POST', '/api/v1/vocab-links/bulk', body=body, audit_message=audit_message)

    def bulk_delete(self, body: list, audit_message=None) -> Any:
        """Delete multiple vocab links in a single operation. Provide a list of IDs.

        Args:
            body: The request body
        """
        return self._request('DELETE', '/api/v1/vocab-links/bulk', body=body, audit_message=audit_message)


class VocabLayersResource(_ConfigMethods, _Resource):
    _kind = 'vocab-layers'

    def get(self, id: str, *, include_items: bool | None = None,
            as_of: str | None = None) -> Any:
        """Get a vocab layer by ID.

        With ``as_of``, the vocabulary as it was at that instant, read from
        its history: the same shape as the live read, its entries with
        ``include_items``. A vocabulary that did not exist then is a 404, a
        malformed or pruned time a 400.

        Args:
            id: The resource ID
            include_items: Include vocab items
            as_of: The moment to read at (ISO-8601 instant)
        """
        return self._request('GET', f'/api/v1/vocab-layers/{segment(id)}',
                             query_params={'include-items': include_items, 'as-of': as_of})

    def get_item_at(self, id: str, item_id: str, as_of: str) -> Any:
        """One entry of the vocabulary as it was at ``as_of``, also when it
        has been deleted since.

        The same shape as ``vocab_items.get``. A 404 when the entry was not
        in this vocabulary at that time.

        Args:
            id: The vocabulary ID
            item_id: The entry ID
            as_of: The moment to read at (ISO-8601 instant)
        """
        return self._request('GET', f'/api/v1/vocab-layers/{segment(id)}/items/{segment(item_id)}',
                             query_params={'as-of': as_of})

    def list(self) -> Any:
        """List all vocab layers accessible to the current user.

        Transparently follows server-side pagination cursors and returns the
        full flat list.
        """
        return list_all(self._client, '/api/v1/vocab-layers')

    def list_page(self, *, limit: int | None = None, cursor: str | None = None) -> Any:
        """List one page of vocab layers.

        Args:
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
        """
        return list_page(self._client, '/api/v1/vocab-layers',
                         limit=limit, cursor=cursor)

    def iter_pages(self, *, page_size: int = 1000):
        """Iterate over pages of vocab layers, yielding each page's entries list.

        Args:
            page_size: Page size (1..1000)
        """
        return iter_pages(self._client, '/api/v1/vocab-layers',
                          page_size=page_size)

    def create(self, project_id: str, name: str, audit_message=None, *,
               id: str | None = None) -> Any:
        """Create a new vocabulary in a project, its home.

        The project's roles are the vocabulary's rights: its maintainers
        rename, move and delete the vocabulary and rename, merge, delete and
        restore entries, its writers add entries and change what is stored
        on one, its readers read. Only a maintainer of the project may create
        one (403 otherwise).

        Args:
            project_id: The home project's ID
            name: The name
            id: Optional. The id to create it under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
        """
        return self._request('POST', '/api/v1/vocab-layers',
                             body=_body_of(id=_UNSET if id is None else id, name=name,
                                           project_id=project_id),
                             audit_message=audit_message)

    def update(self, id: str, name: str, audit_message=None) -> Any:
        """Update a vocab layer's name.

        A new name restates every document linking the vocabulary: their
        versions are bumped and taken up from X-Document-Versions.

        Args:
            id: The resource ID
            name: The name
        """
        return self._request('PATCH', f'/api/v1/vocab-layers/{segment(id)}',
                             body=_body_of(name=name), audit_message=audit_message)

    def delete(self, id: str, audit_message=None) -> Any:
        """Delete a vocabulary, with its entries and every link to them.

        A maintainer of its home project only. Refused (409) while any other
        project links (borrows) it, for everyone, admins included: the
        error's ``response_data`` counts those projects as
        ``'other-projects'`` and names none. What it would remove is
        ``deletion(id)``.

        Args:
            id: The resource ID
        """
        return self._request('DELETE', f'/api/v1/vocab-layers/{segment(id)}', audit_message=audit_message)

    def deletion(self, id: str) -> Any:
        """What deleting a vocabulary would remove, without writing:
        ``{'links'}``, the links in its home's documents.

        A read on its own route, never the delete. Answers the delete's
        refusals: 409 while another project borrows it (``'other-projects'``
        on the error's ``response_data``), 403 for someone who does not
        maintain its home, 404 for a vocabulary that is gone.

        Args:
            id: The vocabulary ID
        """
        return self._request('GET', f'/api/v1/vocab-layers/{segment(id)}/deletion')

    def move(self, id: str, project_id: str, audit_message=None) -> Any:
        """Move a vocabulary to another project, which becomes its home.

        Needs maintainer rights on both projects (403 otherwise). The old
        home keeps the vocabulary linked, as a borrower. A move to the
        current home writes nothing. Returns the vocabulary, its ``project``
        the new home.

        Args:
            id: The vocabulary ID
            project_id: The new home project's ID
        """
        return self._request('POST', f'/api/v1/vocab-layers/{segment(id)}/move',
                             body=_body_of(project_id=project_id), audit_message=audit_message)

    def borrowers(self, id: str) -> Any:
        """The projects other than its home that link (borrow) a vocabulary,
        as ``[{'id', 'name'}]`` ordered by id.

        A maintainer of the home only. ``name`` is None for a project the
        caller cannot read: the id is still given, so the home's maintainer
        can end that borrowing with ``projects.unlink_vocab``.

        Args:
            id: The vocabulary ID
        """
        return self._request('GET', f'/api/v1/vocab-layers/{segment(id)}/borrowers')

    def audit(self, id: str, *, start_time: str | None = None,
              end_time: str | None = None,
              op_types=None, item_id: str | None = None, kinds=None) -> Any:
        """Get the audit log of a vocabulary.

        Every change to the vocabulary or to its entries, folded into entries
        as the document log is. Links are not listed, they belong to the
        document they annotate. Transparently follows server-side pagination
        cursors and returns the full flat list of audit entries.

        Args:
            id: The vocabulary ID
            start_time: Start of time range
            end_time: End of time range
            op_types: Only return operations of these types, spelled as in an
                entry's ``op/type`` (e.g.
                ``['vocab-item/delete', 'vocab-item/restore']``)
            item_id: Only the changes that wrote this one entry, each with
                only its operations that did
            kinds: Only the entries of operations of these kinds, as a list or
                comma-separated string (e.g. ``['review']``), each whole
        """
        return list_all(self._client, f'/api/v1/vocab-layers/{segment(id)}/audit',
                        query=_audit_query(start_time, end_time, op_types, kinds, item_id=item_id))

    def audit_page(self, id: str, *, start_time: str | None = None,
                   end_time: str | None = None,
                   op_types: Any = None, kinds: Any = None, order: str | None = None,
                   limit: int | None = None, cursor: str | None = None,
                   ops_limit: int | None = None, entry_id: str | None = None,
                   item_id: str | None = None) -> Any:
        """One page of the same log, newest-first with ``order='desc'``.

        Use this rather than audit() wherever the caller wants the recent end
        of a log that may be long: audit() walks every page before it returns.

        Args:
            order: ``'desc'`` pages newest-first; a cursor belongs to the
                direction that produced it
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
            ops_limit: Keep only each entry's oldest N operations in
                ``ops`` (1..1000). ``op_count`` on every entry says how many
                it has
            entry_id: Read only this entry, not a page. An operation's id
                inside an entry reads that operation alone, its ``part_of``
                naming the entry
            item_id: Only the changes that wrote this one entry
        """
        return list_page(self._client, f'/api/v1/vocab-layers/{segment(id)}/audit', limit=limit, cursor=cursor,
                         query=_audit_query(start_time, end_time, op_types, kinds, order=order,
                                            ops_limit=ops_limit, entry_id=entry_id, item_id=item_id))

    def restore_item(self, id: str, item_id: str, as_of: str, *, dry_run: bool = False,
                     audit_message: str | None = None) -> Any:
        """Put one entry of the vocabulary back as it was at ``as_of``, as one
        operation.

        A deleted entry comes back under its original id with its form and
        fields, and a living one has its form and fields set back. Links are
        not part of an entry: a deleted entry's links come back through each
        document's own ``documents.restore``. Returns ``{'inserted', 'form',
        'metadata', 'total'}``, ``total`` 0 when nothing changes. A form set
        back bumps every linking document, and the new versions come back in
        X-Document-Versions (or, past fifty documents,
        X-Document-Versions-Omitted), which the client takes up as on any
        write. A time when the entry did not exist is a 400. Maintainers of
        the vocabulary's home project only.

        Args:
            id: The vocabulary ID
            item_id: The entry ID
            as_of: The moment to go back to (ISO-8601 instant), typically a
                history entry's ``end_time``
            dry_run: When true nothing is written and the summary says what
                would change
            audit_message: Custom audit message for this operation
        """
        return self._request('POST', f'/api/v1/vocab-layers/{segment(id)}/items/{segment(item_id)}/restore',
                             query_params={'as-of': as_of,
                                           'dry-run': 'true' if dry_run else None},
                             audit_message=audit_message)


class RelationsResource(_MetadataMethods, _Resource):
    _kind = 'relations'

    def get(self, relation_id: str) -> Any:
        """Get a relation by ID.

        Args:
            relation_id: The relation ID
        """
        return self._request('GET', f'/api/v1/relations/{segment(relation_id)}')

    def create(self, relation_layer_id: str, source: str, target: str, value: Any,
               metadata: Any = _UNSET, audit_message=None, *, id: str | None = None) -> Any:
        """Create a new relation.

        A relation is a directed edge between two spans with a value, useful
        for expressing phenomena such as syntactic or semantic relations.

        Args:
            relation_layer_id: The relation layer ID
            source: The source span ID
            target: The target span ID
            value: The value
            metadata: Metadata map. Omit to leave unset; pass ``None`` to send
                JSON null.
            id: Optional. The id to create it under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
        """
        return self._request('POST', '/api/v1/relations',
                             body=_body_of(id=_UNSET if id is None else id, relation_layer_id=relation_layer_id,
                                           source=source, target=target, value=value, metadata=metadata), audit_message=audit_message)

    def update(self, relation_id: str, value: Any, audit_message=None) -> Any:
        """Update a relation's value.

        Args:
            relation_id: The relation ID
            value: The value
        """
        return self._request('PATCH', f'/api/v1/relations/{segment(relation_id)}',
                             body=_body_of(value=value), audit_message=audit_message)

    def delete(self, relation_id: str, audit_message=None) -> Any:
        """Delete a relation.

        Args:
            relation_id: The relation ID
        """
        return self._request('DELETE', f'/api/v1/relations/{segment(relation_id)}', audit_message=audit_message)

    def bulk_create(self, body: list, audit_message=None) -> dict:
        """Create multiple relations in a single operation.

        Args:
            body: The request body

        Returns:
            ``{"ids": [...]}`` — the created relation IDs, in input order.
        """
        return self._request('POST', '/api/v1/relations/bulk', body=body, audit_message=audit_message)

    def bulk_delete(self, body: list, audit_message=None) -> Any:
        """Delete multiple relations in a single operation. Provide a list of IDs.

        Args:
            body: The request body
        """
        return self._request('DELETE', '/api/v1/relations/bulk', body=body, audit_message=audit_message)

    def bulk_update(self, body: list, audit_message=None) -> dict:
        """Update many relations in a single operation: set values and/or patch metadata.

        Args:
            body: A list of ``{"id": ..., "value": ..., "metadata": [...]}``
                objects. ``value`` is set only when the key is present (``None``
                sends JSON null); ``metadata`` is a list of metadata ops, as for
                ``patch_metadata``. The relations may lie in several documents of
                one project. Every document touched has its version bumped, and
                every new version comes back in ``X-Document-Versions`` (past
                fifty documents, only their number, in
                ``X-Document-Versions-Omitted``). A
                ``document-version`` precondition is accepted only when every
                entry lies in one document. An unknown id refuses the whole
                update.

        Returns:
            ``{"count": n}``, how many relations were updated.
        """
        return self._request('PATCH', '/api/v1/relations/bulk', body=body, audit_message=audit_message)

    def set_target(self, relation_id: str, span_id: str, audit_message=None) -> Any:
        """Update the target span of a relation.

        Args:
            relation_id: The relation ID
            span_id: The span ID
        """
        return self._request('PUT', f'/api/v1/relations/{segment(relation_id)}/target',
                             body=_body_of(span_id=span_id), audit_message=audit_message)

    def set_source(self, relation_id: str, span_id: str, audit_message=None) -> Any:
        """Update the source span of a relation.

        Args:
            relation_id: The relation ID
            span_id: The span ID
        """
        return self._request('PUT', f'/api/v1/relations/{segment(relation_id)}/source',
                             body=_body_of(span_id=span_id), audit_message=audit_message)


class SpanLayersResource(_ConfigMethods, _LayerMethods, _ConstraintMethods, _ValueSetMethods, _Resource):
    _kind = 'span-layers'

    def create(self, token_layer_id: str, name: str, audit_message=None, *,
               id: str | None = None) -> Any:
        """Create a new span layer.

        Args:
            token_layer_id: The token layer ID
            name: The name
            id: Optional. The id to create it under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
        """
        return self._request('POST', '/api/v1/span-layers',
                             body=_body_of(id=_UNSET if id is None else id, token_layer_id=token_layer_id, name=name), audit_message=audit_message)

    def count_filled(self, layer_ids: list, *, metadata_keys: list | None = None,
                     value: dict | None = None) -> Any:
        """Count, per document, the tokens with a value on each layer: covered
        by a span of it whose value is not null, empty or only white space. A
        token under two spans of one layer counts once for each. Layers you
        cannot read are left out.

        Args:
            layer_ids: The span layer ids.
            metadata_keys: Split each count by the spans' values under these
                metadata keys, at most five.
            value: Count only the tokens whose surface matches this regex spec,
                ``{'regex': ..., 'flags'?: 'i'}``, as
                ``token_layers.count_matching`` does.

        Returns:
            ``{'results': [[layer_id, document_id, *values, count], ...]}``, one
            row per combination of values, ``None`` for a span without the key.
            A document with no such token has no row.
        """
        # A read that travels as a POST, timed as a query is (see query).
        return self._request('POST', '/api/v1/query/annotation-counts',
                             body=_body_of(layers=layer_ids,
                                           metadata_keys=_UNSET if metadata_keys is None else metadata_keys,
                                           value=_UNSET if value is None else value),
                             out_of_band=True,
                             timeout=query_timeout(self._client), no_busy_retry=True)


class SpansResource(_MetadataMethods, _Resource):
    _kind = 'spans'

    def get(self, span_id: str) -> Any:
        """Get a span by ID.

        Args:
            span_id: The span ID
        """
        return self._request('GET', f'/api/v1/spans/{segment(span_id)}')

    def create(self, span_layer_id: str, tokens: list, value: Any, metadata: Any = _UNSET,
               audit_message=None, *, id: str | None = None) -> Any:
        """Create a new span.

        A span holds a primary atomic value and optional metadata, and must
        at all times be associated with one or more tokens.

        Args:
            span_layer_id: The span layer ID
            tokens: The tokens
            value: The value
            metadata: Metadata map. Omit to leave unset; pass ``None`` to send
                JSON null.
            id: Optional. The id to create it under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
        """
        return self._request('POST', '/api/v1/spans',
                             body=_body_of(id=_UNSET if id is None else id, span_layer_id=span_layer_id, tokens=tokens,
                                           value=value, metadata=metadata), audit_message=audit_message)

    def update(self, span_id: str, value: Any, audit_message=None) -> Any:
        """Update a span's value.

        Args:
            span_id: The span ID
            value: The value
        """
        return self._request('PATCH', f'/api/v1/spans/{segment(span_id)}',
                             body=_body_of(value=value), audit_message=audit_message)

    def delete(self, span_id: str, audit_message=None) -> Any:
        """Delete a span.

        Args:
            span_id: The span ID
        """
        return self._request('DELETE', f'/api/v1/spans/{segment(span_id)}', audit_message=audit_message)

    def bulk_create(self, body: list, audit_message=None) -> dict:
        """Create multiple spans in a single operation.

        Args:
            body: The request body

        Returns:
            ``{"ids": [...]}`` — the created span IDs, in input order.
        """
        return self._request('POST', '/api/v1/spans/bulk', body=body, audit_message=audit_message)

    def bulk_delete(self, body: list, audit_message=None) -> Any:
        """Delete multiple spans in a single operation. Provide a list of IDs.

        Args:
            body: The request body
        """
        return self._request('DELETE', '/api/v1/spans/bulk', body=body, audit_message=audit_message)

    def bulk_update(self, body: list, audit_message=None) -> dict:
        """Update many spans in a single operation: set values and/or patch metadata.

        Args:
            body: A list of ``{"id": ..., "value": ..., "metadata": [...]}``
                objects. ``value`` is set only when the key is present (``None``
                sends JSON null); ``metadata`` is a list of metadata ops, as for
                ``patch_metadata``. The spans may lie in several documents of
                one project. Every document touched has its version bumped, and
                every new version comes back in ``X-Document-Versions`` (past
                fifty documents, only their number, in
                ``X-Document-Versions-Omitted``). A
                ``document-version`` precondition is accepted only when every
                entry lies in one document. An unknown id refuses the whole
                update.

        Returns:
            ``{"count": n}``, how many spans were updated.
        """
        return self._request('PATCH', '/api/v1/spans/bulk', body=body, audit_message=audit_message)

    def set_tokens(self, span_id: str, tokens: list, audit_message=None) -> Any:
        """Replace the tokens associated with a span.

        Args:
            span_id: The span ID
            tokens: The tokens
        """
        return self._request('PUT', f'/api/v1/spans/{segment(span_id)}/tokens',
                             body=_body_of(tokens=tokens), audit_message=audit_message)


class TextsResource(_MetadataMethods, _Resource):
    _kind = 'texts'

    def get(self, text_id: str) -> Any:
        """Get a text.

        Args:
            text_id: The text ID
        """
        return self._request('GET', f'/api/v1/texts/{segment(text_id)}')

    def create(self, text_layer_id: str, document_id: str, body: str,
               metadata: Any = _UNSET, audit_message=None, *, id: str | None = None,
               token_edges: list | None = None, tokenize_layer: str | None = None) -> Any:
        """Create a new text in a document's text layer.

        A text is a container for one long string in ``body`` for a given layer.

        Args:
            text_layer_id: The text layer ID
            document_id: The document ID
            body: The request body
            metadata: Metadata map. Omit to leave unset; pass ``None`` to send
                JSON null.
            id: Optional. The id to create it under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
            token_edges: Optional. The code-point offsets where the tokens
                made next on this text begin and end. The body is stored
                composed, except a character one of them falls inside, which
                stays as sent (see ``compose_text``).
            tokenize_layer: Optional. A word layer of the text: the body gets
                words on it, cut by the server ("Tokenize new text").
        """
        return self._request('POST', '/api/v1/texts',
                             body=_body_of(id=_UNSET if id is None else id, text_layer_id=text_layer_id, document_id=document_id,
                                           body=body,
                                           token_edges=_UNSET if token_edges is None else list(token_edges),
                                           tokenize_layer=_UNSET if tokenize_layer is None else tokenize_layer,
                                           metadata=metadata), audit_message=audit_message)

    def update(self, text_id: str, body: Any, audit_message=None, *, base: str | None = None,
               versioned: bool | None = None, tokenize_layer: str | None = None) -> Any:
        """Update a text's ``body``.

        The change is read as the character diff of the two bodies, by the
        rules edits follow. Alternatively, ``body`` can be a list of edit
        directives, applied exactly as sent.

        Args:
            text_id: The text ID
            body: The request body
            base: Optional. The ``digest`` of the body the update was made on,
                as every read of a text gives it. The update then applies only
                to that body, and is refused with 409 and ``text_changed``
                otherwise, and strict mode does not stamp it unless ``versioned``
                is True (a batch whose later writes are stamped needs its first
                write stamped too).
            tokenize_layer: Optional. A word layer of the text: the text the
                save types gets words on it, made by the server after it
                places the old tokens ("Tokenize new text"), and they come in
                the answer's ``reshape``.
        """
        return self._request('PATCH', f'/api/v1/texts/{segment(text_id)}',
                             body=_body_of(body=body, base=_UNSET if base is None else base,
                                           tokenize_layer=_UNSET if tokenize_layer is None else tokenize_layer),
                             audit_message=audit_message,
                             versioned=(base is None) if versioned is None else versioned)

    def delete(self, text_id: str, audit_message=None) -> Any:
        """Delete a text and all dependent data.

        Args:
            text_id: The text ID
        """
        return self._request('DELETE', f'/api/v1/texts/{segment(text_id)}', audit_message=audit_message)

    def edit(self, text_id: str, edits: list, audit_message=None, *, base: str | None = None,
             versioned: bool | None = None, tokenize_layer: str | None = None) -> Any:
        """Change a text's body by the edits made at the caret.

        ``edits`` are edit directives as ``update`` takes them (code-point
        indices, applied in order, each index in the body the ones before it
        left). Only their net change counts: an insert or a delete stays where
        it was made, and a stretch deleted and typed over is a delete and an
        insert at the same place, so a word all of whose letters it replaces
        is deleted. On a word layer that sets ``splitOnSpace``, a space typed
        inside a word splits it and two words whose space is deleted are
        joined, as a merge of them joins them. The answer is the text with its
        new ``digest`` and ``reshape`` (the tokens moved, the spans and vocab
        links trimmed or moved, the metadata written, the rows deleted). See ``compose_text_edits`` and ``gaps_to_ops``.

        Args:
            text_id: The text ID
            edits: The edit directives
            base: Optional. The ``digest`` of the body the edits were made on.
                The edit then applies only to that body, and is refused with
                409 and ``text_changed`` otherwise, and strict mode does not
                stamp it.
            tokenize_layer: Optional. A word layer of the text: the text the
                save types gets words on it, made by the server after it
                places the old tokens ("Tokenize new text"), and they come in
                the answer's ``reshape``.
        """
        return self._request('PATCH', f'/api/v1/texts/{segment(text_id)}',
                             body=_body_of(edits=edits, base=_UNSET if base is None else base,
                                           tokenize_layer=_UNSET if tokenize_layer is None else tokenize_layer),
                             audit_message=audit_message,
                             versioned=(base is None) if versioned is None else versioned)

class UsersResource(_Resource):
    def get(self, id: str) -> Any:
        """Get a user by ID.

        Args:
            id: The resource ID
        """
        return self._request('GET', f'/api/v1/users/{segment(id)}')

    def get_avatar(self, id: str) -> bytes:
        """Get a user's profile picture as raw bytes.

        Raises for 404 when the user has no picture, so check the user
        record's ``avatar_hash`` first if that is not an error for you.

        Args:
            id: The user ID
        """
        return self._request('GET', f'/api/v1/users/{segment(id)}/avatar',
                             binary_response=True)

    def list(self, *, q: str | None = None) -> Any:
        """List (or search) users. Admin-or-maintainer only.

        For an admin, each user also has ``last_seen_at``: when they last made
        a request with their own sign-in or named API token, or None if never.

        Transparently follows server-side pagination cursors and returns the
        full flat list.

        Args:
            q: Filter to users whose display name contains this text, or whose email starts with it (contains it, when the text has an @), case-insensitive
        """
        return list_all(self._client, '/api/v1/users',
                        query={'q': q})

    def list_page(self, *, q: str | None = None, limit: int | None = None,
                  cursor: str | None = None) -> Any:
        """List one page of users (optionally filtered by ``q``).

        Args:
            q: Filter to users whose display name contains this text, or whose email starts with it (contains it, when the text has an @), case-insensitive
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
        """
        return list_page(self._client, '/api/v1/users',
                         limit=limit, cursor=cursor, query={'q': q})

    def iter_pages(self, *, q: str | None = None, page_size: int = 1000):
        """Iterate over pages of users, yielding each page's entries list.

        Args:
            q: Filter to users whose display name contains this text, or whose email starts with it (contains it, when the text has an @), case-insensitive
            page_size: Page size (1..1000)
        """
        return iter_pages(self._client, '/api/v1/users',
                          page_size=page_size, query={'q': q})

    def create(self, email: str, password: str, is_admin: bool,
               display_name: str | None = None, audit_message=None) -> Any:
        """Create a new user.

        Admin only, and not with a named API token (403): it needs a
        sign-in token.

        Args:
            email: The account's email address. It becomes the user's id and
                is what they log in with; it can never be changed.
            password: The password
            is_admin: Whether the user is an admin
            display_name: How the user is shown in the UI. Defaults to the
                local part of the email.
        """
        return self._request('POST', '/api/v1/users',
                             body=_body_of(email=normalize_user_id(email), password=password,
                                           is_admin=is_admin,
                                           display_name=_UNSET if display_name is None else display_name),
                             audit_message=audit_message)

    def update(self, id: str, *, password: Any = _UNSET, display_name: Any = _UNSET,
               is_admin: Any = _UNSET, audit_message=None,
               current_password: Any = _UNSET) -> Any:
        """Modify a user.

        Admins may change the display name, password, and admin status of any
        user. All other users may only modify their own display name or
        password. A password change cannot be made with a named API token
        (403): it needs a sign-in token. Changing your own password, an
        admin's too, needs ``current_password`` (403 when missing or wrong).
        It ends every session of the account, this one included.

        A user's id is their email address and is fixed for the life of the
        account — it is what they log in with, so nothing can change it.

        Args:
            id: The resource ID (the user's email address)
            password: New password. Omit to leave unchanged; pass ``None`` to
                send JSON null.
            display_name: New display name. Omit to leave unchanged; pass
                ``None`` to send JSON null.
            is_admin: New admin status. Omit to leave unchanged; pass ``None``
                to send JSON null.
            current_password: The password being replaced, for a change of
                your own.
        """
        return self._request('PATCH', f'/api/v1/users/{segment(id)}',
                             body=_body_of(password=password, current_password=current_password,
                                           display_name=display_name, is_admin=is_admin),
                             audit_message=audit_message)

    def delete(self, id: str, audit_message=None) -> Any:
        """Deactivate a user.

        Users are never hard-deleted: deactivation rejects their logins and
        tokens, strips their project memberships, and revokes their API
        tokens. The user stays visible in listings with
        a ``deactivated-at`` timestamp. Reversible via :meth:`activate`,
        which restores login only.

        Args:
            id: The resource ID
        """
        return self._request('DELETE', f'/api/v1/users/{segment(id)}', audit_message=audit_message)

    def activate(self, id: str, audit_message=None) -> Any:
        """Reactivate a deactivated user, restoring their ability to log in.

        Project memberships and API tokens removed at
        deactivation are NOT restored — re-grant them deliberately.

        Args:
            id: The resource ID
        """
        return self._request('POST', f'/api/v1/users/{segment(id)}/activate', audit_message=audit_message)

    def audit(self, user_id: str, *, start_time: str | None = None,
              end_time: str | None = None,
              op_types=None, kinds=None) -> Any:
        """Get audit log for a user's actions.

        Transparently follows server-side pagination cursors and returns the
        full flat list of audit entries.

        Args:
            user_id: The user ID
            start_time: Start of time range
            end_time: End of time range
            op_types: Only return operations of these types, spelled as in an
                entry's ``op/type`` (e.g.
                ``['span-layer/create', 'span-layer/delete']``). An entry
                appears when one of its operations matches, carrying only the
                ones that did.
            kinds: Only the entries of operations of these kinds, as a list or
                comma-separated string (e.g. ``['review']``), each whole
        """
        return list_all(self._client, f'/api/v1/users/{segment(user_id)}/audit',
                        query=_audit_query(start_time, end_time, op_types, kinds))

    def audit_page(self, user_id: str, *, start_time: str | None = None,
                   end_time: str | None = None,
                   op_types: Any = None, kinds: Any = None, order: str | None = None,
                   limit: int | None = None, cursor: str | None = None,
                   ops_limit: int | None = None, entry_id: str | None = None) -> Any:
        """One page of the same log, newest-first with ``order='desc'``.

        Use this rather than audit() wherever the caller wants the recent end
        of a log that may be long: audit() walks every page before it returns.

        Args:
            order: ``'desc'`` pages newest-first; a cursor belongs to the
                direction that produced it
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
            ops_limit: Keep only each entry's oldest N operations in
                ``ops`` (1..1000). ``op_count`` on every entry says how many
                it has
            entry_id: Read only this entry, not a page. An operation's id
                inside an entry reads that operation alone, its ``part_of``
                naming the entry
        """
        return list_page(self._client, f'/api/v1/users/{segment(user_id)}/audit', limit=limit, cursor=cursor,
                         query=_audit_query(start_time, end_time, op_types, kinds, order=order,
                                            ops_limit=ops_limit, entry_id=entry_id))

    def set_avatar(self, id: str, file, audit_message=None) -> Any:
        """Upload a profile picture. Your own, or anyone's if you are an admin.

        The server center-crops to a square, scales to the configured edge
        length, and re-encodes, so no client-side resizing is needed. Accepts
        PNG, JPEG, WebP, and GIF. Returns the updated user record, whose
        ``avatar_hash`` is the new picture's cache key.

        Args:
            id: The user ID
            file: The image to upload (an open binary file object or bytes)
        """
        return self._request('PUT', f'/api/v1/users/{segment(id)}/avatar',
                             body={'file': file}, form_data=True, no_batch=True,
                             audit_message=audit_message)

    def delete_avatar(self, id: str, audit_message=None) -> Any:
        """Remove a profile picture. Your own, or anyone's if you are an admin.

        Args:
            id: The user ID
        """
        # No flag: the upload above is multipart and cannot be batched, but a
        # DELETE carries no blob, so the batch transport takes it. It is an
        # ordinary audited write and queues like any other.
        return self._request('DELETE', f'/api/v1/users/{segment(id)}/avatar',
                             audit_message=audit_message)

    def avatar_token(self, renew: bool = False) -> dict:
        """A token that shows any user's profile picture without an
        Authorization header, for an HTML image element, which cannot send
        one. Answers ``{'token': ..., 'expires_at': ...}`` (``expires_at`` an
        ISO-8601 instant, a day on by default). The server refuses it on every
        route but the picture, and it stops working when the user signs out or
        changes password.

        One token serves the whole client: it is kept and handed out again
        until under ten minutes of it remain (half its life, for one minted
        near the end of a login), calls made from several threads while one is
        being minted share that request, and it is dropped when the client's
        token changes. avatar_url() uses it.

        Args:
            renew: Mint a new one whatever is kept, for a picture whose URL
                stopped working (the token ends with the login it was minted
                under).
        """
        owner = self._client.client if isinstance(self._client, PlaidBatch) else self._client
        with owner._avatar_token_lock:
            cached = owner._avatar_token
            if cached and cached['for_token'] == owner.token and not renew:
                expires = _parse_instant(cached['link']['expires_at'])
                left = (expires - owner.server_now()).total_seconds()
                # Ten minutes before it runs out, or half its life: near the
                # end of a login every token minted runs out with the login,
                # and a fixed ten minutes would mint one on every call.
                renew_at = min(AVATAR_TOKEN_RENEW_S,
                               (expires - cached['minted_at']).total_seconds() / 2)
                if left > renew_at:
                    return dict(cached['link'])
            for_token = owner.token
            owner._avatar_token = None
            minted_at = owner.server_now()
            link = owner._request('POST', '/api/v1/avatar-link', out_of_band=True)
            owner._avatar_token = {'for_token': for_token, 'link': link, 'minted_at': minted_at}
            return dict(link)

    def avatar_url(self, id: str, avatar_hash: str | None = None, renew: bool = False) -> str:
        """URL for a user's profile picture, for an HTML image element. The
        URL carries the client's avatar token (see avatar_token()), never the
        login token.

        Pass the user record's ``avatar_hash`` whenever you have it: the URL
        then addresses that exact picture, so it can be cached indefinitely and
        still picks up a replacement the moment the user changes it.

        Args:
            id: The user ID
            avatar_hash: The user record's ``avatar_hash``
            renew: Mint a new avatar token first (see avatar_token())
        """
        params = {'avatar-token': self.avatar_token(renew=renew)['token']}
        if avatar_hash:
            params['v'] = avatar_hash
        return f'{self._client.base_url}/api/v1/users/{segment(id)}/avatar?{urlencode(params)}'


class ApiTokensResource(_Resource):
    def list(self, user_id: str) -> Any:
        """List a user's named API tokens.

        Never includes the signed token string itself — that is only returned
        once, by create(). Each carries ``last_write_at``, the time of the
        newest operation it signed, None for one that never wrote. Transparently follows server-side pagination cursors
        and returns the full flat list.

        Args:
            user_id: The user ID who owns the tokens
        """
        return list_all(self._client, f'/api/v1/users/{segment(user_id)}/tokens')

    def list_page(self, user_id: str, *, limit: int | None = None,
                  cursor: str | None = None) -> Any:
        """List one page of a user's named API tokens.

        Args:
            user_id: The user ID who owns the tokens
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
        """
        return list_page(self._client, f'/api/v1/users/{segment(user_id)}/tokens',
                         limit=limit, cursor=cursor)

    def iter_pages(self, user_id: str, *, page_size: int = 1000):
        """Iterate over pages of a user's API tokens, yielding each page's entries.

        Args:
            user_id: The user ID who owns the tokens
            page_size: Page size (1..1000)
        """
        return iter_pages(self._client, f'/api/v1/users/{segment(user_id)}/tokens',
                          page_size=page_size)

    def create(self, user_id: str, name: str, audit_message=None) -> Any:
        """Mint a named API token for a user.

        The returned ``token`` is the signed credential and is shown ONLY
        here — store it immediately. API tokens do not expire and survive
        password changes / logout; revoke to kill. Returns a dict with
        ``id``, ``name`` and ``token``. A client signed in with a named API
        token cannot do this (403): it needs a sign-in token.

        Args:
            user_id: The user ID who will own the token
            name: A human label, e.g. "Stanza parser"

        Returns:
            A dict with ``id``, ``name`` and ``token``.
        """
        # no_batch: the answer is the secret, which the server never keeps, so
        # it takes no Idempotency-Key and a batch cannot carry it.
        return self._request('POST', f'/api/v1/users/{segment(user_id)}/tokens',
                             body=_body_of(name=name), audit_message=audit_message,
                             no_batch=True)

    def revoke(self, user_id: str, token_id: str, audit_message=None) -> Any:
        """Revoke a named API token (soft-revoke; idempotent).

        A client signed in with a named API token cannot do this (403): it
        needs a sign-in token.

        Args:
            user_id: The user ID who owns the token
            token_id: The token ID to revoke
        """
        return self._request('DELETE', f'/api/v1/users/{segment(user_id)}/tokens/{segment(token_id)}', audit_message=audit_message)


def _user_data_path(user_id: str, key: str) -> str:
    """The path of one entry. '.' and '..' are dot segments to every URL
    layer, so neither can reach the server as a key, and the server refuses to
    store one (H20-4)."""
    if key in ('.', '..'):
        raise ValueError('A key cannot be . or ..')
    return f'/api/v1/users/{segment(user_id)}/data/{segment(key)}'


class UserDataResource(_Resource):
    """Private per-user key/value storage: small JSON documents that follow a
    user across devices and sessions (assistant conversations, drafts,
    preferences). Owner or admin only, and never audited. A write refuses to
    join an open batch, a read goes over the wire around one."""

    def get(self, user_id: str, key: str) -> Any:
        """Read one entry ({key, updated_at, version, value}); 404 if absent."""
        return self._request('GET', _user_data_path(user_id, key))

    def list(self, user_id: str, *, prefix: str | None = None, pattern: str | None = None,
             include_values: bool = False, page_size: int = 100) -> Any:
        """List a user's entries ({key, updated_at}, plus value when requested),
        ordered by key.

        Transparently follows server-side pagination cursors and returns the
        full flat list.

        Narrow with ``prefix`` (the literal head of a key) and/or ``pattern``, a
        GLOB over the whole key (``*`` any run, ``?`` one character) - the way to
        ask for a key convention identified by a segment in the middle, e.g.
        ``igt:assistant:*:meta:*`` for every conversation's sidebar entry across
        every project without dragging down the transcripts beside them.

        Args:
            user_id: The owning user
            prefix: Only keys starting with this prefix
            pattern: Only keys matching this GLOB
            include_values: Also return each entry's value
            page_size: Entries per request (1..1000). Exposed here, and lower
                than elsewhere, because one value runs to megabytes
                (``user_data_value_bytes`` in ``server.limits()``): a page of
                them with ``include_values`` is the largest response this API
                can be asked for. Raise it when the listing is keys, or the values are
                known to be small.
        """
        return list_all(self._client, f'/api/v1/users/{segment(user_id)}/data', page_size=page_size,
                        query={'prefix': prefix, 'pattern': pattern,
                               'include-values': include_values or None})

    def list_page(self, user_id: str, *, prefix: str | None = None, pattern: str | None = None,
                  include_values: bool = False, limit: int | None = None,
                  cursor: str | None = None) -> Any:
        """One page of a user's entries, ordered by key.

        Args:
            user_id: The owning user
            prefix: Only keys starting with this prefix
            pattern: Only keys matching this GLOB
            include_values: Also return each entry's value
            limit: Page size (1..1000; server default 100)
            cursor: Opaque cursor from a previous page's ``next_cursor``
        """
        return list_page(self._client, f'/api/v1/users/{segment(user_id)}/data', limit=limit, cursor=cursor,
                         query={'prefix': prefix, 'pattern': pattern,
                                'include-values': include_values or None})

    def iter_pages(self, user_id: str, *, prefix: str | None = None, pattern: str | None = None,
                   include_values: bool = False, page_size: int = 100):
        """Yield a user's entries one page at a time, following the cursors.

        Args:
            user_id: The owning user
            prefix: Only keys starting with this prefix
            pattern: Only keys matching this GLOB
            include_values: Also return each entry's value
            page_size: Entries per request (1..1000)
        """
        return iter_pages(self._client, f'/api/v1/users/{segment(user_id)}/data', page_size=page_size,
                          query={'prefix': prefix, 'pattern': pattern,
                                 'include-values': include_values or None})

    def delete(self, user_id: str, key: str) -> Any:
        """Delete one entry; 404 if absent."""
        return self._request('DELETE', _user_data_path(user_id, key),
                             no_batch=True)

    def put(self, user_id: str, key: str, value: Any, version: int | None = None) -> Any:
        """Create or replace one entry. ``key`` is any string but ``.`` and
        ``..``, which no URL carries (refused here). ``value`` is any JSON, up to the
        server's ``user_data_value_bytes`` (``server.limits()``, 5 MB by
        default), and is refused with 413 over it, after which
        ``server.limits()`` answers the figure the server has now. Answers
        ``{key, updated_at, version}``.

        The server stores it verbatim, but this client recases object keys on
        the way out and back like any other body (``my_key`` <-> ``my-key``),
        so a value whose keys are snake_case round-trips unchanged while one
        keyed by arbitrary strings does not. Put such a map under a
        ``metadata`` key, which both clients pass through untouched.

        Every write raises the entry's ``version`` by one, and reads answer
        it. With ``version``, the write lands only when the entry is still at
        that version (0: only when there is no entry), and is otherwise
        refused with 409, ``error: "version-mismatch"``, and the stored
        ``version`` and ``updated_at`` on the error's ``response_data``: read
        it again and make the change on what is there.
        """
        try:
            return self._request('PUT', _user_data_path(user_id, key),
                                 body=value, no_batch=True,
                                 **({'query_params': {'version': version}} if version is not None else {}))
        except PlaidAPIError as e:
            if e.status == 413:
                # The cap may have changed since it was read: the caller
                # deciding what to do next reads the server's figure now.
                try:
                    self._client.server.refresh()
                except Exception:  # noqa: BLE001 - the 413 is the answer either way
                    pass
            raise


class CommentsResource(_Resource):
    """Free-text discussion anchored to a document, text, token, span or
    relation, or to a vocabulary entry (``vocab-item``).

    Comments are social data, not annotation data: they are never audited,
    they do not bump the document version, and no export target carries them.
    Posting takes WRITE access to the owner: the entity's project, or the
    vocabulary for an entry (readers may read a thread but not add to it).
    Only the AUTHOR may edit a comment; the author or a maintainer of the
    owner may delete one.

    A comment outlives its anchor: deleting the entity does not delete the
    comment. It is then shown as outdated with its ``anchor_label``, the
    caption passed when it was posted."""

    def get(self, comment_id: str) -> Any:
        """Read one comment."""
        return self._request('GET', f'/api/v1/comments/{segment(comment_id)}')

    def list(self, project_id: str, *, document_id: str | None = None,
             entity_type: str | None = None, entity_id: str | None = None) -> Any:
        """List comments in a project, oldest first.

        Transparently follows server-side pagination cursors and returns the
        full flat list.

        Args:
            project_id: The project to read
            document_id: Only comments anywhere in this document
            entity_type: With entity_id, only this entity's thread
            entity_id: With entity_type, only this entity's thread
        """
        return list_all(self._client, f'/api/v1/projects/{segment(project_id)}/comments',
                        query={'document-id': document_id, 'entity-type': entity_type,
                               'entity-id': entity_id})

    def list_page(self, project_id: str, *, limit: int | None = None,
                  cursor: str | None = None, document_id: str | None = None,
                  entity_type: str | None = None, entity_id: str | None = None) -> Any:
        """List one page of a project's comments.

        Args:
            project_id: The project to read
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
            document_id: Only comments anywhere in this document
            entity_type: With entity_id, only this entity's thread
            entity_id: With entity_type, only this entity's thread
        """
        return list_page(self._client, f'/api/v1/projects/{segment(project_id)}/comments',
                         limit=limit, cursor=cursor,
                         query={'document-id': document_id, 'entity-type': entity_type,
                                'entity-id': entity_id})

    def iter_pages(self, project_id: str, *, page_size: int = 1000,
                   document_id: str | None = None, entity_type: str | None = None,
                   entity_id: str | None = None):
        """Iterate over pages of a project's comments, yielding each page's entries.

        Args:
            project_id: The project to read
            page_size: Page size (1..1000)
            document_id: Only comments anywhere in this document
            entity_type: With entity_id, only this entity's thread
            entity_id: With entity_type, only this entity's thread
        """
        return iter_pages(self._client, f'/api/v1/projects/{segment(project_id)}/comments',
                          page_size=page_size,
                          query={'document-id': document_id, 'entity-type': entity_type,
                                 'entity-id': entity_id})

    def list_in_vocab(self, vocab_id: str, *, entity_id: str | None = None) -> Any:
        """List the comments on a vocabulary's entries, oldest first.

        Requires read access to the vocabulary. Transparently follows
        server-side pagination cursors and returns the full flat list.

        Args:
            vocab_id: The vocab layer to read
            entity_id: Only this entry's thread
        """
        return list_all(self._client, f'/api/v1/vocab-layers/{segment(vocab_id)}/comments',
                        query={'entity-id': entity_id})

    def list_in_vocab_page(self, vocab_id: str, *, limit: int | None = None,
                           cursor: str | None = None, entity_id: str | None = None) -> Any:
        """List one page of a vocabulary's comments.

        Args:
            vocab_id: The vocab layer to read
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
            entity_id: Only this entry's thread
        """
        return list_page(self._client, f'/api/v1/vocab-layers/{segment(vocab_id)}/comments',
                         limit=limit, cursor=cursor, query={'entity-id': entity_id})

    def iter_in_vocab_pages(self, vocab_id: str, *, entity_id: str | None = None,
                            page_size: int = 1000):
        """Iterate over pages of a vocabulary's comments, oldest first,
        yielding each page's entries list.

        Args:
            vocab_id: The vocab layer to read
            entity_id: Only this entry's thread
            page_size: Page size (1..1000)
        """
        return iter_pages(self._client, f'/api/v1/vocab-layers/{segment(vocab_id)}/comments',
                          page_size=page_size, query={'entity-id': entity_id})

    def create(self, entity_type: str, entity_id: str, body: str, *,
               anchor_label: str | None = None, id: str | None = None) -> Any:
        """Post a comment on an entity.

        Args:
            entity_type: One of ``document``, ``text``, ``token``, ``span``,
                ``relation``, ``vocab-item``
            entity_id: The commented entity's id
            body: The comment text (1..10000 characters)
            anchor_label: What the comment is about, in words (at most 200
                characters); shown once the anchor has been deleted
            id: Optional. The id to create it under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
        """
        # A comment is not audited, so it never joins an open operation, and
        # never takes a number from an operation's Idempotency-Key seed.
        return self._request('POST', '/api/v1/comments',
                             body=_body_of(id=_UNSET if id is None else id, entity_type=entity_type, entity_id=entity_id, body=body,
                                           anchor_label=_UNSET if anchor_label is None else anchor_label),
                             no_operation=True)

    def update(self, comment_id: str, body: str) -> Any:
        """Edit a comment's body.

        Only the comment's author may do this — not maintainers, not admins.
        Sets ``edited`` on the returned comment.
        """
        return self._request('PATCH', f'/api/v1/comments/{segment(comment_id)}',
                             body=_body_of(body=body), no_operation=True)

    def delete(self, comment_id: str) -> Any:
        """Delete a comment (author, or a maintainer of its project)."""
        return self._request('DELETE', f'/api/v1/comments/{segment(comment_id)}', no_operation=True)

    def counts(self, project_id: str, *, document_id: str | None = None,
               entity_type: str | None = None, entity_id: str | None = None) -> Any:
        """Comment counts per entity, as an ``{entity_id: n}`` dict.

        Same scope and filters as :meth:`list`. One cheap request paints a
        comment indicator on every annotated item in a document without paging
        through the bodies.

        The response is NOT key-transformed: its keys are entity ids, and
        recasing would mangle the hyphens in a UUID.
        """
        return self._request('GET', f'/api/v1/projects/{segment(project_id)}/comments/counts',
                             query_params={'document-id': document_id,
                                           'entity-type': entity_type,
                                           'entity-id': entity_id},
                             skip_response_transform=True)

    def counts_in_vocab(self, vocab_id: str, *, entity_id: str | None = None) -> Any:
        """Comment counts per entry of a vocabulary, as an ``{entry_id: n}`` dict.

        The response is NOT key-transformed: its keys are entry ids.
        """
        return self._request('GET', f'/api/v1/vocab-layers/{segment(vocab_id)}/comments/counts',
                             query_params={'entity-id': entity_id},
                             skip_response_transform=True)


class GuidelinesResource(_Resource):
    """A project's annotation manual: a flat list of short Markdown documents
    stating the conventions the project follows.

    Reading takes READ access to the project and writing takes WRITE access,
    matching comments: the people who annotate are the people who discover
    what the conventions have to be.

    ``title`` is the handle an assistant asks for one by, and the only thing a
    person has to keep current. It is NOT required to be unique: refusing a
    write because a title is taken would throw away a document that had just
    been typed, so a client warns about it instead. A ``pinned`` guideline is
    one the assistant is given in full on every turn.

    Writes are audited, so a change shows in the project's activity. They are
    NOT time-travelable: ``as_of`` reads and restore are document-scoped."""

    def get(self, guideline_id: str) -> Any:
        """Read one guideline, Markdown body included."""
        return self._request('GET', f'/api/v1/guidelines/{segment(guideline_id)}')

    def list(self, project_id: str, *, include_bodies: bool | None = None) -> Any:
        """List a project's guidelines, by title.

        Transparently follows server-side pagination cursors and returns the
        full flat list.

        Without ``include_bodies`` each entry carries ``body_chars``, the length
        of its body, so a caller can budget before fetching any. Pinned
        guidelines are NOT sorted first: ``pinned`` is on every entry and
        grouping is the caller's.

        Args:
            project_id: The project to read
            include_bodies: Return each body instead of its length
        """
        return list_all(self._client, f'/api/v1/projects/{segment(project_id)}/guidelines',
                        query={'include-bodies': include_bodies})

    def list_page(self, project_id: str, *, limit: int | None = None,
                  cursor: str | None = None, include_bodies: bool | None = None) -> Any:
        """List one page of a project's guidelines.

        Args:
            project_id: The project to read
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
            include_bodies: Return each body instead of its length
        """
        return list_page(self._client, f'/api/v1/projects/{segment(project_id)}/guidelines',
                         limit=limit, cursor=cursor,
                         query={'include-bodies': include_bodies})

    def iter_pages(self, project_id: str, *, page_size: int = 1000,
                   include_bodies: bool | None = None):
        """Iterate a project's guidelines page by page, yielding each page's entries.

        Args:
            project_id: The project to read
            page_size: Per-request page size
            include_bodies: Return each body instead of its length
        """
        return iter_pages(self._client, f'/api/v1/projects/{segment(project_id)}/guidelines',
                          page_size=page_size,
                          query={'include-bodies': include_bodies})

    def create(self, project_id: str, title: str, *,
               body: str | None = None, pinned: bool | None = None,
               audit_message=None, id: str | None = None) -> Any:
        """Create a guideline in a project.

        Args:
            project_id: The project the guideline belongs to
            title: The handle an assistant asks for one by (1..100 characters)
            body: The Markdown text (up to 20000 characters; may be empty)
            pinned: Send this one to the assistant in full on every turn
            audit_message: Message recorded on the operation
            id: Optional. The id to create it under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
        """
        return self._request('POST', f'/api/v1/projects/{segment(project_id)}/guidelines',
                             body=_body_of(id=_UNSET if id is None else id, title=title,
                                           body=_UNSET if body is None else body,
                                           pinned=_UNSET if pinned is None else pinned),
                             audit_message=audit_message)

    def update(self, guideline_id: str, *, title: str | None = None,
               body: str | None = None, pinned: bool | None = None,
               expected_updated_at: str | None = None,
               audit_message=None) -> Any:
        """Update a guideline.

        Every field is optional and an omitted one is left alone, so an edit to
        the body need not restate the title.

        Pass ``expected_updated_at`` (the ``updated_at`` you last read) when a
        person has been editing prose: the write then fails with 409 rather
        than overwriting somebody who saved in between. Leave it off for a pin
        toggle or a script, which have nothing of anyone's to lose.

        Args:
            guideline_id: The guideline to change
            title: The new handle
            body: The new Markdown text
            pinned: Whether the assistant always gets it in full
            expected_updated_at: Write only if this is still the stored updated_at
            audit_message: Message recorded on the operation
        """
        return self._request('PATCH', f'/api/v1/guidelines/{segment(guideline_id)}',
                             query_params={'updated-at': expected_updated_at},
                             body=_body_of(title=_UNSET if title is None else title,
                                           body=_UNSET if body is None else body,
                                           pinned=_UNSET if pinned is None else pinned),
                             audit_message=audit_message)

    def delete(self, guideline_id: str, audit_message=None) -> Any:
        """Delete a guideline."""
        return self._request('DELETE', f'/api/v1/guidelines/{segment(guideline_id)}',
                             audit_message=audit_message)


def _upload_name(name):
    """``name`` as the server keeps an upload's: NFC, the part after the last
    slash or backslash, each control character a ``_``. Sent so, the stored
    name can be compared with it."""
    last = re.split(r'[\\/]', unicodedata.normalize('NFC', name))[-1]
    return ''.join('_' if unicodedata.category(c) == 'Cc' else c for c in last)


def _same_name(a, b):
    """A multipart file name carries a double quote as %22, and nothing says
    which of the two it was."""
    return a.replace('%22', '"') == b.replace('%22', '"')


class FilesResource(_Resource):
    """The files a project holds, its documents' recordings among them.

    Reading takes READ access to the project and writing takes WRITE access.
    Writes are audited, so a change shows in the project's activity. They are
    NOT time-travelable: a deleted file's bytes are gone."""

    def list(self, project_id: str) -> Any:
        """List a project's files, by name, its documents' recordings among them.

        Transparently follows server-side pagination cursors and returns the
        full flat list. Each entry has ``id``, ``project``, ``name``, ``type``
        (the media type the server read from the file), ``size`` (bytes),
        ``sha256``, ``created_by`` (a user id) and ``created_at``.
        ``document`` (``id``, ``name``) is there when the file is that
        document's recording, and ``duration`` is a recording's length in
        seconds, when the server could read it.

        Args:
            project_id: The project to read
        """
        return list_all(self._client, f'/api/v1/projects/{segment(project_id)}/files')

    def get(self, file_id: str) -> Any:
        """Read what is known of one file. :meth:`download` answers its bytes.

        Args:
            file_id: The file id
        """
        return self._request('GET', f'/api/v1/files/{segment(file_id)}')

    def create(self, project_id: str, file, audit_message=None, *,
               id: str | None = None, name: str | None = None,
               on_progress=None, signal=None) -> Any:
        """Upload a file of any type to a project. The server drops any folder
        part of the name. A file over the server's limit (``media_file_bytes``
        of ``server.limits()``) is refused with a 413 and ``max-bytes``, an
        empty one with a 400. One that would take the project's files over
        their limit (``file_usage`` of the project) is refused with a 413 whose
        ``response_data`` holds ``project-full``, ``project-max-bytes`` and
        ``project-used-bytes``, and so is a recording
        (``documents.upload_media``). Cannot be made on a batch.

        An upload whose answer was lost is looked up by its id, and answers as
        made when it had landed. To try a failed upload again, pass the ``id``
        of the first try: if that one landed after all, the project still gets
        one file.

        Args:
            project_id: The project the file belongs to
            file: The path of the file to upload, or its bytes
            audit_message: Audit message for this write
            id: The new file's id, a UUIDv7 this client minted
                (``plaid_client.uuid7()``)
            name: The name to keep it under, in place of the path's own.
                Bytes, which have none, need it.
            on_progress: Optional callback called with
                ``{'loaded': bytes_sent, 'total': body_bytes}`` as the file
                goes up
            signal: Optional ``threading.Event`` (the JS client's AbortSignal).
                Once it is set the upload stops and the call raises
                :class:`UploadAborted`. Set once the whole file has gone up,
                the server may still store it: :meth:`get` its ``id`` to know.
        """
        if isinstance(file, (bytes, bytearray, memoryview)):
            if name is None:
                raise TypeError('Bytes have no name of their own: pass name')
            data = bytes(file)
        else:
            name = os.path.basename(os.fspath(file)) if name is None else name
            with open(file, 'rb') as f:
                data = f.read()
        new_id = uuid7() if id is None else id
        name = _upload_name(name)
        try:
            return self._request('POST', f'/api/v1/projects/{segment(project_id)}/files',
                                 body={'id': (None, new_id), 'file': (name, data)},
                                 form_data=True, no_batch=True, audit_message=audit_message,
                                 on_upload_progress=on_progress, signal=signal)
        except PlaidAPIError as e:
            stored = self._landed(e, new_id, name, len(data), signal)
            if stored is None:
                raise
            return stored

    def _landed(self, error, file_id, name, size, signal):
        """The file an upload that failed with ``error`` left on the server
        under its id, or None. Its answer was lost, or it had landed on an
        earlier send and this one was refused 409 ``id-taken``. Another size
        or name is another file."""
        # An error with no url is this client's own refusal (a batch), sent nowhere.
        lost = bool(error.url) and is_unknown_outcome(error)
        if not lost and not minted_taken(error.status, error.response_data, {file_id}):
            return None
        try:
            stored = self._request('GET', f'/api/v1/files/{segment(file_id)}', signal=signal)
        except PlaidAPIError:
            return None
        return stored if stored['size'] == size and _same_name(stored['name'], name) else None

    def download(self, file_id: str, *, to_path: str | None = None, on_progress=None,
                 timeout=_UNSET) -> Any:
        """Get a file's bytes.

        Args:
            file_id: The file id
            to_path: Write the file here as it arrives and answer the path,
                rather than hold it in memory
            on_progress: Optional callback called with
                ``{'loaded': bytes_read, 'total': content_length}`` as the
                file comes down (total None when unknown)
            timeout: This read's timeout in seconds, in place of the client's.
                None or 0 waits as long as it takes.
        """
        opts = {} if timeout is _UNSET else {'timeout': timeout}
        return self._request('GET', f'/api/v1/files/{segment(file_id)}/content', binary_response=True,
                             to_path=to_path, on_download_progress=on_progress, **opts)

    def rename(self, file_id: str, name: str, audit_message=None) -> Any:
        """Rename a file, a document's recording too. A blank name, one over
        255 characters, or one with a slash, a backslash or a control
        character is refused with a 400. Two files of a project may share a
        name.

        Args:
            file_id: The file id
            name: The new name
            audit_message: Audit message for this write
        """
        return self._request('PATCH', f'/api/v1/files/{segment(file_id)}',
                             body=_body_of(name=name), audit_message=audit_message)

    def delete(self, file_id: str, audit_message=None) -> Any:
        """Delete a file. A document's recording is refused with a 409 whose
        ``response_data`` holds ``in-use`` and the ``document`` (``id``,
        ``name``): delete it with ``documents.delete_media``.

        Args:
            file_id: The file id
            audit_message: Audit message for this write
        """
        return self._request('DELETE', f'/api/v1/files/{segment(file_id)}', audit_message=audit_message)


class InvitesResource(_Resource):
    """Invite links (signup) and admin-issued password reset links.

    Minting, listing and revoking live here because they need a logged-in
    client. Looking a code up and redeeming it do NOT — the redeemer has no
    account yet — so those are classmethods on ``PlaidClient``:
    :meth:`PlaidClient.lookup_invite` and :meth:`PlaidClient.redeem_invite`.
    """

    def list(self, *, project_id: str | None = None, all: bool | None = None) -> Any:
        """List invites you minted, oldest first.

        With ``project_id``, lists that project's invites instead (including
        ones minted by co-maintainers), which requires maintainer or admin on
        that project. With ``all``, lists every invite on the server, which
        requires admin. Never includes invite codes — a code is returned once,
        by create(), and is not recoverable afterward. Transparently follows
        server-side pagination cursors and returns the full flat list.

        Args:
            project_id: List this project's invites rather than your own
            all: List every invite on the server (admin only)
        """
        return list_all(self._client, '/api/v1/invites',
                        query={'project-id': project_id, 'all': all})

    def list_page(self, *, project_id: str | None = None, all: bool | None = None,
                  limit: int | None = None, cursor: str | None = None) -> Any:
        """List one page of invites.

        Args:
            project_id: List this project's invites rather than your own
            all: List every invite on the server (admin only)
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
        """
        return list_page(self._client, '/api/v1/invites', limit=limit, cursor=cursor,
                         query={'project-id': project_id, 'all': all})

    def iter_pages(self, *, project_id: str | None = None, all: bool | None = None,
                   page_size: int = 1000):
        """Iterate over pages of invites, yielding each page's entries.

        Args:
            project_id: List this project's invites rather than your own
            all: List every invite on the server (admin only)
            page_size: Page size (1..1000)
        """
        return iter_pages(self._client, '/api/v1/invites', page_size=page_size,
                          query={'project-id': project_id, 'all': all})

    def create(self, *, project_id: Any = _UNSET, project_role: Any = _UNSET,
               grant_admin: Any = _UNSET, target_user_id: Any = _UNSET,
               max_uses: Any = _UNSET, ttl_days: Any = _UNSET,
               note: Any = _UNSET, audit_message=None) -> Any:
        """Mint an invite.

        The returned ``code`` is shown ONLY here — it is never stored and
        cannot be recovered, so build and hand off the link now
        (:meth:`PlaidClient.invite_url` turns it into one).

        Admins may mint anything. A project maintainer may mint role grants on
        projects they maintain, and nothing else: no admin grant, no grantless
        invite, no password resets — so for a non-admin, ``project_id`` and
        ``project_role`` are required in practice (403 without them).

        Needs a signed-in session: a client signed in with a named API token
        cannot mint any invite (403).

        EVERY argument is optional; ``create()`` with none mints a single-use
        signup link granting nothing but an account. Two pairing rules the
        server enforces with a 400: ``project_id`` and ``project_role`` must be
        given TOGETHER, and ``target_user_id`` may not be combined with
        ``project_id``, ``grant_admin``, or a ``max_uses`` above 1.

        Args:
            project_id: Project the redeemer joins (requires ``project_role``)
            project_role: "reader", "writer" or "maintainer" (requires ``project_id``)
            grant_admin: Make the new account a global admin (admin only)
            target_user_id: Password reset for that user instead of a signup;
                admin only, single-use, grants nothing
            max_uses: How many accounts this link may create (default 1)
            ttl_days: Days until it expires (default 14, max 365)
            note: Human label shown in your invite list

        Returns:
            The invite, plus the one-time ``code``.
        """
        return self._request('POST', '/api/v1/invites',
                             body=_body_of(project_id=project_id, project_role=project_role,
                                           grant_admin=grant_admin, target_user_id=target_user_id,
                                           max_uses=max_uses, ttl_days=ttl_days, note=note),
                             audit_message=audit_message,
                             # The answer is the code, which the server never keeps,
                             # so it takes no Idempotency-Key and a batch cannot
                             # carry it.
                             no_batch=True)

    def revoke(self, invite_id: str, audit_message=None) -> Any:
        """Revoke an invite, killing the link immediately.

        Idempotent. Allowed for the invite's creator, an admin, or a maintainer
        of the project the invite grants access to.

        Args:
            invite_id: The invite ID
        """
        return self._request('DELETE', f'/api/v1/invites/{segment(invite_id)}',
                             audit_message=audit_message)

    def accept(self, code: str, audit_message=None) -> Any:
        """Join the project of an invite code with the account this client is
        signed in as.

        The account gets the invite's project role and the link counts one
        use. A role already held, or a stronger one, is kept and the link is
        not spent (``joined`` false). 404 for an unknown code, 410 for a
        spent, expired, revoked or inactive one (with ``status``), 400 for a
        link that only makes a new account (a password reset, an admin grant,
        no project). Needs a signed-in session, not a named API token (403).

        Args:
            code: The invite code

        Returns:
            ``{'project_id', 'project_role', 'joined'}``
        """
        return self._request('POST', '/api/v1/invites/accept', body={'code': code},
                             audit_message=audit_message, no_batch=True)


class TokenLayersResource(_ConfigMethods, _LayerMethods, _ConstraintMethods, _Resource):
    _kind = 'token-layers'

    def create(self, text_layer_id: str, name: str, *, overlap_mode: Any = _UNSET,
               parent_token_layer_id: Any = _UNSET, audit_message=None,
               id: str | None = None) -> Any:
        """Create a new token layer.

        ``overlap_mode`` sets a per-layer, immutable invariant on the layer's
        tokens: ``any`` (default; tokens may overlap and leave gaps),
        ``non-overlapping`` (tokens in a document may not overlap), or
        ``partitioning`` (tokens must form a gap-free, non-overlapping,
        zero-width-free cover of the text). On partitioning layers, single token create/update/delete are
        rejected -- use bulk-create plus the token split/merge/shift methods.

        ``parent_token_layer_id`` (immutable) makes this a nested layer: every
        token must be contained within a token of the parent layer, which must
        belong to the same text layer and be ``non-overlapping`` or
        ``partitioning`` (an ``any`` parent is rejected). A nested layer may be
        ``any`` or ``non-overlapping`` but not ``partitioning`` (partitioning is
        only for root layers) -- e.g. words (non-overlapping, parent=sentences)
        within sentences (partitioning).

        Args:
            text_layer_id: The text layer ID
            name: The name
            overlap_mode: Per-layer, immutable token invariant: ``any``
                (default), ``non-overlapping``, or ``partitioning``. Omit to
                leave unset; pass ``None`` to send JSON null.
            parent_token_layer_id: Optional immutable parent token layer. Omit
                to leave unset; pass ``None`` to send JSON null.
            id: Optional. The id to create it under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
        """
        return self._request('POST', '/api/v1/token-layers',
                             body=_body_of(id=_UNSET if id is None else id,
                                           text_layer_id=text_layer_id, name=name,
                                           overlap_mode=overlap_mode,
                                           parent_token_layer_id=parent_token_layer_id), audit_message=audit_message)

    def count_matching(self, layer_ids: list, value: dict, *,
                       distinct_extents: bool | None = None) -> Any:
        """Count, per document, the tokens of each layer whose surface matches
        a regex, as a query's ``value: {'regex': ...}`` on a token decides. Each
        text is read once, so it stays fast on a long document. Layers you
        cannot read are left out.

        Args:
            layer_ids: The token layer ids.
            value: The regex spec, ``{'regex': ..., 'flags'?: 'i'}``.
            distinct_extents: Count tokens of a document with the same begin
                and end once together.

        Returns:
            ``{'results': [[layer_id, document_id, count], ...]}``, a document
            with tokens of the layer and no match counting 0.
        """
        # A read that travels as a POST, timed as a query is (see query).
        return self._request('POST', '/api/v1/query/token-counts',
                             body=_body_of(layers=layer_ids, value=value,
                                           distinct_extents=(_UNSET if distinct_extents is None
                                                             else distinct_extents)),
                             out_of_band=True,
                             timeout=query_timeout(self._client), no_busy_retry=True)

    def profiles(self, token_layer_id: str, values: list, *, span_layers: list | None = None,
                 child_layers: list | None = None, metadata_keys: list | None = None,
                 vocab_links: bool | None = None, exclude_documents: list | None = None) -> Any:
        """Count how this layer's tokens spelled one of ``values`` are
        annotated: one row per distinct surface and profile. A token's profile
        is its spans on ``span_layers`` (of this layer or of a child layer), its
        vocabulary links over that token alone when ``vocab_links`` is true (of
        the vocabularies the project uses), and the tokens of ``child_layers``
        (token layers of the same text layer) lying inside it, in token order,
        each with its own spans and links. Every entity carries only the
        ``metadata_keys`` named. Canonically equivalent spellings match, and a
        row carries the surface as stored. Rows are ordered by value, then
        profile, at most 100,000 of them (``truncated`` is then true).

        Args:
            token_layer_id: The token layer ID.
            values: The surfaces to read.
            span_layers: Span layers whose spans are part of a profile.
            child_layers: Token layers whose tokens inside a token are part of
                its profile.
            metadata_keys: The metadata keys a profile keeps, on every entity.
            vocab_links: Whether single-token vocabulary links are part of a
                profile.
            exclude_documents: Documents left out.

        Returns:
            ``{'profiles': [{'value', 'count', 'profile'}], 'truncated': bool}``,
            each profile ``{'metadata', 'spans': [{'layer', 'value',
            'metadata'}], 'links': [{'item', 'vocab', 'metadata'}],
            'children': [{'layer', 'begin', 'end', 'metadata', 'spans',
            'links'}]}``, a child's ``begin`` and ``end`` counted from its
            token's.
        """
        # A read that travels as a POST, timed as a query is (see query).
        body = _body_of(values=values,
                        span_layers=_UNSET if span_layers is None else span_layers,
                        child_layers=_UNSET if child_layers is None else child_layers,
                        metadata_keys=_UNSET if metadata_keys is None else metadata_keys,
                        vocab_links=_UNSET if vocab_links is None else vocab_links,
                        exclude_documents=_UNSET if exclude_documents is None else exclude_documents)
        return self._request('POST', f'/api/v1/token-layers/{segment(token_layer_id)}/profiles',
                             body=body, out_of_band=True,
                             timeout=query_timeout(self._client), no_busy_retry=True)


class DocumentsResource(_MetadataMethods, _Resource):
    _kind = 'documents'

    def get(self, document_id: str, *, include_body: bool | None = None,
            as_of: str | None = None, layers=None) -> Any:
        """Get a document.

        Set ``include_body`` to true to include all data contained in the
        document.

        A document with a recording has ``media_url``, and ``media_duration``,
        the recording's length in seconds, when the server could read it from
        the file at upload (WAV, MP4, M4A, MOV, FLAC, MP3).

        ``layers`` narrows a body read to the layers you name (ids of any
        kind: text, token, span, or relation). A layer comes back when it is
        named or is an ancestor of a named layer, and carries its own
        texts/tokens/spans/relations/vocabs only when it is itself named — so
        name the text layer too if you also want the text body. An id that is
        not a layer of this document's project is an error, not a quietly
        smaller response. Requires ``include_body``.

        Args:
            document_id: The document ID
            include_body: Include document body data
            as_of: Temporal query timestamp
            layers: Layer ids to restrict a body read to
        """
        return self._request('GET', f'/api/v1/documents/{segment(document_id)}',
                             query_params={'include-body': include_body, 'as-of': as_of,
                                           'layers': _csv_param(layers)})

    def get_media(self, document_id: str, *, to_path: str | None = None, on_progress=None,
                  timeout=_UNSET) -> bytes | str:
        """Get the media file for a document: its bytes, or with ``to_path``
        the path it was written to.

        Media is not versioned, so there is no as-of form: the route refuses the
        parameter. A busy core (503) is asked again, as for any read.

        Args:
            document_id: The document ID
            to_path: Stream the file into this path rather than into memory,
                for a recording too large to hold. Answers the path.
            on_progress: Called with ``{'loaded': n, 'total': m}`` (bytes,
                total None when unknown) as the file comes down.
            timeout: This read's timeout in seconds, in place of the
                client's. ``requests`` reads it as a stall budget (or a
                ``(connect, read)`` pair), not a cap on the whole transfer.
                None or 0 waits as long as it takes.
        """
        return self._request('GET', f'/api/v1/documents/{segment(document_id)}/media',
                             binary_response=True, to_path=to_path,
                             on_download_progress=on_progress, timeout=timeout)

    def media_envelope(self, document_id: str, *, version: str | None = None,
                       lanes: bool = False, timeout=_UNSET) -> bytes | None:
        """Get the waveform envelope core computed when the document's
        recording was stored, for a PCM WAV recording only: a little-endian
        binary file of a 32-byte header (``PLWE``, format version 2, channel
        count, lanes, 0, buckets, the recording's last-modified time in ms and
        its size) and 1000 float32 peaks a second of the channels averaged,
        with ``lanes`` and as many for each channel of a recording of more
        than one, in blocks of 2000 buckets, each the averaged peaks then each
        lane's. Core sends it gzipped, and it is answered unzipped. None when the recording has none (any other format, no
        recording, or a ``version`` that names another recording than the
        one stored).

        Args:
            document_id: The document ID
            version: The ``v`` of the document's ``media_url``. With it the
                answer may be cached for a year, and it is None once the
                recording is replaced.
            lanes: Each channel's envelope too
            timeout: This read's timeout in seconds, in place of the
                client's, as for ``get_media``. None or 0 waits as long as it
                takes.
        """
        try:
            return self._request('GET', f'/api/v1/documents/{segment(document_id)}/media/envelope',
                                 binary_response=True, timeout=timeout,
                                 query_params={'v': version, 'lanes': True if lanes else None})
        except PlaidAPIError as e:
            if e.status == 404:
                return None
            raise

    def create(self, project_id: str, name: str, metadata: Any = _UNSET, audit_message=None,
               *, id: str | None = None, free_name: bool = False) -> Any:
        """Create a new document in a project. Returns ``{'id': ..., 'name': ...}``,
        the name the document was given.

        Args:
            project_id: The project ID
            name: The name
            metadata: Metadata map. Omit to leave unset; pass ``None`` to send
                JSON null.
            id: Optional. The id to create it under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
            free_name: A name another document of the project holds, ignoring case,
                becomes
                the first free "name (2)", "name (3)" and on. Without it such a
                name is refused with 422 and ``name-taken``.
        """
        return self._request('POST', '/api/v1/documents',
                             body=_body_of(id=_UNSET if id is None else id, project_id=project_id, name=name,
                                           metadata=metadata, free_name=True if free_name else _UNSET),
                             audit_message=audit_message)

    def update(self, document_id: str, name: str, audit_message=None) -> Any:
        """Update a document's name. A name another document of the project
        holds, ignoring case, is refused with 422 and ``name-taken``.

        Args:
            document_id: The document ID
            name: The name
        """
        return self._request('PATCH', f'/api/v1/documents/{segment(document_id)}',
                             body=_body_of(name=name), audit_message=audit_message)

    def delete(self, document_id: str, audit_message=None) -> Any:
        """Delete a document and all data contained.

        Args:
            document_id: The document ID
        """
        return self._request('DELETE', f'/api/v1/documents/{segment(document_id)}', audit_message=audit_message)

    def check_lock(self, document_id: str) -> Any:
        """Get information about a document lock.

        Args:
            document_id: The document ID
        """
        return self._request('GET', f'/api/v1/documents/{segment(document_id)}/lock')

    def acquire_lock(self, document_id: str, audit_message=None, new_lock_id=None) -> Any:
        """Acquire a document lock as a new holder.

        The answer's ``lock_id`` names the holder: :meth:`renew_lock` and
        :meth:`release_lock` take it. While the lock is held, a second acquire
        is refused with HTTP 423, whoever makes it, this user included.

        ``new_lock_id`` names the holder from the client's side (a fresh UUID).
        An acquire whose answer never arrived can then be sent again, which
        answers 200 while that holder has the lock, or released. Without it
        the server mints the id, and a lost answer leaves a lock nobody can
        release until it expires.

        out_of_band: the lock is a signal, not project data (see the note at
        the top of http.py). Queued on a batch it would be taken only at
        submit, after every write it was meant to guard, and until then answer
        success to a caller that does not hold it and cannot see the 423
        saying somebody else does.

        Args:
            document_id: The document ID
            new_lock_id: Optional holder id this client minted
        """
        return self._request('POST', f'/api/v1/documents/{segment(document_id)}/lock',
                             query_params=({'new-lock-id': new_lock_id}
                                           if new_lock_id is not None else None),
                             audit_message=audit_message, out_of_band=True)

    def renew_lock(self, document_id: str, lock_id: str, audit_message=None) -> Any:
        """Renew the lock ``lock_id`` holds while it is live. HTTP 423 if
        another holder has it, and also once it has expired or been dropped,
        even when nobody holds the document now: a renewal never takes a free
        document.

        out_of_band, for the same reason as :meth:`acquire_lock`.

        Args:
            document_id: The document ID
            lock_id: The ``lock_id`` :meth:`acquire_lock` answered with
        """
        return self._request('POST', f'/api/v1/documents/{segment(document_id)}/lock',
                             query_params={'lock-id': lock_id},
                             audit_message=audit_message, out_of_band=True)

    def release_lock(self, document_id: str, lock_id: str, audit_message=None) -> Any:
        """Release the lock ``lock_id`` holds. Idempotent: a lock that holder
        no longer has is left alone.

        out_of_band, for the same reason as :meth:`acquire_lock`: queued, the
        lock would be held until the batch submits, and not released at all
        if it aborts.

        Args:
            document_id: The document ID
            lock_id: The ``lock_id`` :meth:`acquire_lock` answered with
        """
        return self._request('DELETE', f'/api/v1/documents/{segment(document_id)}/lock',
                             query_params={'lock-id': lock_id},
                             audit_message=audit_message, out_of_band=True)

    @contextmanager
    def locked(self, document_id: str, *, keep_alive: bool = True, should_renew=None):
        """Hold this document's server-enforced lock for a ``with`` block,
        releasing it on exit (including on error).

        Wrap any multi-step, server-side mutation of a document that must not
        interleave with a human editor or another service — e.g. a parser or
        tokenizer that deletes and recreates a document's tokens/spans/relations
        (a single atomic call doesn't need this). While the lock is held, writes
        to the document by ANOTHER user are rejected by the server with HTTP 423;
        the holder's own writes pass and refresh the lock. If anyone already
        holds it, another block of this same user included, this raises
        :class:`PlaidAPIError` (``status == 423``, the same Locked code the
        server returns when rejecting another user's write) with a readable
        message and the block does NOT run::

            with client.documents.locked(doc_id):
                ...delete + recreate tokens...

        The block is renewed for as long as it runs, so work that computes for
        minutes before it writes holds the lock the whole time rather than only
        for its first minute. If a renewal fails the lock is gone: every later
        write from this client raises :class:`DocumentLockLost`, and a block
        that got to the end anyway ends with that error rather than reporting
        success. The block may also read ``lock.lost`` to give up sooner::

            with client.documents.locked(doc_id) as lock:
                for sentence in sentences:
                    lock.raise_if_lost()
                    ...

        Args:
            document_id: The document to hold.
            keep_alive: Renew the lock on a timer while the block runs
                (default). Pass False for a block that writes as it goes and
                wants no background thread.
            should_renew: Asked before each renewal. While it answers False
                nothing is renewed, and the lock lapses once its window runs
                out (the block's next write then raises
                :class:`DocumentLockLost`).

        Notes:
        - The lock is per HOLDER and TTL-bound (server default 60s, and the
          acquire response's ``expires_at`` is what the renewal reads). Each
          block is its own holder, named by ``lock.lock_id``, and only that id
          renews or releases it. Writes carry no id: they pass for the user
          who holds the lock, and renew it server-side too.
        - The block mints its holder id and sends it with the acquire, so an
          acquire whose answer was lost is sent again (up to three tries) and,
          if none is answered, released rather than left to expire.
        - NOT re-entrant: a nested ``locked(same_doc)`` block is a second
          holder and gets the 423. Lock at exactly one level per call path.
        - A lost lock is recorded on the CLIENT, like strict mode, so it stops
          every write the client makes (on any batch of it too) and not only
          the ones this block makes.
        - A core restart drops every lock, and until the next renewal finds it
          gone (up to half the lock window) this block's writes still pass,
          since writes carry no lock id. A script whose writes must not land
          past that point uses :func:`plaid_client.service.locked_for_writes`,
          which also holds the document in strict mode, so such a write is
          refused with a 409.
        """
        with with_document_lock(self, document_id, keep_alive=keep_alive,
                                should_renew=should_renew) as lock:
            yield lock

    def media_link(self, document_id: str) -> Any:
        """Get a link that plays the document's recording without an
        Authorization header, for an audio or video element, which cannot send
        one.

        Answers ``{'url': ..., 'expires_at': ...}``. ``url`` is the document's
        media URL with a ``media-token`` added, resolved against the client's
        base URL. The token opens only this recording, for this user, and the
        server refuses it on every other route. It expires at ``expires_at``
        (an ISO-8601 instant, six hours on by default), and sooner when the
        user signs out, changes password or loses access to the project: ask
        for a new link then. A document with no recording is a 404. Writes
        nothing, so it takes no Idempotency-Key and goes over the wire when
        made on a batch.

        Args:
            document_id: The document ID
        """
        link = self._request('POST', f'/api/v1/documents/{segment(document_id)}/media/link',
                             out_of_band=True)
        return {**link, 'url': f"{self._client.base_url}{link['url']}"}

    def upload_media(self, document_id: str, file, audit_message=None, *,
                     on_progress=None, signal=None) -> Any:
        """Upload a media file for a document. Uses Apache Tika for content validation.
        A document that already has a recording refuses it with a 409
        (``media-exists``, and the current ``media-url``): delete that one first.
        A WAV whose samples are not PCM, 32-bit float, A-law or mu-law (IMA or
        MS ADPCM, GSM, 64-bit float and the rest), which browsers cannot play,
        is refused with a 415 whose ``error`` names its coding. One that would
        take the project's files over their limit is refused with a 413 and
        ``project-full``, as ``files.create`` says.

        Args:
            document_id: The document ID
            file: The file to upload (an open binary file, or a
                ``(filename, bytes_or_file, content_type)`` tuple as for
                ``requests``)
            audit_message: Custom audit-log message for this write
            on_progress: Optional callback called with
                ``{'loaded': bytes_sent, 'total': body_bytes}`` as the file
                goes up, for a progress bar; the same payload as the JS
                client's ``onProgress``.
            signal: Optional ``threading.Event`` (the JS client's AbortSignal).
                Once it is set the upload stops and the call raises
                :class:`UploadAborted`. Set once the whole file has gone up,
                the call may still raise it, and the server may store the
                file all the same: read the document to know.
        """
        return self._request('PUT', f'/api/v1/documents/{segment(document_id)}/media',
                             body={'file': file}, form_data=True, no_batch=True,
                             audit_message=audit_message, on_upload_progress=on_progress,
                             signal=signal)

    def delete_media(self, document_id: str, audit_message=None,
                     media_version: str = None) -> Any:
        """Delete media file for a document.

        Args:
            document_id: The document ID
            audit_message: Custom audit-log message for this write
            media_version: The recording meant, the ``?v=`` of the document's
                ``media_url``. The delete is refused with a 409
                (``media-changed``, and the current ``media-url``) when the
                stored recording is another one.
        """
        # No flag: the upload above is multipart and cannot be batched, but a
        # DELETE carries no blob, so the batch transport takes it. It is a
        # write of the document's own data and queues like any other. The
        # server removes the file only after the write commits, so a batch that
        # aborts after this op leaves the recording in place.
        return self._request('DELETE', f'/api/v1/documents/{segment(document_id)}/media',
                             query_params={'media-version': media_version},
                             audit_message=audit_message)

    def audit(self, document_id: str, *, start_time: str | None = None,
              end_time: str | None = None,
              op_types=None, kinds=None) -> Any:
        """Get audit log for a document.

        Transparently follows server-side pagination cursors and returns the
        full flat list of audit entries. Each entry, and each of its ``ops``,
        says what kind of credential made it as ``credential``: ``login``,
        ``named-token`` or ``delegated`` (absent on older operations,
        ``service`` on some from 2026-10-06 to 2026-10-08), beside ``api_token`` (the named token's id and name)
        when there was one.

        Args:
            document_id: The document ID
            start_time: Start of time range
            end_time: End of time range
            op_types: Only return operations of these types, spelled as in an
                entry's ``op/type`` (e.g.
                ``['span-layer/create', 'span-layer/delete']``). An entry
                appears when one of its operations matches, carrying only the
                ones that did.
            kinds: Only the entries of operations of these kinds, as a list or
                comma-separated string (e.g. ``['review']``), each whole
        """
        return list_all(self._client, f'/api/v1/documents/{segment(document_id)}/audit',
                        query=_audit_query(start_time, end_time, op_types, kinds))

    def audit_page(self, document_id: str, *, start_time: str | None = None,
                   end_time: str | None = None,
                   op_types: Any = None, kinds: Any = None, order: str | None = None,
                   limit: int | None = None, cursor: str | None = None,
                   ops_limit: int | None = None, entry_id: str | None = None) -> Any:
        """One page of the same log, newest-first with ``order='desc'``.

        Use this rather than audit() wherever the caller wants the recent end
        of a log that may be long: audit() walks every page before it returns.

        Args:
            order: ``'desc'`` pages newest-first; a cursor belongs to the
                direction that produced it
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
            ops_limit: Keep only each entry's oldest N operations in
                ``ops`` (1..1000). ``op_count`` on every entry says how many
                it has
            entry_id: Read only this entry, not a page. An operation's id
                inside an entry reads that operation alone, its ``part_of``
                naming the entry
        """
        return list_page(self._client, f'/api/v1/documents/{segment(document_id)}/audit', limit=limit, cursor=cursor,
                         query=_audit_query(start_time, end_time, op_types, kinds, order=order,
                                            ops_limit=ops_limit, entry_id=entry_id))

    def restore(self, document_id: str, as_of: str, *, dry_run: bool = False,
                audit_message: str | None = None) -> Any:
        """Restore a document to its state at an earlier time, as one operation.

        What was deleted since then comes back under its original id, what
        was added since is removed, and what changed is set back, across
        every layer. A layer deleted since then, or a vocabulary entry that
        no longer exists, is skipped and reported under ``skipped``. A link
        whose entry then no longer exists, while a link lives now under its
        id (moved by a merge), stays as it is now and is reported under
        ``kept``, unless the restore removes a token it covers now. A name
        another document holds now stays with it, and the document keeps its
        current name, reported under ``name_kept`` (``{name, taken}``).
        Returns a summary of the changes. Maintainers only.

        Args:
            document_id: The document ID
            as_of: The moment to go back to (ISO-8601 instant), typically a
                history entry's ``end_time``
            dry_run: When true nothing is written and the summary says what
                would change
            audit_message: Custom audit message for this operation
        """
        return self._request('POST', f'/api/v1/documents/{segment(document_id)}/restore',
                             query_params={'as-of': as_of,
                                           'dry-run': 'true' if dry_run else None},
                             audit_message=audit_message)

    def copy(self, document_id: str, name: str, *, include_media: Any = _UNSET,
             audit_message: str | None = None, id: str | None = None,
             free_name: bool = False) -> Any:
        """Copy a document and everything in it, as one operation.

        The copy lands in the same project, sharing the source's layers and
        the vocabulary entries its links name, and holds the source's texts,
        tokens, spans, relations and vocab links under fresh ids, with their
        metadata. Comments do not travel. Returns ``{'id': ..., 'name': ...}``.
        The server answers ``media_error`` for media the copy could not take
        only to a request sent without an Idempotency-Key, and this client
        sends one with every write: read the copy (``get``) and check its
        ``media_url`` instead. Writers only. A name another document of the project holds, ignoring case, is
        refused with 422 and ``name-taken``, unless ``free_name``, which takes
        the first free "name (2)", "name (3)" and on. A recording that would
        take the project's files over their limit refuses the whole copy with a
        413 and ``project-full``.

        Args:
            document_id: The document to copy
            name: The new document's name
            include_media: Omit to take the media file along; False leaves it
                behind
            audit_message: Custom audit message for this operation
            id: Optional. The id to create the copy under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
        """
        return self._request('POST', f'/api/v1/documents/{segment(document_id)}/copy',
                             body=_body_of(id=_UNSET if id is None else id, name=name, include_media=include_media,
                                           free_name=True if free_name else _UNSET),
                             audit_message=audit_message)


class MessagesResource(_Resource):
    def listen(self, project_id: str, on_event, path: str | None = None) -> SSEConnection:
        """Open a Server-Sent Events stream for a project.

        Args:
            project_id: The UUID of the project to listen to
            on_event: Callback function that receives (event_type, data). If it
                returns true, listening will stop.
            path: Stream path under the base URL. Defaults to the project
                /listen bus (audit-log + broadcast messages); service request
                channels pass their own path.

        Returns:
            SSE connection object with .close() and .get_stats() methods
        """
        return SSEConnection(self._client, project_id, on_event, path=path)

    def send_message(self, project_id: str, data: Any) -> Any:
        """Send a message to project listeners.

        ``data`` may be any JSON value and is sent VERBATIM (``raw_body``): a
        message payload is opaque application data, like ``metadata`` and
        ``config``, so its keys must not be re-cased on the way out. Without
        this a key such as ``case-marker`` would reach listeners as
        ``case_marker`` in Python and ``caseMarker`` in JavaScript.
        :meth:`listen` restores it verbatim on the way in.

        A message is not saved and writes nothing to History, so it never
        joins an open operation (:meth:`PlaidClient.operation`). Made on a
        batch it still queues, so a message queued after the writes goes out
        after them.

        Args:
            project_id: The UUID of the project to send to
            data: The message data to send

        Returns:
            Response from the send operation
        """
        return self._request('POST', f'/api/v1/projects/{segment(project_id)}/message',
                             raw_body={'body': data}, no_operation=True)

    def discover_services(self, project_id: str) -> list:
        """Discover the services seen on a project.

        Reads the server-side service registry synchronously. Returns every
        service ever registered on the project: currently connected ones carry
        ``online: True``; previously-seen offline ones carry ``online: False``
        plus a ``last_seen_at`` stamp. Goes over the wire even while a batch
        is open on the client.

        Args:
            project_id: The UUID of the project to query

        Returns:
            List of discovered service information
        """
        return svc.discover_services(self._client, project_id)

    def discard_service(self, project_id: str, service_id: str) -> Any:
        """Forget a previously-seen (offline) service.

        Removes the service's row from the project's persistent registry.
        Maintainer-only; 409 if the service is currently connected.

        Args:
            project_id: The UUID of the project
            service_id: The ID of the service to forget
        """
        return svc.discard_service(self._client, project_id, service_id)

    def release_service(self, project_id: str, service_id: str) -> Any:
        """Release a service id from the account that first registered it.

        A service id on a project belongs to the first account that registered
        it, and the server refuses any other account's registration (403)
        until an admin releases it. The next account to register it then
        claims it. Admin-only; 409 while the service is connected, 404 when no
        account holds it.

        Args:
            project_id: The UUID of the project
            service_id: The ID of the service to release
        """
        return svc.release_service(self._client, project_id, service_id)

    def serve(self, project_id: str, service_info: dict, on_service_request,
              extras: dict | None = None, on_status=None) -> svc.ServiceRegistration:
        """Register as a service and handle incoming work requests.

        Requests are delivered over the service's own addressed channel (not the
        broadcast bus); replies stream back to the one requester.

        The registration reopens its channel whenever it drops, so a server
        restart needs no service restart, and a server that is not up yet is
        waited for rather than treated as an error. Only a failure retrying
        cannot fix (bad token, no write access, unknown project) raises
        ``ServiceRegistrationError``.

        Args:
            project_id: The UUID of the project to serve
            service_info: Service information {service_id, service_name, description}
            on_service_request: Callback (data, response_helper)
            extras: Optional additional service metadata
            on_status: Optional callback (event, project_id, detail) for
                connection-state transitions ('registered', 'reconnected',
                'disconnected', 'waiting', and 'stopped' when the server
                refuses the channel for good, which ends the registration), one
                call per transition

        Returns:
            Service registration object with .stop(), .is_running() and
            .is_connected()
        """
        return svc.serve(
            self._client, project_id, service_info, on_service_request, extras,
            on_status=on_status)

    def request_service(self, project_id: str, service_id: str, data: Any,
                        timeout: float = 10.0, on_progress=None,
                        request_id: str | None = None, on_accepted=None,
                        project_ids: list[str] | None = None, no_operation: bool = False) -> Any:
        """Request a service to perform work and await its result.

        Streams the service's progress + result back over a single
        server-mediated response. Raises if no service is connected.

        The request outlives this call: after a timeout or a dropped
        connection the service goes on, and :meth:`attach_service_request`
        collects the result given the request id (``on_accepted`` receives it
        as soon as the server has taken the request). Pass ``request_id`` (a
        UUID you mint) to know the id before submitting; submitting an id that
        names a request you already made rejoins it instead of starting
        another.

        Args:
            project_id: The UUID of the project
            service_id: The ID of the service to request
            data: The request data
            timeout: Timeout in seconds (default: 10.0)
            on_progress: Optional callback invoked with each progress payload
            request_id: Optional client-minted request id (a UUID)
            on_accepted: Optional callback invoked with the request id
            project_ids: Optional other projects the request is about. A
                delegating service's token is scoped to project_id and to
                those of these the requester can read, and nothing else.
            no_operation: If True, carry no open operation: the service's
                writes are a group of their own, not part of whatever
                operation this client has open.

        Returns:
            Service response
        """
        return svc.request_service(
            self._client, project_id, service_id, data, timeout, on_progress,
            request_id=request_id, on_accepted=on_accepted, project_ids=project_ids,
            no_operation=no_operation)

    def attach_service_request(self, project_id: str, request_id: str,
                               timeout: float = 10.0, on_progress=None) -> Any:
        """Rejoin a service request made earlier and await its result: the
        latest progress is replayed, then the result comes, or at once if the
        request already finished. Only the user who submitted it (or an
        admin). Raises :class:`PlaidAPIError` with status 404 when the request
        is unknown or expired (a finished request's result is kept for a
        while, not forever).

        Args:
            project_id: The UUID of the project
            request_id: The request id (from ``on_accepted`` or your own)
            timeout: Timeout in seconds (default: 10.0)
            on_progress: Optional callback invoked with each progress payload
        """
        return svc.attach_service_request(self._client, project_id, request_id, timeout, on_progress)

    def cancel_service_request(self, project_id: str, request_id: str) -> Any:
        """Ask the service to stop a request made earlier. The request still
        ends with whatever the service then reports, on the stream of whoever
        is awaiting it. 404 if unknown or expired, 409 once finished.

        Args:
            project_id: The UUID of the project
            request_id: The request id
        """
        return svc.cancel_service_request(self._client, project_id, request_id)


class ProjectsResource(_ConfigMethods, _Resource):
    _kind = 'projects'

    def get(self, id: str, *, as_of: str | None = None) -> Any:
        """Get a project by ID.

        ``file_usage`` has ``used_bytes``, what the project's files take
        together, its documents' recordings included, ``max_bytes``, what they
        may take (None for no limit), and ``own_limit``, whether an admin set
        that limit for this project (:meth:`set_files_limit`). A read with
        ``as_of`` has none.

        To fetch the project's document IDs and names, use ``list_documents``
        (the former ``include_documents`` param has been removed server-side).

        With ``as_of``, the project as it was at that instant, read from its
        history: its name, its settings, who held which role, its layers and
        the vocabularies it had linked. 404 when it did not exist then. A
        deleted project has no history.

        Args:
            id: The resource ID
            as_of: The moment to read at (ISO-8601 instant)
        """
        return self._request('GET', f'/api/v1/projects/{segment(id)}',
                             query_params={'as-of': as_of})

    def list(self) -> Any:
        """List all projects accessible to the current user.

        Transparently follows server-side pagination cursors and returns the
        full flat list.
        """
        return list_all(self._client, '/api/v1/projects')

    def list_page(self, *, limit: int | None = None, cursor: str | None = None) -> Any:
        """List one page of projects.

        Args:
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
        """
        return list_page(self._client, '/api/v1/projects',
                         limit=limit, cursor=cursor)

    def iter_pages(self, *, page_size: int = 1000):
        """Iterate over pages of projects, yielding each page's entries list.

        Args:
            page_size: Page size (1..1000)
        """
        return iter_pages(self._client, '/api/v1/projects',
                          page_size=page_size)

    def list_documents(self, id: str, *, as_of: str | None = None) -> Any:
        """List all documents (IDs and names) in a project.

        Transparently follows server-side pagination cursors and returns the
        full flat list. Replaces the removed ``include_documents`` param on
        ``get``.

        With ``as_of``, the documents the project held at that instant, those
        deleted since among them, each with the name, version and times it had
        then.

        Args:
            id: The project ID
            as_of: The moment to read at (ISO-8601 instant)
        """
        return list_all(self._client, f'/api/v1/projects/{segment(id)}/documents',
                        query={'as-of': as_of})

    def list_documents_page(self, id: str, *, limit: int | None = None,
                            cursor: str | None = None, as_of: str | None = None) -> Any:
        """List one page of a project's documents.

        With ``as_of``, the documents the project held at that instant, those
        deleted since among them, each with the name, version and times it had
        then.

        Args:
            id: The project ID
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
            as_of: The moment to read at (ISO-8601 instant)
        """
        return list_page(self._client, f'/api/v1/projects/{segment(id)}/documents',
                         limit=limit, cursor=cursor, query={'as-of': as_of})

    def iter_documents(self, id: str, *, page_size: int = 1000, as_of: str | None = None):
        """Iterate over pages of a project's documents, yielding each page's entries.

        With ``as_of``, the documents the project held at that instant, those
        deleted since among them, each with the name, version and times it had
        then.

        Args:
            id: The project ID
            page_size: Page size (1..1000)
            as_of: The moment to read at (ISO-8601 instant)
        """
        return iter_pages(self._client, f'/api/v1/projects/{segment(id)}/documents',
                          page_size=page_size, query={'as-of': as_of})

    def create(self, name: str, audit_message=None, *, id: str | None = None) -> Any:
        """Create a new project.

        Also registers the current user as a maintainer.

        Args:
            name: The name
            id: Optional. The id to create it under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
        """
        return self._request('POST', '/api/v1/projects',
                             body=_body_of(id=_UNSET if id is None else id, name=name), audit_message=audit_message)

    def update(self, id: str, name: str, audit_message=None) -> Any:
        """Update a project's name.

        Args:
            id: The resource ID
            name: The name
        """
        return self._request('PATCH', f'/api/v1/projects/{segment(id)}',
                             body=_body_of(name=name), audit_message=audit_message)

    def set_files_limit(self, id: str, max_bytes: int | None, audit_message=None) -> Any:
        """Set how much a project's files may take together, its documents'
        recordings included, and answer the project.

        Admins only: a maintainer is refused with a 403. A limit below what
        the files already take (the project's ``file_usage['used_bytes']``)
        deletes none of them, and refuses new ones until enough are deleted.

        Args:
            id: The project ID
            max_bytes: The limit in bytes, 0 for no limit, or None for the
                server's own setting
            audit_message: Audit message for this write
        """
        return self._request('PUT', f'/api/v1/projects/{segment(id)}/files-limit',
                             body={'max-bytes': max_bytes}, audit_message=audit_message)

    def delete(self, id: str, audit_message=None, timeout=_UNSET) -> Any:
        """Delete a project and everything in it, its own vocabularies
        included. This is irrecoverable. The project is gone when this
        returns, and what it holds is removed on the server afterwards.

        Refused (409) while another project links (borrows) one of its
        vocabularies, for everyone, admins included: the error's
        ``response_data`` counts those projects as ``'other-projects'`` and
        names none. What it would take is ``deletion(id)``.

        Args:
            id: The resource ID
            audit_message: Custom audit-log message.
            timeout: Per-request timeout in seconds, the client's own by
                default. ``None`` or 0 disables it.
        """
        return self._request('DELETE', f'/api/v1/projects/{segment(id)}',
                              audit_message=audit_message,
                              **_body_of(timeout=timeout))

    def deletion(self, id: str) -> Any:
        """What deleting a project would take beside its documents, without
        writing: ``{'vocabularies'}``, its own vocabularies as
        ``{'id', 'name'}`` by name.

        A read on its own route, never the delete. Answers the delete's
        refusals: 409 while another project borrows one of its vocabularies
        (``'other-projects'`` on the error's ``response_data``), 403 for
        someone who does not maintain it, 404 for a project being deleted.

        Args:
            id: The project ID
        """
        return self._request('GET', f'/api/v1/projects/{segment(id)}/deletion')

    def add_writer(self, id: str, user_id: str, audit_message=None) -> Any:
        """Set a user's access level to read and write for this project.

        Args:
            id: The resource ID
            user_id: The user ID
        """
        return self._request('POST', f'/api/v1/projects/{segment(id)}/writers/{segment(user_id)}', audit_message=audit_message)

    def remove_writer(self, id: str, user_id: str, audit_message=None) -> Any:
        """Remove a user's writer privileges for this project.

        Args:
            id: The resource ID
            user_id: The user ID
        """
        return self._request('DELETE', f'/api/v1/projects/{segment(id)}/writers/{segment(user_id)}', audit_message=audit_message)

    def add_reader(self, id: str, user_id: str, audit_message=None) -> Any:
        """Set a user's access level to read-only for this project.

        Args:
            id: The resource ID
            user_id: The user ID
        """
        return self._request('POST', f'/api/v1/projects/{segment(id)}/readers/{segment(user_id)}', audit_message=audit_message)

    def remove_reader(self, id: str, user_id: str, audit_message=None) -> Any:
        """Remove a user's reader privileges for this project.

        Args:
            id: The resource ID
            user_id: The user ID
        """
        return self._request('DELETE', f'/api/v1/projects/{segment(id)}/readers/{segment(user_id)}', audit_message=audit_message)

    def add_maintainer(self, id: str, user_id: str, audit_message=None) -> Any:
        """Assign a user as a maintainer for this project.

        Args:
            id: The resource ID
            user_id: The user ID
        """
        return self._request('POST', f'/api/v1/projects/{segment(id)}/maintainers/{segment(user_id)}', audit_message=audit_message)

    def remove_maintainer(self, id: str, user_id: str, audit_message=None) -> Any:
        """Remove a user's maintainer privileges for this project.

        Args:
            id: The resource ID
            user_id: The user ID
        """
        return self._request('DELETE', f'/api/v1/projects/{segment(id)}/maintainers/{segment(user_id)}', audit_message=audit_message)

    def audit(self, project_id: str, *, start_time: str | None = None,
              end_time: str | None = None,
              op_types=None, kinds=None) -> Any:
        """Get audit log for a project.

        Transparently follows server-side pagination cursors and returns the
        full flat list of audit entries. Each entry, and each of its ``ops``,
        says what kind of credential made it as ``credential``: ``login``,
        ``named-token`` or ``delegated`` (absent on older operations,
        ``service`` on some from 2026-10-06 to 2026-10-08), beside ``api_token`` (the named token's id and name)
        when there was one.

        Args:
            project_id: The project ID
            start_time: Start of time range
            end_time: End of time range
            op_types: Only return operations of these types, spelled as in an
                entry's ``op/type`` (e.g.
                ``['span-layer/create', 'span-layer/delete']``). An entry
                appears when one of its operations matches, carrying only the
                ones that did.
            kinds: Only the entries of operations of these kinds, as a list or
                comma-separated string (e.g. ``['review']``), each whole
        """
        return list_all(self._client, f'/api/v1/projects/{segment(project_id)}/audit',
                        query=_audit_query(start_time, end_time, op_types, kinds))

    def audit_page(self, project_id: str, *, start_time: str | None = None,
                   end_time: str | None = None,
                   op_types: Any = None, kinds: Any = None, order: str | None = None,
                   limit: int | None = None, cursor: str | None = None,
                   ops_limit: int | None = None, entry_id: str | None = None) -> Any:
        """One page of the same log, newest-first with ``order='desc'``.

        Use this rather than audit() wherever the caller wants the recent end
        of a log that may be long: audit() walks every page before it returns.

        Args:
            order: ``'desc'`` pages newest-first; a cursor belongs to the
                direction that produced it
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
            ops_limit: Keep only each entry's oldest N operations in
                ``ops`` (1..1000). ``op_count`` on every entry says how many
                it has
            entry_id: Read only this entry, not a page. An operation's id
                inside an entry reads that operation alone, its ``part_of``
                naming the entry
        """
        return list_page(self._client, f'/api/v1/projects/{segment(project_id)}/audit', limit=limit, cursor=cursor,
                         query=_audit_query(start_time, end_time, op_types, kinds, order=order,
                                            ops_limit=ops_limit, entry_id=entry_id))

    def my_last_edits(self, project_id: str) -> Any:
        """When you last wrote to each document in a project, as a
        ``{document_id: timestamp}`` dict.

        Documents you have never written to are absent. One request covers a
        whole document list.

        The response is NOT key-transformed: its keys are document ids, and
        recasing would mangle the hyphens in a UUID.

        Args:
            project_id: The project ID
        """
        return self._request('GET', f'/api/v1/projects/{segment(project_id)}/audit/last-edits',
                             skip_response_transform=True)

    def link_vocab(self, id: str, vocab_id: str, audit_message=None) -> Any:
        """Link (borrow) another project's vocabulary into this project.

        Its members read it and link their tokens to its entries, and change
        no entry. Needs a maintainer of this project who holds a role in the
        vocabulary's home project (403 otherwise). Linking a vocabulary to
        its own home writes nothing.

        Args:
            id: The resource ID
            vocab_id: The vocab layer ID
        """
        return self._request('POST', f'/api/v1/projects/{segment(id)}/vocabs/{segment(vocab_id)}', audit_message=audit_message)

    def unlink_vocab(self, id: str, vocab_id: str, audit_message=None) -> Any:
        """End a project's borrowing of a vocabulary, removing that project's
        links to its entries.

        Allowed to a maintainer of this project, and to a maintainer of the
        vocabulary's home project, who need not be able to read this one.
        Refused (409) for the vocabulary's own home. What it would remove is
        ``vocab_unlinking(id, vocab_id)``.

        Args:
            id: The resource ID
            vocab_id: The vocab layer ID
        """
        return self._request('DELETE', f'/api/v1/projects/{segment(id)}/vocabs/{segment(vocab_id)}', audit_message=audit_message)

    def vocab_unlinking(self, id: str, vocab_id: str) -> Any:
        """What unlinking a vocabulary from a project would remove, without
        writing: ``{'links'}``, the links in this project's documents to its
        entries, and nothing else about them.

        A read on its own route, never the unlink. The same people may ask as
        may unlink, and it answers the unlink's refusals (409 for the
        vocabulary's own home).

        Args:
            id: The project ID
            vocab_id: The vocab layer ID
        """
        return self._request('GET', f'/api/v1/projects/{segment(id)}/vocabs/{segment(vocab_id)}/unlinking')

    def notify(self, project_id: str, *, kind: str, title: str, to: Any, body: str | None = None,
               link: str | None = None, data: dict | None = None) -> Any:
        """Send a notice to members of a project, shown in the bell of every app.

        Maintainer or admin. Not audited, so it never joins an open operation.
        Returns ``{'count': n}``, the notices written. Each recipient keeps
        their 100 newest.

        Args:
            project_id: The project ID
            kind: Short name of what happened, chosen by the sender
                (``models.training-failed``), which an app may render itself
                from ``data`` (1..100 characters)
            title: Plain text, shown as sent by an app that does not know the
                kind (1..200 characters)
            to: ``'maintainers'`` (every active maintainer of the project) or
                a list of user ids, each a member of the project (400
                otherwise, and nothing is sent)
            body: Plain text (1..2000 characters)
            link: A path inside the apps that starts with one ``/``, such as
                ``/igt/projects/ID?tab=models``
            data: A small dict (at most 4096 bytes of JSON), passed verbatim
                (its keys are not re-cased)
        """
        # Verbatim, so ``data``'s keys reach every reader as written. The
        # other keys are one word each, so they need no re-casing.
        return self._request('POST', f'/api/v1/projects/{segment(project_id)}/notifications',
                             raw_body=_body_of(kind=kind, title=title,
                                           body=_UNSET if body is None else body,
                                           link=_UNSET if link is None else link,
                                           data=_UNSET if data is None else data, to=to),
                             no_operation=True)


class TextLayersResource(_ConfigMethods, _LayerMethods, _Resource):
    _kind = 'text-layers'

    def create(self, project_id: str, name: str, audit_message=None, *,
               id: str | None = None) -> Any:
        """Create a new text layer for a project.

        Args:
            project_id: The project ID
            name: The name
            id: Optional. The id to create it under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
        """
        return self._request('POST', '/api/v1/text-layers',
                             body=_body_of(id=_UNSET if id is None else id, project_id=project_id, name=name), audit_message=audit_message)


class VocabItemsResource(_MetadataMethods, _Resource):
    _kind = 'vocab-items'

    def get(self, id: str) -> Any:
        """Get a vocab item by ID.

        Args:
            id: The resource ID
        """
        return self._request('GET', f'/api/v1/vocab-items/{segment(id)}')

    def create(self, vocab_layer_id: str, form: str, metadata: Any = _UNSET, audit_message=None,
               *, id: str | None = None) -> Any:
        """Create a new vocab item.

        A writer or maintainer of the vocabulary's home project, whatever
        project the caller works in.

        Args:
            vocab_layer_id: The vocab layer ID
            form: The vocab item form
            metadata: Metadata map. Omit to leave unset; pass ``None`` to send
                JSON null.
            id: Optional. The id to create it under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
        """
        return self._request('POST', '/api/v1/vocab-items',
                             body=_body_of(id=_UNSET if id is None else id, vocab_layer_id=vocab_layer_id, form=form, metadata=metadata), audit_message=audit_message)

    def update(self, id: str, form: str, audit_message=None) -> Any:
        """Update a vocab item's form.

        A document read carries the entry's form on every link to it, so a
        rename restates those documents: each has its version bumped, and a
        strict-mode client picks up their new versions from the response. A
        maintainer of the vocabulary's home project only.

        Args:
            id: The resource ID
            form: The vocab item form
        """
        return self._request('PATCH', f'/api/v1/vocab-items/{segment(id)}',
                             body=_body_of(form=form), audit_message=audit_message)

    def delete(self, id: str, audit_message=None, expected_link_count: int = None) -> Any:
        """Delete a vocab item, and every link to it.

        Every document holding one of those links has its version bumped, and a
        strict-mode client picks up their new versions from the response. A
        maintainer of the vocabulary's home project only.

        Args:
            id: The resource ID
            expected_link_count: The number of links the caller showed. The
                delete is refused with a 409 when the entry has any other
                number of links by then.
        """
        return self._request('DELETE', f'/api/v1/vocab-items/{segment(id)}',
                             query_params={'expected-link-count': expected_link_count},
                             audit_message=audit_message)

    def bulk_create(self, body: list, audit_message=None) -> dict:
        """Create multiple vocab items in a single operation.

        Entries may target different vocabularies of one home project (400
        when their homes differ); the user must be a writer or maintainer of
        that project. Each entry is a dict with keys ``vocab_layer_id``,
        ``form``, and optional ``metadata``.

        Args:
            body: The vocab items to create

        Returns:
            ``{"ids": [...]}`` — the created item IDs, in input order. (All
            bulk_create endpoints share this shape; bulk_delete returns no body.)
        """
        return self._request('POST', '/api/v1/vocab-items/bulk', body=body, audit_message=audit_message)

    def bulk_update(self, body: list, audit_message=None) -> dict:
        """Update many vocab items in a single operation: set forms and/or
        patch metadata.

        Each entry is a dict with ``id`` and either or both of ``form`` (set
        only when the key is present) and ``metadata`` (a list of metadata
        ops, as for ``patch_metadata``). The entries may lie in several
        vocabularies of one home project (400 when their homes differ); the
        user must be a writer of that project, and a maintainer of it when a
        form changes. An unknown id
        refuses the whole update, and an id may appear only once. Only an
        entry whose form really changes restates the documents linking it,
        and a strict-mode client picks up their new versions from the
        response.

        Args:
            body: The vocab item updates

        Returns:
            ``{"count": n}`` — how many vocab items were updated.
        """
        return self._request('PATCH', '/api/v1/vocab-items/bulk', body=body, audit_message=audit_message)

    def bulk_delete(self, body: list, audit_message=None) -> Any:
        """Delete multiple vocab items in a single operation. Provide a list of IDs.

        Each item's descendant vocab links are deleted too. All must be in
        vocabularies of one home project (400 when their homes differ), and
        only a maintainer of that project may delete them. Every document
        holding one of those links has its version bumped, and a strict-mode
        client picks up their new versions from the response.

        Args:
            body: The vocab item IDs to delete
        """
        return self._request('DELETE', '/api/v1/vocab-items/bulk', body=body, audit_message=audit_message)

    def merge(self, survivor_id: str, loser_ids: list, audit_message=None) -> Any:
        """Merge entries into this one, in one operation.

        Every link to a loser moves to the survivor (keeping its id and
        metadata), except a link on words the survivor is already linked to,
        which is deleted, and then the losers are deleted. Links are read when
        the merge runs, so one made after the caller looked moves too. Every
        loser must be in the survivor's vocabulary, and a loser that is already
        gone is skipped, so a repeated merge changes nothing. Metadata naming a
        loser by its id, in the vocabulary's other entries and in the documents
        of every project it is linked to, is rewritten to name the survivor. A
        reference to a loser in the survivor's own metadata is the caller's to
        rewrite, in the same batch. Needs maintainer rights on the
        vocabulary's home project.

        Args:
            survivor_id: The entry that stays
            loser_ids: The entries merged into it

        Returns:
            ``{'moved': n, 'duplicates': n, 'removed': [ids]}``
        """
        return self._request('POST', f'/api/v1/vocab-items/{segment(survivor_id)}/merge',
                             body={'losers': list(loser_ids)}, audit_message=audit_message)

class RelationLayersResource(_ConfigMethods, _LayerMethods, _ConstraintMethods, _ValueSetMethods, _Resource):
    _kind = 'relation-layers'

    def create(self, span_layer_id: str, name: str, audit_message=None, *,
               id: str | None = None) -> Any:
        """Create a new relation layer.

        Args:
            span_layer_id: The span layer ID
            name: The name
            id: Optional. The id to create it under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
        """
        return self._request('POST', '/api/v1/relation-layers',
                             body=_body_of(id=_UNSET if id is None else id, span_layer_id=span_layer_id, name=name), audit_message=audit_message)


class TokensResource(_MetadataMethods, _Resource):
    _kind = 'tokens'

    def get(self, token_id: str) -> Any:
        """Get a token.

        Args:
            token_id: The token ID
        """
        return self._request('GET', f'/api/v1/tokens/{segment(token_id)}')

    def create(self, token_layer_id: str, text: str, begin: int, end: int, *,
               precedence: Any = _UNSET, metadata: Any = _UNSET, audit_message=None,
               id: str | None = None) -> Any:
        """Create a new token in a token layer.

        Tokens define text substrings using ``begin`` and ``end`` offsets.
        Tokens may be zero-width and may overlap. For tokens sharing the
        same ``begin``, ``precedence`` controls the linear ordering.

        Offsets are 0-based indices in Unicode CODE POINTS (not UTF-16 code
        units or bytes): a supplementary-plane character (emoji, SMP script)
        counts as one. Python ``str`` is code-point native, so ``len(s)`` and
        ``s[begin:end]`` already give the right offsets and surface.

        Args:
            token_layer_id: The token layer ID
            text: The text ID
            begin: Start offset, inclusive (Unicode code points)
            end: End offset, exclusive (Unicode code points)
            precedence: Ordering precedence. Omit to leave unset; pass ``None``
                to send JSON null.
            metadata: Metadata map. Omit to leave unset; pass ``None`` to send
                JSON null.
            id: Optional. The id to create it under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
        """
        return self._request('POST', '/api/v1/tokens',
                             body=_body_of(id=_UNSET if id is None else id, token_layer_id=token_layer_id, text=text,
                                           begin=begin, end=end, precedence=precedence,
                                           metadata=metadata), audit_message=audit_message)

    def update(self, token_id: str, *, begin: Any = _UNSET, end: Any = _UNSET,
               precedence: Any = _UNSET, audit_message=None) -> Any:
        """Update a token's ``begin``, ``end``, or ``precedence``.

        ``precedence`` distinguishes three cases: omit it to leave the value
        unchanged; pass an int to set it; pass ``None`` explicitly to CLEAR it
        (revert to no explicit ordering) -- the server reads key-presence, not
        non-nil-ness, so a sent JSON ``null`` is an explicit clear.
        ``begin``/``end`` are left unchanged when omitted.

        Args:
            token_id: The token ID
            begin: New start offset, inclusive (Unicode code points). Omit to leave unchanged.
            end: New end offset, exclusive (Unicode code points). Omit to leave unchanged.
            precedence: Ordering precedence. Omit to leave unchanged; pass an
                int to set; pass ``None`` explicitly to CLEAR it (revert to no
                explicit ordering).
        """
        return self._request('PATCH', f'/api/v1/tokens/{segment(token_id)}',
                             body=_body_of(begin=begin, end=end, precedence=precedence), audit_message=audit_message)

    def delete(self, token_id: str, audit_message=None) -> Any:
        """Delete a token and remove it from any spans.

        If this causes a span to have no remaining tokens, the span will
        also be deleted.

        Args:
            token_id: The token ID
        """
        return self._request('DELETE', f'/api/v1/tokens/{segment(token_id)}', audit_message=audit_message)

    def bulk_create(self, body: list, audit_message=None) -> dict:
        """Create multiple tokens in a single operation.

        Args:
            body: The request body

        Returns:
            ``{"ids": [...]}`` — the created token IDs, in input order.
        """
        return self._request('POST', '/api/v1/tokens/bulk', body=body, audit_message=audit_message)

    def bulk_delete(self, body: list, audit_message=None) -> Any:
        """Delete multiple tokens in a single operation. Provide a list of IDs.

        Args:
            body: The request body
        """
        return self._request('DELETE', '/api/v1/tokens/bulk', body=body, audit_message=audit_message)

    def bulk_update(self, body: list, audit_message=None) -> dict:
        """Patch the metadata of many tokens in a single operation.

        Args:
            body: A list of ``{"id": ..., "metadata": [...]}`` objects; each
                ``metadata`` is a list of metadata ops, as for ``patch_metadata``. The
                tokens may lie in several documents of one project. Every document
                touched has its version bumped, and every new version comes back
                in ``X-Document-Versions`` (past fifty documents, only their
                number, in ``X-Document-Versions-Omitted``). A ``document-version`` precondition is
                accepted only when every entry lies in one document. An unknown id
                refuses the whole update.

        Returns:
            ``{"count": n}``, how many tokens were updated.
        """
        return self._request('PATCH', '/api/v1/tokens/bulk', body=body, audit_message=audit_message)

    def split(self, token_id: str, position: int, audit_message=None,
              *, id: str | None = None, keep: str | None = None) -> Any:
        """Split a token at a Unicode code-point offset.

        The original token becomes the left half (keeping its ID, spans, and
        vocab-links), or the right half with ``keep='right'``; a new token is
        created for the other half and its ID is returned. ``position`` must
        be strictly between the token's begin and end.
        A relation layer whose relations must stay inside one token of this
        layer declares a same-ancestor constraint, and the server deletes the
        relations the split leaves crossing in the same transaction.

        Args:
            token_id: The token ID
            position: Code-point offset to split at (strictly between begin and end)
            id: Optional. The id to create the new token under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
            keep: Optional. The half the original token (its id, spans,
                vocab-links, comments and metadata) stays on, ``'left'`` by
                default. With ``'right'`` the new token, whose id is answered,
                is the left half.
        """
        return self._request('POST', f'/api/v1/tokens/{segment(token_id)}/split',
                             body=_body_of(id=_UNSET if id is None else id,
                                           keep=_UNSET if keep is None else keep, position=position),
                             audit_message=audit_message)

    def merge(self, token_id: str, other_token_id: str, audit_message=None) -> Any:
        """Merge two tokens.

        The left token (smaller ``begin``) survives with the combined extent;
        the right is deleted and its spans and vocab-links are reparented to the
        left. On partitioning layers the two tokens must be adjacent; on
        non-overlapping layers the merged extent must not engulf a third token.

        Args:
            token_id: The anchor token ID
            other_token_id: The other token to merge in
        """
        return self._request('POST', f'/api/v1/tokens/{segment(token_id)}/merge',
                             body=_body_of(other_token_id=other_token_id), audit_message=audit_message)

    def shift(self, token_id: str, *, begin: Any = _UNSET, end: Any = _UNSET, audit_message=None) -> Any:
        """Shift a token's boundary.

        On partitioning layers the adjacent token is auto-adjusted to preserve
        the partition; on non-overlapping layers the shift is rejected if it
        would create an overlap.

        Args:
            token_id: The token ID
            begin: New start offset, inclusive (Unicode code points). Omit to leave unchanged.
            end: New end offset, exclusive (Unicode code points). Omit to leave unchanged.
        """
        return self._request('POST', f'/api/v1/tokens/{segment(token_id)}/shift',
                             body=_body_of(begin=begin, end=end), audit_message=audit_message)


class ServerFacts:
    """``GET /info`` as a client last read it, and whether it may be out of
    date. The limits change only when the server restarts with another
    configuration, and a restart always drops this client's streams, so a
    stream that drops marks the facts stale and the next stream to open reads
    them again (:meth:`PlaidClient._note_stream_opened`). A 413 from a
    user-data write reads them again too. A service hands its facts to the
    clients it makes for its requesters, so a turn reads none of its own.
    """

    def __init__(self):
        self.info: Any = None
        self.stale = False
        self.lock = threading.Lock()


class ServerResource(_Resource):
    """Server-level facts. Read once, and again only when they may have
    changed: after this client's connection to the server was lost and came
    back, or after the server refused a user-data write as too large. A caller
    asking "will this file be accepted" does not pay a round trip to find out.
    """

    def info(self) -> Any:
        """This server's version and the limits it enforces. Sizes are in
        bytes. Unauthenticated."""
        facts = self._client._server_facts
        with facts.lock:
            if facts.info is None:
                # Only a success is kept: a client that starts before the
                # server is up would otherwise never see the limits at all.
                facts.info = self._request('GET', '/api/v1/info')
            return facts.info

    def limits(self) -> Any:
        """Just the limits, which is what a caller almost always wants."""
        return self.info()['limits']

    def refresh(self) -> Any:
        """Read ``GET /info`` again and answer it. The facts known before are
        kept when the server does not answer, and the error is raised."""
        facts = self._client._server_facts
        with facts.lock:
            facts.info = self._request('GET', '/api/v1/info')
            facts.stale = False
            return facts.info

    def health(self) -> Any:
        """Liveness, version and database size.

        Unauthenticated, and served outside the REST router at ``/health``, so
        it answers even when the API is refusing requests. Never cached — the
        point is that it is current.
        """
        return self._request('GET', '/health')


class AuthResource(_Resource):
    """The signed-in user's sign-ins. Signing in is :meth:`PlaidClient.login`,
    which makes the client."""

    def logout_everywhere(self) -> None:
        """End every sign-in of this user on every device: each browser tab,
        script and service holding one of the user's sign-in tokens is refused
        from now on, this client included. Named API tokens are not affected
        (revoke one with ``api_tokens.revoke``). To sign out of one tab only,
        discard its token instead. A signal rather than project data: made on
        a batch it still goes out at once, and it never joins an operation.
        """
        self._request('POST', '/api/v1/logout', out_of_band=True)


class AdminResource(_Resource):
    """Instance-wide operations, for whoever runs the server. Admin only.

    These endpoints report freely and write almost never. The three writes —
    ``backup``, ``clear_rate_limits`` and ``release_lock`` — can only unblock
    something: take an extra snapshot, forget recorded failures, drop an
    advisory lock that expires on its own within a minute anyway. Nothing here
    edits configuration or deletes data.
    """

    def server(self) -> Any:
        """Everything about the server in one read.

        Version, the ``commit`` the build was made from (None in a run from
        source) and JVM uptime, database size, per-table row counts and the
        migrations applied (``database.migrations``: ``applied``, ``latest``),
        media directory usage, backup configuration, the backups on disk and how the
        last run since the server started ended (``backup.last_run``: ``at``,
        ``ok``, ``scheduled``), and the settings an operator gets asked to
        confirm. Carries no secrets. Runs a
        count per table and walks the media directory, so call it when someone
        asks, not on a timer.
        """
        return self._request('GET', '/api/v1/admin/server')

    def backup(self) -> Any:
        """Take a database backup right now, outside the nightly schedule.

        Returns the backup block, with ``ok`` true, once the backup is
        written. A backup the server could not write raises
        :class:`PlaidAPIError` with status 500, and its ``response_data`` is
        the backup block with ``ok`` false (the reason is in the server log).
        Uses VACUUM INTO, which only reads, so it is safe while people are
        working.

        The server answers once the backup is written, which takes minutes on
        a large database, so this waits up to ``BACKUP_TIMEOUT_S`` (30
        minutes) rather than the client's usual timeout. A proxy in front of
        the server may still give up first (a 504): the backup goes on, and
        its file shows in ``server()['backup']['backups']`` once it is written.

        out_of_band, as every admin action on the server itself is: none of
        them writes project data (see the note at the top of http.py).
        """
        return self._request('POST', '/api/v1/admin/backup', out_of_band=True,
                             timeout=BACKUP_TIMEOUT_S)

    def locks(self) -> Any:
        """Documents currently held by an editing lock, with who holds each
        and when it expires on its own (epoch milliseconds).

        Each entry carries ``document_id``, ``document_name``, ``project_id``,
        ``project_name``, ``user_id``, ``user_name`` (the holder's display
        name) and ``expires_at``. A name is None when its record is gone.
        """
        return self._request('GET', '/api/v1/admin/locks')

    def release_lock(self, document_id: str) -> Any:
        """Drop the lock on a document whoever holds it. Idempotent.

        For a client that went away without releasing one, which otherwise
        leaves the document unwritable until the lock expires.

        Args:
            document_id: The document to unlock
        """
        return self._request('DELETE', f'/api/v1/admin/locks/{segment(document_id)}',
                             out_of_band=True)

    def rate_limits(self) -> Any:
        """Live login and invite rate-limit buckets: the address, the account
        where there is one, failures inside the window, the limit, and whether
        it is currently blocking."""
        return self._request('GET', '/api/v1/admin/rate-limits')

    def clear_rate_limits(self, *, ip: str | None = None,
                          user_id: str | None = None) -> Any:
        """Forget recorded rate-limit failures. Only ever unblocks.

        Args:
            ip: Clear only this address; omit to clear every bucket
            user_id: Narrow to one account on that address
        """
        return self._request('DELETE', '/api/v1/admin/rate-limits',
                             query_params={'ip': ip, 'user-id': user_id},
                             out_of_band=True)

    def logs(self, *, limit: int | None = None, q: str | None = None,
             level: str | None = None, status: str | None = None,
             user: str | None = None, method: str | None = None) -> Any:
        """What the server has logged, structured and filtered.

        Read from an in-memory buffer kept whether or not a log file is
        configured. ``requests`` is one entry per HTTP request (method, path,
        status, duration, and who made it), ``events`` is everything else,
        with a stack trace where there was one. They are buffered separately
        so a burst of requests cannot evict an error. Both come newest first,
        ``matched`` counts what passed the filters, and request ``stats``
        describe the filtered set. Covers Plaid's own log stream since the
        last restart: for library messages and older history, see
        :meth:`log_file`.

        Args:
            limit: Max entries per kind (default 200, max 2000)
            q: Substring of any field, case-insensitive
            level: Minimum level for events, e.g. ``"warn"``
            status: ``"2xx"``..``"5xx"``, an exact code, or ``"failures"``
            user: Only requests made by this account
            method: Only requests with this HTTP method
        """
        return self._request('GET', '/api/v1/admin/logs',
                             query_params={'limit': limit, 'q': q,
                                           'level': level, 'status': status,
                                           'user': user, 'method': method})

    def log_file(self, *, lines: int | None = None) -> Any:
        """The tail of the configured log file, as text lines.

        The only place third-party library messages (connection pool, SQLite
        driver, HTTP server) and anything from before the last restart can be
        read. Returns an ``error`` string instead of lines when no log file is
        configured or it does not exist yet. The server also logs to stdout,
        where a file is not required.

        Args:
            lines: How many lines (default 200, max 2000)
        """
        return self._request('GET', '/api/v1/admin/logs/file',
                             query_params={'lines': lines})

    def user_data(self, *, prefix: str | None = None, pattern: str | None = None,
                  include_values: bool = False) -> Any:
        """Private user-data entries across every account, each with its ``user_id``.

        ``/users/<user_id>/data`` has always been owner-or-admin; this is the
        same reach across accounts at once. Transparently follows server-side
        pagination cursors and returns the full flat list, ordered by
        (user, key).

        Args:
            prefix: Only keys starting with this literal head
            pattern: Only keys matching this GLOB (``*`` any run, ``?`` one
                character) — the way to ask for a key convention identified by
                a segment in the middle, e.g. ``igt:assistant:*:meta:*``
            include_values: Also return each entry's value, recased like any
                other body (see ``user_data.put``)
        """
        return list_all(self._client, '/api/v1/admin/user-data',
                        query={'prefix': prefix, 'pattern': pattern,
                               'include-values': include_values or None})

    def user_data_page(self, *, prefix: str | None = None, pattern: str | None = None,
                       include_values: bool = False, limit: int | None = None,
                       cursor: str | None = None) -> Any:
        """One page of private user-data entries across accounts.

        Args:
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
        """
        return list_page(self._client, '/api/v1/admin/user-data', limit=limit, cursor=cursor,
                         query={'prefix': prefix, 'pattern': pattern,
                                'include-values': include_values or None})

    def user_data_sizes(self) -> Any:
        """How much private user data each account holds: one entry per
        account with any, ``{user_id, entries, bytes}``, the number of entries
        and their total size in bytes (the stored JSON, UTF-8). Assistant
        conversations and their attachments are kept there. Admin only."""
        return self._request('GET', '/api/v1/admin/user-data/sizes')['entries']

    def jobs(self) -> Any:
        """Every project's assistant jobs, newest first, each as a project's
        job list gives it (no documents, no report, ``document_count``) with
        ``project_name``, the name of its project. Transparently follows
        server-side pagination cursors and returns the full flat list. Admin
        only."""
        return list_all(self._client, '/api/v1/admin/jobs')

    def jobs_page(self, *, limit: int | None = None, cursor: str | None = None) -> Any:
        """One page of every project's assistant jobs, newest first. Admin only.

        Args:
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
        """
        return list_page(self._client, '/api/v1/admin/jobs', limit=limit, cursor=cursor)


class AuditResource(_Resource):
    """The audit log across every project, and the per-user aggregate.

    Per-project, per-document and per-user reads live on their own resources
    (``projects.audit``, ``documents.audit``, ``users.audit``). What is here is
    the unscoped feed and the tally, which are the two shapes a dashboard
    wants.
    """

    def list(self, *, start_time: str | None = None, end_time: str | None = None,
             op_types: Any = None, kinds: Any = None) -> Any:
        """The audit log across every project, oldest first. Admin only.

        Same fold, window and op-type filter as the per-project read, with the
        entity scope dropped. Transparently follows server-side pagination
        cursors and returns the full flat list.

        Args:
            start_time: Only operations at or after this instant
            end_time: Only operations at or before this instant
            op_types: Only these op types, as a list or comma-separated string
                (e.g. ``['span-layer/create']``). An entry appears when one of
                its operations matches, carrying only the ones that did.
            kinds: Only the entries of operations of these kinds, as a list or
                comma-separated string (e.g. ``['review']``), each whole
        """
        return list_all(self._client, '/api/v1/audit',
                        query=_audit_query(start_time, end_time, op_types, kinds))

    def list_page(self, *, start_time: str | None = None, end_time: str | None = None,
                  op_types: Any = None, kinds: Any = None, order: str | None = None,
                  limit: int | None = None, cursor: str | None = None,
                  ops_limit: int | None = None, entry_id: str | None = None) -> Any:
        """One page of the instance-wide audit log. Admin only.

        Args:
            order: ``'desc'`` pages newest-first, which is what a feed wants;
                a cursor belongs to the direction that produced it
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
            ops_limit: Keep only each entry's oldest N operations in
                ``ops`` (1..1000). ``op_count`` on every entry says how many
                it has
            entry_id: Read only this entry, not a page. An operation's id
                inside an entry reads that operation alone, its ``part_of``
                naming the entry
        """
        return list_page(self._client, '/api/v1/audit', limit=limit, cursor=cursor,
                         query=_audit_query(start_time, end_time, op_types, kinds, order=order,
                                            ops_limit=ops_limit, entry_id=entry_id))

    def iter_pages(self, *, start_time: str | None = None, end_time: str | None = None,
                   op_types: Any = None, kinds: Any = None, page_size: int = 1000):
        """Iterate the instance-wide audit log page by page. Admin only.

        """
        return iter_pages(self._client, '/api/v1/audit', page_size=page_size,
                          query=_audit_query(start_time, end_time, op_types, kinds))

    def changes(self, entry_id: str, *, document_id: str | None = None,
                vocab_layer_id: str | None = None) -> Any:
        """What one audit entry changed, row by row, following every page.

        Every row of a document or a vocabulary the entry's operations wrote,
        with the row just before the entry's first write to it (``before``,
        absent when the entry made it) and just after its last (``after``,
        absent when the entry deleted it), each the entity a document or
        vocabulary read serves. ``changed_since`` says an operation after the
        entry changed the row, ``changed_between`` that one outside it did
        between the entry's first and last write. A row that shows the same
        before and after is left out, and so is a row of a document or
        vocabulary the caller cannot read.

        Args:
            entry_id: An entry's ``id`` (a group, a batch or one operation), or
                an operation's id inside one, for what that operation alone changed
            document_id: Only the rows of this document
            vocab_layer_id: Only the rows of this vocabulary
        """
        return list_all(self._client, f'/api/v1/audit/entries/{segment(entry_id)}/changes',
                        query={'document-id': document_id, 'vocab-layer-id': vocab_layer_id})

    def changes_page(self, entry_id: str, *, document_id: str | None = None,
                     vocab_layer_id: str | None = None, limit: int | None = None,
                     cursor: str | None = None, ceiling: int | None = None) -> Any:
        """One page of the same rows, in a fixed order that later writes do
        not disturb. With ``ceiling``, the first page (no ``cursor``) also has
        ``over``: whether the entry wrote more than ``ceiling`` rows there in
        documents and vocabularies the caller may read, counted before the rows
        that show no change are left out, so a reader can stop at the first
        page of an entry too large to show.

        Args:
            entry_id: An entry's ``id``, or an operation's id inside one
            document_id: Only the rows of this document
            vocab_layer_id: Only the rows of this vocabulary
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
            ceiling: A row count the first page says the entry is ``over`` or not
        """
        return list_page(self._client, f'/api/v1/audit/entries/{segment(entry_id)}/changes',
                         limit=limit, cursor=cursor,
                         query={'document-id': document_id, 'vocab-layer-id': vocab_layer_id,
                                'ceiling': ceiling})

    def undo(self, entry_id: str, *, dry_run: bool = False, document_id: str | None = None,
             vocab_layer_id: str | None = None) -> Any:
        """Undo one audit entry, as one operation.

        Every row the entry wrote is put back as it was just before it, in its
        documents and its vocabularies together. A row it made is deleted, one
        it deleted comes back under its old id, one it changed is set back. A
        row someone wrote since, built on, or that cannot come back is left as
        it is and listed under ``skipped`` with its reason (``changed-since``,
        ``changed-between``, ``not-permitted``, ``locked``, ``not-undone``,
        ``built-on``, ``needs``, ``text-changed-since``, ``name-taken``,
        ``place-taken``, ``does-not-fit``, ``value-not-allowed``). A row in a
        document or vocabulary the caller cannot read is neither counted nor
        listed: ``skipped_unreadable`` says only how many of them are left.
        Changes to a project, its
        layers, a vocabulary's name or settings, users and memberships are not
        undone: ``not_undone`` lists the entry's operations that made them.
        Undoing an entry again finds nothing left and writes nothing. The undo
        is itself an entry (``operation``), so it can be undone in turn, except
        a job's undo (``jobs.undo``), which is final: its entry or operation
        is refused 422 with code ``job-undo-final``, dry or not, and nothing
        is written.
        Maintainers only, row by row: a row of a document needs its project's
        maintainer, an entry its vocabulary's home's. It holds the write lock
        for its whole run, as a batch does, so it waits as long as a batch
        (``batch_timeout``), and a lost answer is sent again under its
        Idempotency-Key, which answers the stored summary and undoes nothing
        twice.

        Args:
            entry_id: An entry's ``id``: a group, a batch or one operation
            dry_run: Write nothing and say what would be done
            document_id: Only the rows of this document
            vocab_layer_id: Only this vocabulary's entries and the links that
                name one of them
        """
        return self._request('POST', f'/api/v1/audit/entries/{segment(entry_id)}/undo',
                             query_params={'dry-run': 'true' if dry_run else None,
                                           'document-id': document_id,
                                           'vocab-layer-id': vocab_layer_id},
                             timeout=self._client.batch_timeout,
                             # An entry of its own, never part of an open
                             # logical operation (as the JS client).
                             no_operation=True)

    def undo_entries(self, entry_ids: list, *, dry_run: bool = False) -> Any:
        """Undo several audit entries as ONE operation.

        ``undo``'s summary, with ``entries`` in place of ``entry``: the rows
        of all of them, each put back as it was before the earliest of them
        wrote it. Its dry run is exact where one undo per entry is not (each
        would see the others' rows as built on). The same access row by row
        and the same limit over all the rows (413). A job is undone with
        ``jobs.undo``. A list naming a job's undo is refused whole, 422
        ``job-undo-final``.

        Args:
            entry_ids: The entries' ids
            dry_run: Write nothing and say what would be done
        """
        return self._request('POST', '/api/v1/audit/undo', body={'entries': list(entry_ids)},
                             query_params={'dry-run': 'true' if dry_run else None},
                             timeout=self._client.batch_timeout, no_operation=True)

    def tally(self, *, project_id: str | None = None, user_id: str | None = None,
              start_time: str | None = None, end_time: str | None = None,
              daily: bool | None = None) -> Any:
        """Per-user activity counts.

        ``changes`` is the number of logical actions, folded the way the audit
        feed folds them, so one "Confirm word analysis" counts once however
        many rows it wrote; ``operations`` is the unfolded row count.
        ``delegated_changes`` is how many of those changes a job or a service
        made for the person, on a delegated token. Only
        users who did something appear — subtract from the roster you already
        hold to find the ones who did not.

        With ``project_id``, scoped to that project and open to its
        maintainers. Without one, instance-wide and admin only.

        Args:
            project_id: Scope to one project
            user_id: Only this person's row
            start_time: Only count at or after this instant
            end_time: Only count at or before this instant
            daily: Also return ``by_day``, a list of ``{date, changes}`` per
                user, oldest first, at the cost of a second grouped scan
        """
        path = (f'/api/v1/projects/{segment(project_id)}/audit/tally' if project_id
                else '/api/v1/audit/tally')
        result = self._request('GET', path,
                               query_params={'user-id': user_id, 'start-time': start_time,
                                             'end-time': end_time, 'daily': daily})
        return result['entries']


class AnnouncementsResource(_Resource):
    """Messages a server admin posts to every user of the server, such as a
    notice of upcoming downtime.

    Any signed-in user lists and reads them and marks them read for
    themselves. Only an admin creates, updates or deletes one. Each answer
    carries ``read`` and ``read_at``, the caller's own read state, which the
    server keeps. ``body`` is Markdown, and ``important`` asks the apps to show
    one in a dialog once per user.

    The list leaves out an announcement whose ``expires_at`` has passed unless
    ``include_expired`` is given. A read by id finds it either way. Writes are
    not audited, so they never join an open operation."""

    def list(self, *, include_expired: bool | None = None) -> Any:
        """List announcements, newest first.

        Transparently follows server-side pagination cursors and returns the
        full flat list.

        Args:
            include_expired: Include expired announcements too
        """
        return list_all(self._client, '/api/v1/announcements',
                        query={'include-expired': include_expired})

    def list_page(self, *, limit: int | None = None, cursor: str | None = None,
                  include_expired: bool | None = None) -> Any:
        """List one page of announcements, newest first.

        Args:
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
            include_expired: Include expired announcements too
        """
        return list_page(self._client, '/api/v1/announcements', limit=limit, cursor=cursor,
                         query={'include-expired': include_expired})

    def iter_pages(self, *, page_size: int = 1000, include_expired: bool | None = None):
        """Iterate announcements page by page, newest first, yielding each page's entries.

        Args:
            page_size: Per-request page size
            include_expired: Include expired announcements too
        """
        return iter_pages(self._client, '/api/v1/announcements', page_size=page_size,
                          query={'include-expired': include_expired})

    def get(self, announcement_id: str) -> Any:
        """Read one announcement, expired or not, with the caller's read state."""
        return self._request('GET', f'/api/v1/announcements/{segment(announcement_id)}')

    def create(self, title: str, body: str, *, important: bool | None = None,
               expires_at: str | None = None, id: str | None = None) -> Any:
        """Post an announcement to every user of the server. Admin only.

        Args:
            title: Plain text (1..200 characters)
            body: Markdown (1..20000 characters)
            important: Ask the apps to show it in a dialog once per user
            expires_at: An ISO-8601 instant after which the list leaves it out
            id: Optional. The id to create it under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), so a create sent again after
                its answer was lost lands once (409 with ``id_taken`` when the
                id was used before).
        """
        return self._request('POST', '/api/v1/announcements',
                             body=_body_of(id=_UNSET if id is None else id, title=title, body=body,
                                           important=_UNSET if important is None else important,
                                           expires_at=_UNSET if expires_at is None else expires_at),
                             no_operation=True)

    def update(self, announcement_id: str, *, title: Any = _UNSET, body: Any = _UNSET,
               important: Any = _UNSET, expires_at: Any = _UNSET) -> Any:
        """Change an announcement. Admin only.

        A field left out is unchanged, and ``expires_at=None`` clears the
        expiry. Read state is kept.

        Args:
            announcement_id: The announcement to change
            title: The new title
            body: The new Markdown body
            important: Whether the apps show it in a dialog
            expires_at: A new expiry, or None to clear it
        """
        return self._request('PATCH', f'/api/v1/announcements/{segment(announcement_id)}',
                             body=_body_of(title=title, body=body, important=important,
                                           expires_at=expires_at),
                             no_operation=True)

    def delete(self, announcement_id: str) -> Any:
        """Delete an announcement and every user's read state for it. Admin only."""
        return self._request('DELETE', f'/api/v1/announcements/{segment(announcement_id)}',
                             no_operation=True)

    def mark_read(self, announcement_id: str) -> Any:
        """Mark an announcement read for the caller.

        The first call records the time, and calling it again changes
        nothing. Returns the announcement.
        """
        return self._request('POST', f'/api/v1/announcements/{segment(announcement_id)}/read',
                             no_operation=True)


def _notice_of(raw):
    """A notice with its ``data`` verbatim, as ``metadata`` is, so its keys
    read the same in every client. The rest is re-cased as usual. Anything
    else (a batch's answer) is passed on as it came."""
    if not isinstance(raw, dict) or 'notification/data' not in raw:
        return raw
    rest = {k: v for k, v in raw.items() if k != 'notification/data'}
    return {**transform_response(rest), 'data': raw['notification/data']}


def _notice_page_of(raw):
    if not isinstance(raw, dict) or not isinstance(raw.get('entries'), list):
        return transform_response(raw)
    return {**transform_response({**raw, 'entries': []}),
            'entries': [_notice_of(e) for e in raw['entries']]}


class NotificationsResource(_Resource):
    """The caller's own notices, shown in the bell of every app.

    A project's maintainer or an admin sends them (``projects.notify``). Each
    person lists, marks read and deletes only their own: another person's
    notice is 404. Each answer carries ``read`` and ``read_at``, and
    ``project_name``, the name of its project. A person keeps their 100
    newest. Writes are not audited, so they never join an open operation."""

    def list(self) -> Any:
        """List the caller's notices, newest first.

        Transparently follows server-side pagination cursors and returns the
        full flat list.
        """
        return list_all(self._client, '/api/v1/notifications', decode=_notice_page_of)

    def list_page(self, *, limit: int | None = None, cursor: str | None = None) -> Any:
        """List one page of the caller's notices, newest first.

        The page also carries ``unread_count``, how many of all the caller's
        notices are unread.

        Args:
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
        """
        return list_page(self._client, '/api/v1/notifications', limit=limit, cursor=cursor,
                         decode=_notice_page_of)

    def iter_pages(self, *, page_size: int = 1000):
        """Iterate the caller's notices page by page, newest first, yielding each page's entries.

        Args:
            page_size: Per-request page size
        """
        return iter_pages(self._client, '/api/v1/notifications', page_size=page_size,
                          decode=_notice_page_of)

    def mark_read(self, notification_id: str) -> Any:
        """Mark one of the caller's notices read.

        The first call records the time, and calling it again changes
        nothing. Returns the notice.
        """
        return _notice_of(self._request(
            'POST', f'/api/v1/notifications/{segment(notification_id)}/read',
            no_operation=True, skip_response_transform=True))

    def mark_all_read(self) -> Any:
        """Mark every notice of the caller read. Returns ``{'count': n}``, how many were unread."""
        return self._request('POST', '/api/v1/notifications/read-all', no_operation=True)

    def delete(self, notification_id: str) -> Any:
        """Delete one of the caller's notices."""
        return self._request('DELETE', f'/api/v1/notifications/{segment(notification_id)}',
                             no_operation=True)


class EventsResource(_Resource):
    """Client events, the opt-in research telemetry of a project.

    A project records them only while its config holds
    ``plaid.research.telemetry = True`` (``projects.set_config(id, 'plaid',
    'research', {'telemetry': True})``); otherwise the server refuses every
    event with a 403. The types are a closed set: ``suggestion.shown``,
    ``suggestion.adopted``, ``suggestion.dismissed`` and ``plan.opened``.
    Events are not audited and change no document version.

    The browser's buffered recorder (``events.record`` in the JavaScript
    client) has no counterpart here: a script that wants to record events
    sends them with :meth:`create`.
    """

    def list(self, project_id: str, *, types: Any = None, start_time: str | None = None,
             end_time: str | None = None) -> Any:
        """A project's events in arrival order. Maintainer or admin only.

        Transparently follows server-side pagination cursors and returns the
        full flat list.

        Args:
            project_id: The project to read
            types: Only these types, as a list or comma-separated string
            start_time: Only events the server stamped at or after this instant
            end_time: Only events the server stamped at or before this instant
        """
        return list_all(self._client, f'/api/v1/projects/{segment(project_id)}/events',
                        query={'types': _csv_param(types), 'start-time': start_time,
                               'end-time': end_time})

    def list_page(self, project_id: str, *, types: Any = None, start_time: str | None = None,
                  end_time: str | None = None, limit: int | None = None,
                  cursor: str | None = None) -> Any:
        """One page of a project's events. Maintainer or admin only.

        Args:
            project_id: The project to read
            types: Only these types, as a list or comma-separated string
            start_time: Only events the server stamped at or after this instant
            end_time: Only events the server stamped at or before this instant
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
        """
        return list_page(self._client, f'/api/v1/projects/{segment(project_id)}/events',
                         limit=limit, cursor=cursor,
                         query={'types': _csv_param(types), 'start-time': start_time,
                                'end-time': end_time})

    def iter_pages(self, project_id: str, *, types: Any = None, start_time: str | None = None,
                   end_time: str | None = None, page_size: int = 1000):
        """Iterate a project's events page by page, yielding each page's entries.

        Args:
            project_id: The project to read
            types: Only these types, as a list or comma-separated string
            start_time: Only events the server stamped at or after this instant
            end_time: Only events the server stamped at or before this instant
            page_size: Page size (1..1000)
        """
        return iter_pages(self._client, f'/api/v1/projects/{segment(project_id)}/events',
                          page_size=page_size,
                          query={'types': _csv_param(types), 'start-time': start_time,
                                 'end-time': end_time})

    def create(self, project_id: str, events: list) -> Any:
        """Record events in a project. Requires write access.

        The server stamps the user and its own time. All or nothing: one bad
        event refuses the request with a 400 naming it.

        Args:
            project_id: The project the events happened in
            events: At most 500 dicts, each with ``type`` and optional
                ``document_id``, ``target_id``, ``data`` (an object) and
                ``client_ts`` (an ISO-8601 instant)

        Returns:
            ``{'count': n}``, the number stored
        """
        return self._request('POST', f'/api/v1/projects/{segment(project_id)}/events',
                             body=list(events), out_of_band=True)


def _or_none(answer):
    """A 204 answer (no body) as None, any other as it came."""
    return None if answer == '' else answer


class JobsResource(_Resource):
    """Unattended assistant jobs (the core manual, "Assistant jobs"). A writer starts a
    job on a project, and one worker process, run by the operator under an
    admin account, takes jobs one at a time and writes as the person who
    started each. The resource has the people's calls (``create``, ``list``,
    ``get``, ``active``, ``cancel``, ``worker``) and the worker's (``claim``,
    ``heartbeat``, ``update_document``, ``finish``, the decisions,
    ``model_busy``). The twin of plaid-client-js's ``apiJobs.js``.

    Jobs are not audited, so no call here joins an open operation. The
    worker's calls are signals (out of band): made on a batch they still go
    over the wire, and none carries an Idempotency-Key, since core never
    replays them."""

    def create(self, project_id: str, app: str, instructions: str, documents: list | None = None, *,
               id: str | None = None, setup: dict | None = None) -> Any:
        """Start a job on a project.

        Needs a writer of the project, and a person's own token: a delegated
        token is refused (403). The job waits until a worker takes it.
        Refused with 409 ``job-active`` (``response_data['job']`` names it)
        while the project has a job waiting or running, and with 400 for an
        unknown app, no instructions or instructions over 2,000 characters, a
        document of another project, more than 500 documents, or a setup that
        is not a dict or is over 4,000 characters as JSON.

        Args:
            project_id: The project
            app: The app it works in: ``igt``
            instructions: What the job is to do, sent with every piece of its
                work (at most 2,000 characters)
            documents: The documents, in order. None: every document of the
                project, by name
            id: Optional. The id to create it under, a UUIDv7 this client
                minted (``plaid_client.uuid7()``), 409 ``id-taken`` when used.
            setup: Optional. What the job was set up with: the app's own dict,
                kept as sent, returned on every read as ``setup`` and never
                changed. Its keys are re-cased like every key (snake_case goes
                out kebab-case, kebab-case comes back snake_case), so keys of
                one lowercase word read the same in both clients. None: no
                setup, and the job's reads have no ``setup`` key.
        """
        # A job is not audited, so it never joins an open operation, and never
        # takes a number from an operation's Idempotency-Key seed.
        return self._request('POST', f'/api/v1/projects/{segment(project_id)}/jobs',
                             body=_body_of(id=_UNSET if id is None else id, app=app,
                                           documents=_UNSET if documents is None else documents,
                                           instructions=instructions,
                                           setup=_UNSET if setup is None else setup),
                             no_operation=True)

    def list(self, project_id: str) -> Any:
        """A project's jobs, newest first, each without its documents and
        report and with ``document_count``, how many documents it holds.
        Transparently follows pagination cursors and returns the full flat
        list. Any reader of the project."""
        return list_all(self._client, f'/api/v1/projects/{segment(project_id)}/jobs')

    def list_page(self, project_id: str, *, limit: int | None = None,
                  cursor: str | None = None) -> Any:
        """One page of a project's jobs, newest first, each with
        ``document_count`` in place of its documents.

        Args:
            project_id: The project
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
        """
        return list_page(self._client, f'/api/v1/projects/{segment(project_id)}/jobs',
                         limit=limit, cursor=cursor)

    def iter_pages(self, project_id: str, *, page_size: int = 1000):
        """Iterate a project's jobs page by page, newest first, yielding each
        page's entries.

        Args:
            project_id: The project
            page_size: Page size (1..1000)
        """
        return iter_pages(self._client, f'/api/v1/projects/{segment(project_id)}/jobs',
                          page_size=page_size)

    def get(self, job_id: str) -> Any:
        """Read one job, with its documents (in the job's order) and, once it
        has ended, its report. Any reader of its project. ``lapsed`` is True
        while it is running or stopping and no heartbeat came within
        ``lease_s`` seconds (the last at ``heartbeat_at``), on every job read:
        its worker has gone silent. ``wrote`` (this read only) is True when
        History holds a change the job wrote, whatever its report counts. A
        read changes nothing."""
        return self._request('GET', f'/api/v1/jobs/{segment(job_id)}')

    def pieces(self, job_id: str) -> Any:
        """What a job has done so far, newest first: a row per piece of its
        work, as its worker summed the piece up once its writes were known,
        and first of all its plan. Each is ``{seq, piece}``, ``seq`` the
        piece's number in the job (six digits) and ``piece`` the worker's
        summary as it wrote it, keys re-cased. Any reader of the job's
        project. Transparently follows pagination cursors and returns the full
        flat list."""
        return list_all(self._client, f'/api/v1/jobs/{segment(job_id)}/pieces')

    def pieces_page(self, job_id: str, *, limit: int | None = None, cursor: str | None = None) -> Any:
        """One page of what a job has done so far, newest first.

        Args:
            job_id: The job
            limit: Page size (1..1000)
            cursor: Opaque cursor from a previous page's ``next_cursor``
        """
        return list_page(self._client, f'/api/v1/jobs/{segment(job_id)}/pieces', limit=limit, cursor=cursor)

    def active(self, project_id: str) -> Any:
        """The project's job that is waiting, running or stopping, with its
        documents and no report, or None when it has none."""
        return _or_none(self._request('GET', f'/api/v1/projects/{segment(project_id)}/jobs/active'))

    def cancel(self, job_id: str) -> Any:
        """Stop a job.

        Allowed to the person who started it while they still write the
        project, to a maintainer and to an admin, and never to a delegated
        token. A waiting job ends at once. A running one is ``stopping`` until
        its worker finishes the stretch in flight, or ends at once when no
        worker holds it. Refused with 409 ``job-finished`` once it has ended.
        """
        return self._request('POST', f'/api/v1/jobs/{segment(job_id)}/cancel', no_operation=True)

    def undo(self, job_id: str, *, dry_run: bool = False) -> Any:
        """Undo everything an ended job wrote, as one operation.

        Named "Undo job: <label>": every group of every document of it (its
        gloss and its harmonize pass, its lexicon writes among them), found by
        core from the job's own rows. The answer is ``audit.undo``'s summary,
        ``entries`` naming the groups. A job still waiting, running or
        stopping is refused 409. Rows the caller may not maintain are left
        ``not-permitted``, and 403 when it maintains none, and those in a
        document the caller cannot read are counted in ``skipped_unreadable``
        only. More than 20,000 rows: 413, saying how many. The job's read then carries ``undone``
        (``{operation, time, user}``). The undo is final: ``audit.undo`` of it
        is refused 422 ``job-undo-final``.

        Args:
            job_id: The job
            dry_run: Write nothing and say what would be done
        """
        return self._request('POST', f'/api/v1/jobs/{segment(job_id)}/undo',
                             query_params={'dry-run': 'true' if dry_run else None},
                             timeout=self._client.batch_timeout, no_operation=True)

    def worker(self) -> Any:
        """When a job worker last asked for work since core started, the
        model it runs and the settings its last claim sent: ``{seen_at, model,
        settings, instructions_max_chars, documents_max}``, ``seen_at``,
        ``model`` and ``settings`` None when none has asked (``settings``
        also when the last claim sent none). ``instructions_max_chars`` is
        the longest instructions a job takes, ``documents_max`` the most
        documents."""
        return self._request('GET', '/api/v1/jobs/worker')

    def claim(self, worker_id: str, model: str, apps: list, *, settings: Any = None) -> Any:
        """The worker asks for a job. Admin only.

        Answers ``{job, token, heartbeat_s}``: the job it now holds, the token
        to write with (the starter's, scoped to the job's project) and how
        often to send a heartbeat. None when no job is waiting or another job
        holds the server's one slot. The token works while the job runs or
        stops on this worker, and is refused with 401 ``job-ended`` once the
        job ends or another worker takes it.

        Args:
            worker_id: The worker's id, a UUID it minted when it started
            model: The model the worker runs
            apps: The apps whose jobs it takes
            settings: What else it runs with, an object of at most 2,000
                characters as JSON, kept by core until the next claim and
                answered by :meth:`worker`. Never a key or an address: every
                member of a project can read it.
        """
        body = {'worker_id': worker_id, 'model': model, 'apps': apps}
        if settings is not None:
            body['settings'] = settings
        return _or_none(self._request('POST', '/api/v1/jobs/claim', body=body, out_of_band=True))

    def heartbeat(self, job_id: str, worker_id: str, *, phase: Any = _UNSET, message: Any = _UNSET,
                  waiting_for: Any = _UNSET, current_document: Any = _UNSET) -> Any:
        """The worker's heartbeat on a job it holds. Admin only.

        Each keyword given sets its field, None clears it, and one left out
        leaves it. Answers ``{state, token, lease_s}``, the job's state and a
        fresh token. Refused with 409 ``job-taken`` when another worker holds
        the job, 409 ``job-finished`` once it has ended, and 409
        ``job-failed`` when its starter no longer writes the project.

        Args:
            job_id: The job
            worker_id: The worker's id
            phase: ``checking``, ``planning``, ``working``, ``harmonizing`` or ``reporting``
            message: One line for the person (at most 300 characters)
            waiting_for: ``people`` or ``model``
            current_document: The document being worked
        """
        return self._request('POST', f'/api/v1/jobs/{segment(job_id)}/heartbeat',
                             body=_body_of(worker_id=worker_id, phase=phase, message=message,
                                           waiting_for=waiting_for, current_document=current_document),
                             out_of_band=True)

    def update_document(self, job_id: str, document_id: str, worker_id: str, *,
                        state: Any = _UNSET, sentences: Any = _UNSET, targets: Any = _UNSET,
                        done: Any = _UNSET, last_sentence: Any = _UNSET, defers: Any = _UNSET,
                        counts: Any = _UNSET, skipped: Any = _UNSET, gloss_group: Any = _UNSET,
                        harmonize_group: Any = _UNSET) -> Any:
        """The worker sets a document's row of a job it holds. Admin only.

        Each keyword given replaces its column, and one left out leaves it.
        Answers the row. 404 for a document the job does not hold, 409
        ``job-finished`` once the job has ended.

        Args:
            job_id: The job
            document_id: The document
            worker_id: The worker's id
            state: ``waiting``, ``working``, ``deferred``, ``done``, ``in-use``,
                ``gone`` or ``not-reached``
            sentences: How many sentences the document has
            targets: How many of them hold something the job would write
            done: How many targets the job has finished
            last_sentence: The cursor, the id of the last sentence finished
            defers: How many times the document was deferred
            counts: ``{translations, refreshed, words, links, entries,
                changed, proposed, analyzed, changes, deletions, repeated,
                peoples_values_changed, text_changes}``
            skipped: ``[{sentence, sentence_id, reason, kind}]``, at most 500
            gloss_group: The operation group of the job's work here
            harmonize_group: The operation group of its harmonize here
        """
        return self._request('PUT', f'/api/v1/jobs/{segment(job_id)}/documents/{segment(document_id)}',
                             body=_body_of(worker_id=worker_id, state=state, sentences=sentences,
                                           targets=targets, done=done, last_sentence=last_sentence,
                                           defers=defers, counts=counts, skipped=skipped,
                                           gloss_group=gloss_group, harmonize_group=harmonize_group),
                             out_of_band=True)

    def finish(self, job_id: str, worker_id: str, state: str, report: dict,
               reason: str | None = None) -> Any:
        """The worker ends a job it holds and stores its report. Admin only.

        ``done`` from running, ``cancelled`` from stopping, ``failed`` from
        running, stopping or a failure core set. Refused with 409
        ``job-state`` otherwise, and 400 for a report over 1,000,000 bytes.

        Args:
            job_id: The job
            worker_id: The worker's id
            state: ``done``, ``cancelled`` or ``failed``
            report: The report (the core manual, "Jobs")
            reason: Why, for a failed job (the manual's reason codes)
        """
        return self._request('POST', f'/api/v1/jobs/{segment(job_id)}/finish',
                             body=_body_of(worker_id=worker_id, state=state,
                                           reason=_UNSET if reason is None else reason, report=report),
                             out_of_band=True)

    def add_decisions(self, job_id: str, worker_id: str, decisions: list) -> None:
        """The worker records how it analysed words: each decision's count is
        added to its row (form and key). Admin only. At most 1,000 a call.
        Refused with 409 ``job-finished`` once the job has ended.

        Args:
            job_id: The job
            worker_id: The worker's id
            decisions: ``[{form, key, analysis, count, document_id, sentence_id}]``,
                ``analysis`` the worker's canonical JSON text, kept verbatim
        """
        self._request('POST', f'/api/v1/jobs/{segment(job_id)}/decisions',
                      body={'worker_id': worker_id, 'decisions': decisions}, out_of_band=True)

    def lookup_decisions(self, job_id: str, forms: list) -> Any:
        """Every decision of a job for these forms, by form, then count from
        the most, then key. Admin only. 1 to 1,000 forms."""
        # A read that travels as a POST, so a form may hold any character.
        return self._request('POST', f'/api/v1/jobs/{segment(job_id)}/decisions/lookup',
                             body={'forms': forms}, out_of_band=True)

    def landed(self, job_id: str, refs: list) -> list:
        """Which writes a job's worker sent landed: the Idempotency-Keys
        (``<seed>.<n>``) of every write the job's starter made in its project
        under each seed of ``refs``, read from the audit log, which keeps
        them for good. An admin or the job's own token. 1 to 1,000 seeds."""
        # A read that travels as a POST, so the seeds go in its body.
        return (self._request('POST', f'/api/v1/jobs/{segment(job_id)}/landed', body={'refs': refs},
                              out_of_band=True) or {}).get('keys') or []

    def decisions(self, job_id: str) -> Any:
        """Every decision of a job, by form and key. Admin only. Transparently
        follows pagination cursors and returns the full flat list."""
        return list_all(self._client, f'/api/v1/jobs/{segment(job_id)}/decisions')

    def model_busy(self, pool: str) -> Any:
        """How busy a model key is: ``{in_flight, last_finished_at}``, the
        requests in flight to live services that declare this ``model-pool``
        in their extras, and when the last of them finished (None when none
        did in the last 15 minutes). Admin only."""
        return self._request('GET', '/api/v1/jobs/model-busy', query_params={'pool': pool})


class OperationGroupsResource(_Resource):
    """Logical-operation groups (audit-log grouping). There is no create: a
    group row is made lazily by the first write carrying ``?group-id=`` (see
    ``PlaidClient.begin_operation``). Not an audited write, so no
    ``audit_message`` parameter."""

    def get(self, id: str) -> Any:
        """Get a logical-operation group (its label + creator).

        Args:
            id: The group id
        """
        return self._request('GET', f'/api/v1/operation-groups/{segment(id)}')

    def update(self, id: str, message: str | None) -> Any:
        """Relabel a logical-operation group after the fact. Owner or admin only.

        Args:
            id: The group id
            message: The new label
        """
        return self._request('PATCH', f'/api/v1/operation-groups/{segment(id)}', body={'message': message})



class ImportsResource(_Resource):
    """Imports: a project, or an addition to one, written in one transaction."""

    def ingest(self, body: dict, audit_message: str | None = None) -> Any:
        """Write a project, or an addition to one, in one transaction: every
        part is written by the request the small routes take, with their gates
        and checks, and a refusal of any part writes nothing (its status and
        body, with ``at`` naming the part). See the core manual, "Imports".

        ``body['project']`` is the project's layer tree as ``projects.get``
        reads it (``text_layers``, each ``token_layers`` with ``overlap_mode``
        and ``parent_token_layer``, ``span_layers``, ``relation_layers``), each
        layer with ``config`` and ``constraints``. A project or layer with a
        ``name`` is made, and one without is an existing one named by its ``id``,
        which may take new layers and ``set_config`` cells (``{namespace, key,
        value, expected}``, each refused with a 409 unless it still holds
        ``expected``). ``body['deleted_documents']`` are deleted first. Each of
        ``body['documents']`` is a deep document read (``{id, name, metadata,
        free_name, text_layers: [{id, text, token_layers: [{id, tokens,
        span_layers: [{id, spans, relation_layers: [{id, relations}]}]}]}]}``).
        Every id is the caller's (see uuidv7). Cannot be made on a batch.

        Args:
            body: The import
            audit_message: Audit message for each write

        Returns:
            The project's id and each document's id and stored name:
            ``{'project_id', 'documents': [{'id', 'name'}]}``
        """
        return self._request('POST', '/api/v1/imports', body=body, audit_message=audit_message,
                             own_transaction=True, timeout=self._client.batch_timeout)

def _install_resources(target):
    """The API resources (``documents``, ``tokens``, ...), built on ``target``:
    the client, or a batch opened on it (see PlaidBatch)."""
    target.vocab_links = VocabLinksResource(target)
    target.vocab_layers = VocabLayersResource(target)
    target.relations = RelationsResource(target)
    target.span_layers = SpanLayersResource(target)
    target.spans = SpansResource(target)
    target.texts = TextsResource(target)
    target.users = UsersResource(target)
    target.api_tokens = ApiTokensResource(target)
    target.user_data = UserDataResource(target)
    target.invites = InvitesResource(target)
    target.comments = CommentsResource(target)
    target.events = EventsResource(target)
    target.guidelines = GuidelinesResource(target)
    target.files = FilesResource(target)
    target.token_layers = TokenLayersResource(target)
    target.documents = DocumentsResource(target)
    target.messages = MessagesResource(target)
    target.projects = ProjectsResource(target)
    target.text_layers = TextLayersResource(target)
    target.vocab_items = VocabItemsResource(target)
    target.relation_layers = RelationLayersResource(target)
    target.tokens = TokensResource(target)
    target.server = ServerResource(target)
    target.auth = AuthResource(target)
    target.admin = AdminResource(target)
    target.audit = AuditResource(target)
    target.announcements = AnnouncementsResource(target)
    target.notifications = NotificationsResource(target)
    target.operation_groups = OperationGroupsResource(target)
    target.imports = ImportsResource(target)
    target.jobs = JobsResource(target)


class PlaidClient(_Operations):
    def __init__(self, base_url: str, token: str, timeout: float | None = DEFAULT_TIMEOUT_S,
                 batch_timeout: float | None = _UNSET, retry_delays: list[float] | None = None):
        """Create a new PlaidClient instance.

        Args:
            base_url: The base URL for the API
            token: The authentication token
            timeout: Per-request timeout in seconds (default 30; ``None`` or 0
                disables it). Also bounds media up/downloads — raise it for large files.
            batch_timeout: Timeout for batch submissions in seconds (default 180;
                ``None`` or 0 disables it). Batches get their own, longer budget:
                aborting one does NOT stop the server, which keeps running the
                transaction and holding the single SQLite write lock. Defaults
                to ``timeout`` when that was given explicitly and this was not.
            retry_delays: Delays in seconds before sending a keyed write again
                when its answer was lost (no response, 502 or 504). Default
                ``[1.0, 3.0, 9.0]``. See the Idempotency-Key note in http.py.
        """
        self.base_url = base_url.rstrip('/')
        self.token = token
        self.timeout = timeout
        if batch_timeout is not _UNSET:
            self.batch_timeout = batch_timeout
        elif timeout is not DEFAULT_TIMEOUT_S:
            self.batch_timeout = timeout
        else:
            self.batch_timeout = DEFAULT_BATCH_TIMEOUT_S
        # Delays (seconds) before sending a keyed write again when its answer
        # was lost (no response, 502, 504). None for the default.
        self.retry_delays = None if retry_delays is None else list(retry_delays)
        self.document_versions: dict[str, str] = {}
        # The server's clock minus this machine's, in seconds, from the last
        # response with a Date header (None before one). See server_now().
        self.server_clock_offset_s: float | None = None
        self.strict_mode_document_id: str | None = None
        # Set to a DocumentLockLost while a ``documents.locked()`` block's
        # keep-alive has failed. Every write raises it until the block exits;
        # see plaid_client.document_lock.
        self.document_lock_lost: Exception | None = None
        # The keeper of each ``documents.locked()`` block that renews on a
        # beat, by document id: a write that lands on a held document renewed
        # its lock, and the request layer tells that keeper.
        self.lock_keepers: dict = {}
        # The open logical operation (audit-log group), or None. While set, every
        # write is stamped with ``?group-id=`` (+ ``group-message``) so the audit
        # log folds them into ONE expandable entry. See begin_operation /
        # operation(). Shape: {'id', 'message', 'kind', 'ref', 'depth', 'written', 'refined',
        # 'frames'}, each frame {'keys', 'count', 'minted', 'depth', 'owned'}.
        self._operation_group: dict | None = None
        # The avatar token, as users.avatar_token() last minted it, and the
        # lock that lets one thread mint it while the others wait.
        self._avatar_token: dict | None = None
        self._avatar_token_lock = threading.Lock()
        self.session = req_lib.Session()
        # Who hears that a request is being sent again (on_retry).
        self._retry_listeners: list = []
        # GET /info as last read (``server.info()``).
        self._server_facts = ServerFacts()

        _install_resources(self)

    def _note_stream_dropped(self) -> None:
        """A stream of this client ended without being closed here: the
        server may have restarted, with other limits."""
        self._server_facts.stale = True

    def _note_stream_opened(self) -> None:
        """A stream of this client is open. After a drop, the limits are read
        again, once however many streams reopen."""
        facts = self._server_facts
        if not facts.stale:
            return
        with facts.lock:
            if not facts.stale:
                return
            try:
                facts.info = self._request('GET', '/api/v1/info')
                facts.stale = False
            except Exception as e:  # noqa: BLE001 - the figures known before stand, the next open asks again
                logging.getLogger(__name__).debug('Could not read the server limits again: %s', e)

    def on_retry(self, listener):
        """Hear every time a request is sent again: after a 503 (the database
        was busy), or for a keyed write after its answer was lost (no response,
        502, 504). ``listener`` gets ``{'attempt', 'retries', 'delay',
        'error'}`` (delay in seconds) before the wait. Returns the unsubscribe.
        The JS twin is ``client.onRetry``."""
        self._retry_listeners.append(listener)

        def unsubscribe():
            if listener in self._retry_listeners:
                self._retry_listeners.remove(listener)
        return unsubscribe

    def _note_retry(self, info):
        """Tell every ``on_retry`` listener. A listener that raises is passed
        over."""
        for listener in list(self._retry_listeners):
            try:
                listener(info)
            except Exception:
                pass

    def server_now(self) -> datetime:
        """The server's time now (UTC), as its last response's Date header
        put it (to the second), else this machine's. Judge a time the server
        stamped, such as an audit entry's ``ts``, against this rather than the
        machine's own clock, which can be minutes off."""
        return datetime.fromtimestamp(time.time() + (self.server_clock_offset_s or 0),
                                      tz=timezone.utc)

    def query(self, body: Any) -> Any:
        """Run a query over every project you can read.

        ``body`` is the query AST. Its keys follow the usual client convention
        (snake_case, e.g. ``scope['project_ids']``) and are converted to the
        wire format automatically; clause heads and variables are plain strings
        you write literally (e.g. ``'span'``, ``'?s1'``, ``'vocab-link'``).

        Example::

            client.query({
                'find': ['?s1', '?s2'],
                'where': [
                    ['span', '?s1', {'layer': pos_layer_id, 'value': 'NOUN'}],
                    ['span', '?s2', {'layer': pos_layer_id, 'value': 'VERB'}],
                    ['covers', '?s1', '?t1'], ['covers', '?s2', '?t2'],
                    ['precedes', '?t1', '?t2'],
                ],
                'return': 'entities',   # 'ids' (default) | 'entities' | 'count'
                'limit': 100,
            })

        A ``layer`` is referenced by its id (its UUID) only — not by name
        or path. To match a layer by name, bind it with a ``*-layer`` clause (e.g.
        ``['span-layer', '?sl', {'name': 'pos'}]``) and use the variable.

        A vocab link's provenance is on the link itself: bind it as a ``link``
        entity to filter or group by it, e.g. the machine-made links nobody
        confirmed, with the tokens they sit on::

            ['link', '?l', {'metadata': {'prov': 'inferred'}}],
            ['not', ['link', '?l', {'metadata': {'provConfirmed': True}}]],
            ['link-token', '?l', '?t'], ['link-item', '?l', '?v']

        Optional keys: ``scope`` (restrict to projects by id, ``{'project_ids': [...]}``),
        ``order_by`` (sort rows), and ``bindings`` (substitute ``?name`` placeholders
        with literals). ``return`` may also be an aggregate spec ``{group, aggregates}``,
        whose groups ``order_by`` sorts by result column and ``having`` filters:
        ``'having': [['>=', 'count', 3]], 'order_by': [['count', 'desc']]``. See the query language reference.

        Args:
            body: The query AST ({find, where, scope?, limit?, order_by?,
                having?, return?, bindings?}).

        Returns:
            For 'ids'/'entities': {columns, results, count, truncated}. For
            'count': {return: 'count', count, truncated}, where ``truncated``
            says the count stopped at the server's cap. Entity cells are full
            entity dicts (same shape as the GET endpoints).
        """
        # out_of_band: a query is a read that travels as a POST (see the note
        # at the top of http.py). Made on a batch it goes over the wire like
        # any read, and it never joins a logical operation. It waits past
        # core's own query limit, so a query too broad answers with core's 422
        # ``code: "query-timeout"``, and a 503 from core's full queue of large
        # queries is not retried.
        return self._request('POST', '/api/v1/query', body=body, out_of_band=True,
                             timeout=query_timeout(self), no_busy_retry=True)

    def _request(self, method, path, **kwargs):
        return make_request(self, method, path, **kwargs)

    def enter_strict_mode(self, document_id: str) -> None:
        """Enter strict mode for a specific document.

        Enables strict mode, requiring document version headers on writes.
        Every write carries the document's version and id, and the server
        checks only writes in that document: a write in another document goes
        as it would outside strict mode.

        Args:
            document_id: The ID of the document to track versions for
        """
        self.strict_mode_document_id = document_id

    def exit_strict_mode(self) -> None:
        """Exit strict mode and stop tracking document versions for writes."""
        self.strict_mode_document_id = None

    def batch(self, *, timeout: float | None = _UNSET) -> 'PlaidBatch':
        """Open a batch: a view of this client with the same resources, on
        which every write of project data queues instead of going out.
        ``submit()`` sends the queued operations as ONE atomic request (larger
        than the server's cap, as consecutive requests with the results
        concatenated in queue order, each atomic on its own, so a failure in a
        later one leaves the earlier ones committed, and the error it raises
        carries ``committed``, the count saved, and ``committed_results``,
        their results) and returns one result
        per operation;
        ``abort()`` drops them. A call made on the client itself is never
        touched by an open batch, and a read or an out-of-band signal made on
        the batch goes over the wire now (see the note at the top of
        ``http.py``)::

            b = client.batch()
            b.tokens.bulk_create(sentence_ops)
            b.tokens.bulk_create(word_ops)
            sentence_results, word_results = b.submit()

        Server-side a batch runs sequentially in one transaction: a child op
        sees parents created earlier in the same batch, and any op's failure
        rolls the whole batch back. A batch is not nestable. Prefer
        :meth:`batched`, which submits or aborts for you.

        ``timeout`` (seconds, or None for none) is how long each of this
        batch's requests may wait for its answer, in place of the client's
        ``batch_timeout``, for this batch alone.
        """
        return PlaidBatch(self, timeout=timeout)

    def _post_batch(self, ops: list[dict], stamped_documents: list | None = None,
                    stamped_groups: list | None = None, *, timeout: float | None = _UNSET) -> list[Any]:
        """POST queued operations (see PlaidBatch.submit) and return one
        ``{'status', 'headers', 'body'}`` per operation, in order, with only
        the body recased: the headers keep the server's spelling.

        ``stamped_documents`` names, index for index, the document each op's
        strict-mode stamp is for (None for none), and ``stamped_groups`` the
        logical operation each joined (None for none), marked written once
        the request holding it is taken.

        Each request goes with an Idempotency-Key of its own, minted as the
        request is formed. A request whose answer is lost (no response, 502,
        504) is sent again under it, and answered from the first send if that
        landed. Inside an operation opened with ``keys``, a request whose ops
        joined it takes the operation's next key and claims the version its
        first run claimed. ``timeout`` is each request's, in place of
        ``batch_timeout`` when given."""
        budget = self.batch_timeout if timeout is _UNSET else timeout
        return send_chunks(self, ops, stamped_documents, stamped_groups, budget)

    @contextmanager
    def batched(self, *, timeout: float | None = _UNSET):
        """Run the block with a batch, then submit all queued ops as
        :meth:`PlaidBatch.submit` does (ONE atomic request up to MAX_BATCH_OPS
        operations, consecutive requests past it), or abort the batch if the
        block raises. The block makes its
        writes on the yielded batch; the results land on its ``.results`` (a
        context manager can't return a value)::

            with client.batched() as b:
                b.tokens.bulk_create(sentence_ops)
                b.tokens.bulk_create(word_ops)
            sentence_results, word_results = b.results

        An empty block submits nothing and leaves ``.results == []``. A write
        made on ``client`` inside the block is not part of the batch: it goes
        over the wire at once, as it would anywhere else. See :meth:`batch`,
        which also says what ``timeout`` does.
        """
        batch = self.batch(timeout=timeout)
        try:
            yield batch
        except BaseException:
            # The block failed (or was cancelled): drop the queued ops.
            batch.abort()
            raise
        else:
            batch.submit()

    def close(self) -> None:
        """Close the underlying HTTP session."""
        self.session.close()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()

    @staticmethod
    def invite_url(app_url: str, code: str) -> str:
        """Build the link to hand someone for an invite code.

        The server never sees an app URL, so the app that minted the invite is
        the one that names it. Both SPAs use hash routing, so the code rides in
        the fragment — which also keeps it out of server access logs.

        Args:
            app_url: Where the SPA lives, e.g. "https://plaid.example.org/igt/"
            code: The code returned by ``invites.create()``
        """
        base = re.sub(r'#.*$', '', app_url).rstrip('/')
        return f'{base}/#/invite/{quote(code, safe="")}'

    @classmethod
    def health(cls, base_url: str, timeout: float | None = DEFAULT_TIMEOUT_S) -> Any:
        """Liveness, version and database size, with NO authentication and no
        client instance: for a launcher or status page checking whether a
        server is up before anyone logs in. ``client.server.health()`` is the
        same read from a client."""
        return cls._anonymous('GET', base_url, '/health', timeout=timeout)

    @classmethod
    def info(cls, base_url: str, timeout: float | None = DEFAULT_TIMEOUT_S) -> Any:
        """The version and the limits this server enforces, with NO
        authentication and no client instance. ``client.server.info()`` is the
        same read from a client, cached."""
        return cls._anonymous('GET', base_url, '/api/v1/info', timeout=timeout)

    @classmethod
    def _anonymous(cls, method: str, base_url: str, path: str, body: Any = None,
                   timeout: float | None = DEFAULT_TIMEOUT_S) -> Any:
        """A request with no Authorization header: login, invite lookup and
        redemption (POST, with a body), /health and /api/v1/info (GET). They
        are called before any client exists, which is why they cannot go
        through the instance request path."""
        url = f'{base_url.rstrip("/")}{path}'
        kwargs = {'timeout': wire_timeout(timeout)}
        if method == 'POST':
            kwargs.update(headers={'Content-Type': 'application/json'}, data=json_body(body))
        try:
            response = getattr(req_lib, method.lower())(url, **kwargs)
        except Exception as e:
            raise network_error(e, url, method)
        if not response.ok:
            raise build_api_error(response, url, method)
        return transform_response(response.json())

    @classmethod
    def lookup_invite(cls, base_url: str, code: str,
                      timeout: float | None = DEFAULT_TIMEOUT_S) -> Any:
        """Describe an invite code, with NO authentication.

        This is what a signup page calls before the redeemer has an account.
        Returns the kind of link (``"signup"`` or ``"password-reset"``), its
        ``status`` (``"active"``, ``"used"``, ``"expired"``, ``"revoked"``,
        or ``"inactive"`` when its creator can no longer grant what it
        grants or the account it resets is deactivated), and the project it
        grants access to, if any.

        Raises ``PlaidAPIError`` with status 404 if the code is unknown. A
        known-but-dead code returns normally with a non-active ``status``, so
        the page can explain why rather than just saying "invalid".

        Args:
            base_url: The base URL for the API
            code: The invite code
            timeout: Per-request timeout in seconds
        """
        return cls._anonymous('POST', base_url, '/api/v1/invites/lookup', {'code': code},
                              timeout=timeout)

    @classmethod
    def redeem_invite(cls, base_url: str, code: str, password: str,
                      email: str | None = None, display_name: str | None = None,
                      timeout: float | None = DEFAULT_TIMEOUT_S, *,
                      batch_timeout: float | None = _UNSET,
                      retry_delays: list[float] | None = None) -> tuple[PlaidClient, Any]:
        """Redeem an invite code, with NO authentication.

        For a signup invite, pass ``email`` and ``password`` to create the
        account (and optionally ``display_name``); the invite's grants are
        applied in the same transaction. For a password reset link, pass
        ``password`` only.

        Returns an authenticated client alongside the response, exactly like
        :meth:`login` — the redeemer just chose these credentials, so there is
        no reason to send them to a login form to retype them.

        Args:
            base_url: The base URL for the API
            code: The invite code
            password: Desired password (at least 8 characters)
            email: The new account's email address, which becomes its id and
                login (signup invites only)
            display_name: How the new user is shown in the UI; defaults to the
                local part of the email (signup invites only)
            timeout: Per-request timeout in seconds, forwarded to the new client.
            batch_timeout: Forwarded to the new client (see :class:`PlaidClient`).
            retry_delays: Forwarded to the new client (see :class:`PlaidClient`).

        Returns:
            ``(client, result)`` where ``result`` carries ``user_id`` and ``kind``,
            and ``project_id`` when a signup invite joined a project.
        """
        body = {'code': code, 'password': password}
        if email is not None:
            body['email'] = normalize_user_id(email)
        if display_name is not None:
            body['display-name'] = display_name
        data = cls._anonymous('POST', base_url, '/api/v1/invites/redeem', body, timeout=timeout)
        client = cls(base_url.rstrip('/'), data.get('token', ''), timeout=timeout,
                     batch_timeout=batch_timeout, retry_delays=retry_delays)
        return client, data

    @classmethod
    def login(cls, base_url: str, user_id: str, password: str,
              timeout: float | None = DEFAULT_TIMEOUT_S, *,
              batch_timeout: float | None = _UNSET,
              retry_delays: list[float] | None = None) -> PlaidClient:
        """Authenticate and return a new client instance with token.

        This is the single auth entry point — there is no ``client.login`` resource.

        Args:
            base_url: The base URL for the API
            user_id: User ID for authentication
            password: Password for authentication
            timeout: Per-request timeout in seconds, forwarded to the new client.
            batch_timeout: Forwarded to the new client (see :class:`PlaidClient`).
            retry_delays: Forwarded to the new client (see :class:`PlaidClient`).

        Returns:
            Authenticated client instance
        """
        base_url = base_url.rstrip('/')
        data = cls._anonymous('POST', base_url, '/api/v1/login',
                              {'user-id': normalize_user_id(user_id), 'password': password},
                              timeout=timeout)
        token = data.get('token', '')
        return cls(base_url, token, timeout=timeout, batch_timeout=batch_timeout,
                   retry_delays=retry_delays)
