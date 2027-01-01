"""Provenance: the cross-app convention for who made an annotation,
expressed as flat metadata keys on annotation entities (spans, relations,
vocab links, optionally tokens). Python mirror of the JS client's
``provenance.js``. Flat scalar keys — the query engine matches flat metadata
well, nested objects poorly.

Two axes. ORIGIN is the ``prov`` key: absent means a trusted person (a
verifier) made it; ``'inferred'`` means an algorithm or service did;
``'contributed'`` means a person whose work the project reviews (a
contributor) did. TRUST is ``provConfirmed``: True once a verifier vouched
for the value. Together they give four states:

- ``human``       — no prov keys; a verifier made it.
- ``machine``     — ``{'prov': 'inferred', 'provSource': '<producer>'}``;
  an algorithm/service made it and nobody has vouched for it.
- ``contributed`` — ``{'prov': 'contributed', 'provSource': 'user:<id>'}``;
  a contributor made it and no verifier has vouched for it.
- ``verified``    — either origin plus ``{'provConfirmed': True}``; a
  verifier confirmed it as it was. ``prov``/``provSource`` stay so the
  origin remains traceable.

The write contract every machine writer must follow:

1. Machine writers may freely replace MACHINE (unverified) material.
2. Machine writers must never modify or delete human, contributed or verified
   material unless explicitly told to overwrite (an explicit, per-run,
   user-facing opt-in — for services, a declared boolean ``overwrite``
   parameter). A contributor's work is a person's work.
3. A verifier who accepts machine or contributed material verifies it: the
   accept gesture stamps ``{'provConfirmed': True}`` (see
   :func:`verify_on_edit`). A verifier who changes the value makes the entity
   theirs: every provenance key goes, and it reads as a value they typed
   (:meth:`WriterPolicy.value_edit_stamp`). An edit that leaves the value as
   it was (:func:`same_stored_value`) is never a change: ``value_edit_stamp``
   confirms it, and an editor may write nothing for it instead. A
   contributor's edit of anything marks it contributed: the edit merges
   :func:`stamp_contributed` and drops any earlier confirmation (see
   :func:`contribute_on_edit`). Who is a contributor is the PROJECT's call,
   recorded once for every app (see "Review" below); a service running as a
   contributor should stamp likewise.

REVIEW: which people are contributors. A project records it under the
reserved ``plaid`` config namespace, so every app that writes on a person's
behalf reads the same answer::

    config['plaid']['review'] = {'users': [user_id, ...], 'roles': ['writer', ...]}

``users`` names people whose work is reviewed whatever their role; ``roles``
names whole project roles (``'reader'`` | ``'writer'`` | ``'maintainer'``; an
admin without an explicit role counts as a maintainer). Either may be absent.
Nothing here grants or denies access: the ACL lists stay the permission
model, and this only says whose work needs a verifier's look. Apps expose it
as a per-member mark on their access screens (:func:`read_review`,
:func:`is_reviewed`, :func:`with_reviewed_user`) and derive the writer's
policy from it (:class:`WriterPolicy`).

Producer naming: ``'service:<serviceId>'`` for services (use
:func:`service_source`), ``'rule:<name>'`` for built-in rule algorithms,
``'user:<userId>'`` for a contributor (use :func:`user_source`),
app-specific ids like ``'gloss:doc-frequency'`` or ``'flex-import'`` otherwise.

PREDICTION EXTRAS. A producer may also record how confident it was and what
else it considered, in two reserved slots split along the queryability line:

- ``provProb``: ONE flat number in [0, 1] — the producer's probability for
  the value it chose. Flat scalars are what the query engine filters and
  orders on, so "review the least-confident machine output first" is an
  ordinary query. Omit it unless you can honestly produce a probability
  (a raw logprob is NOT one — put it in ``provDetail``), and calibrate it
  on held-out data, so that values stated at 70% are right about 70% of
  the time. Apps mark a value below the project's threshold
  (``config.plaid.confidence.threshold``), one number for every producer.
- ``provDetail``: ONE open map for everything else — top-k alternatives or
  distributions, model name/version, raw scores. Deliberately nested (not
  queryable); keep it small (top-k, not whole-vocabulary dumps).

``provDetail`` describes the machine's ORIGINAL prediction. It stays when a
verifier confirms the value and when a contributor edits it, and goes with
every other provenance key when a verifier changes the value (History still
shows what the machine wrote). ``provProb`` is the producer's probability for
the value the entity holds, however a contributor entered it: a value the
producer weighed (one in ``provDetail.valueProbs``, or ``formProbs`` for a
morpheme's form) carries that probability, and a value it never weighed
carries none (:meth:`WriterPolicy.value_edit_stamp` is the one
implementation, and it reads the distribution itself). A consumer still must
not present ``provProb`` as the machine's confidence once the entity is
verified (``provConfirmed`` is exactly the flag to check).

Recommended ``provDetail`` keys, so consumers (review dashboards, ranked
alternatives) can read any producer's output:

- ``value`` (spans) / ``form`` (morpheme tokens): the value the producer
  wrote, mirroring the entity's own field. A verified entity holds the value
  the verifier accepted, since a verifier's change clears every provenance
  key. This copy differs from the entity's own only after a contributor's
  edit.
- ``valueProbs`` / ``formProbs``: a top-k ``{label: probability}`` map over
  the alternatives the producer considered, the chosen label included
  (``provProb``, when given, is that label's entry duplicated flat).
- ``valueLinks``: on a gloss, a list of ``{value, item, prob}``, one per
  alternative that stands for a lexicon entry: its label, the vocab item id
  and its probability (two senses may share a label, so this is a list, not
  a map). igt offers each alternative together with its entry as one
  choice, under Alt+Down on the gloss and in the lexicon popover.
- ``model``: what made the prediction (a model name, or a tool and its
  release such as ``'stanza==1.11.0'``), and ``version``: which version of
  the writer ran (``'<release>+<8 hex>'``, see
  :func:`plaid_client.service.machine_detail`). Every machine writer records
  both, one of rules alone only ``version``.
- anything else (language, adapter, raw scores).

NOTE on key casing: these keys are metadata CONTENT, which both clients treat
as opaque (no recasing) — ``provSource``/``provConfirmed`` are camelCase on the
wire and in every language, by design.
"""

import math
import unicodedata

PROV_KEY = 'prov'
PROV_SOURCE_KEY = 'provSource'
PROV_CONFIRMED_KEY = 'provConfirmed'
PROV_PROB_KEY = 'provProb'
PROV_DETAIL_KEY = 'provDetail'

#: Every provenance key, for a caller that has to name them as a set rather
#: than read one: what a token layer declares under
#: ``config.plaid.preserveOnSplit`` so a token born of a split inherits the
#: origin of the token it came from.
#:
#: Provenance is the one metadata family Plaid itself owns. The user cannot
#: maintain it, and in a shared project usually cannot even see it, since it
#: may belong to an app they are not using. Everything else on an entity is the
#: user's own content and no structural operation should touch it.
PROVENANCE_KEYS = (
    PROV_KEY,
    PROV_SOURCE_KEY,
    PROV_CONFIRMED_KEY,
    PROV_PROB_KEY,
    PROV_DETAIL_KEY,
)
INFERRED = 'inferred'
CONTRIBUTED = 'contributed'

# The four provenance states returned by prov_state.
HUMAN = 'human'
MACHINE = 'machine'
CONTRIBUTED_STATE = 'contributed'
VERIFIED = 'verified'


def is_probability(p):
    """Whether ``p`` is a probability, a finite number in [0, 1]: the only
    thing written as ``provProb``. A stamp given anything else writes no
    ``provProb``."""
    return isinstance(p, (int, float)) and not isinstance(p, bool) and 0 <= p <= 1


def stamp_inferred(source, prob=None, detail=None):
    """The metadata fragment a machine writer merges into everything it
    creates: ``{'prov': 'inferred', 'provSource': source}``.

    Optional prediction extras: ``prob`` is a probability in [0, 1] for the
    chosen value (omit unless it honestly is one — raw scores go in
    ``detail``, and anything else is left out); ``detail`` is an open map
    of producer extras (top-k alternatives, model version, raw scores; keep
    it small)."""
    frag = {PROV_KEY: INFERRED, PROV_SOURCE_KEY: source}
    if is_probability(prob):
        frag[PROV_PROB_KEY] = prob
    if detail:
        frag[PROV_DETAIL_KEY] = detail
    return frag


def confirmed_inferred(source, prob=None, detail=None):
    """The fragment for machine-made material that is born verified (e.g. an
    import carrying upstream human approval, or a guess written only on
    explicit user confirmation). Takes the same optional prediction extras
    as :func:`stamp_inferred`."""
    frag = stamp_inferred(source, prob=prob, detail=detail)
    frag[PROV_CONFIRMED_KEY] = True
    return frag


def stamp_contributed(user_id):
    """The metadata fragment a contributor's work carries:
    ``{'prov': 'contributed', 'provSource': 'user:<user_id>'}``."""
    return {PROV_KEY: CONTRIBUTED, PROV_SOURCE_KEY: user_source(user_id)}


#: The keys :func:`prov_state` reads, for a count split by them
#: (``span_layers.count_filled``), whose groups it can then classify.
PROV_STATE_KEYS = (PROV_KEY, PROV_CONFIRMED_KEY)


def prov_state(metadata):
    """Classify an entity's metadata: ``'human'``, ``'machine'``,
    ``'contributed'`` or ``'verified'``."""
    if not metadata or metadata.get(PROV_KEY) is None:
        return HUMAN
    if metadata.get(PROV_CONFIRMED_KEY):
        return VERIFIED
    return CONTRIBUTED_STATE if metadata.get(PROV_KEY) == CONTRIBUTED else MACHINE


def prov_origin(metadata):
    """Where an entity came from, confirmed or not: ``None`` for a verifier's
    own work, ``'inferred'`` for a machine's, ``'contributed'`` for a
    contributor's. What a verified entity's description needs, since
    :func:`prov_state` folds both origins into ``'verified'``."""
    if not metadata or metadata.get(PROV_KEY) is None:
        return None
    return CONTRIBUTED if metadata.get(PROV_KEY) == CONTRIBUTED else INFERRED


def is_machine(metadata):
    """Whether this entity is machine-made and not yet verified: the material
    machine writers may replace. Complement of :func:`is_protected`."""
    return prov_state(metadata) == MACHINE


def is_protected(metadata):
    """Whether a machine writer must leave this entity alone (write-contract
    rule 2): True for human-made, contributed and verified material."""
    return not is_machine(metadata)


def needs_review(metadata):
    """Whether a verifier still has to look at this entity: machine-made or
    contributed, and not yet confirmed."""
    return prov_state(metadata) in (MACHINE, CONTRIBUTED_STATE)


def verify_on_edit(metadata):
    """The metadata fragment a VERIFIER's edit of this entity should merge in
    when the edit keeps its value, or touches no value at all (write-contract
    rule 3): ``{'provConfirmed': True}`` when the entity needs review, else
    ``None`` (nothing to do). A verifier's edit that changes the value clears
    every provenance key instead (:meth:`WriterPolicy.value_edit_stamp`)."""
    return {PROV_CONFIRMED_KEY: True} if needs_review(metadata) else None


def contribute_on_edit(metadata, user_id):
    """The metadata fragment a CONTRIBUTOR's edit of this entity should merge
    in (write-contract rule 3): the contributed stamp plus
    ``provConfirmed: None`` so an earlier confirmation is dropped (send it
    with :func:`metadata_ops`, which turns a ``None`` into a delete, or
    apply it locally with :func:`merge_metadata`). ``metadata`` is unused today: the fragment is the same whatever
    the entity was, and the parameter keeps the shape of
    :func:`verify_on_edit`."""
    return {**stamp_contributed(user_id), PROV_CONFIRMED_KEY: None}


def service_source(service_id):
    """Canonical provSource for a service: ``'service:<service_id>'``."""
    return f'service:{service_id}'


def user_source(user_id):
    """Canonical provSource for a contributor: ``'user:<user_id>'``."""
    return f'user:{user_id}'


# --- review: whose work is reviewed (a project-config norm) ---------------------

#: The config key, under the ``plaid`` namespace, holding the review lists.
REVIEW_KEY = 'review'



def read_review(config):
    """The project's review lists, normalized:
    ``{'users': [...], 'roles': [...]}``."""
    raw = ((config or {}).get('plaid') or {}).get(REVIEW_KEY) or {}

    def strings(v):
        return [x for x in v if isinstance(x, str)] if isinstance(v, list) else []

    return {'users': strings(raw.get('users')), 'roles': strings(raw.get('roles'))}


def reviews_anyone(config):
    """Whether the project reviews anybody's work: a person or a role is
    named in its review lists. Where it reviews nobody, nothing is
    contributed."""
    review = read_review(config)
    return bool(review['users'] or review['roles'])


def project_role(project, user_id, is_admin=False):
    """A person's role in a project from its ACL lists: ``'maintainer'`` |
    ``'writer'`` | ``'reader'`` | ``None``. An admin with no explicit entry
    is a maintainer, as the permission model treats them."""
    project = project or {}

    def in_list(key):
        lst = project.get(key)
        return isinstance(lst, list) and user_id is not None and user_id in lst

    if in_list('maintainers'):
        return 'maintainer'
    if in_list('writers'):
        return 'writer'
    if in_list('readers'):
        return 'reader'
    return 'maintainer' if is_admin else None


def is_reviewed(project, user_id, is_admin=False):
    """Whether this person's work is reviewed in this project: named in
    ``review.users``, or holding a role named in ``review.roles``."""
    if not project or user_id is None:
        return False
    review = read_review(project.get('config'))
    if user_id in review['users']:
        return True
    role = project_role(project, user_id, is_admin=is_admin)
    return role is not None and role in review['roles']


def with_reviewed_user(review, user_id, reviewed):
    """The review lists with one person added to or removed from ``users``
    (``roles`` untouched). Pure; write the result with
    ``projects.set_config(id, 'plaid', REVIEW_KEY, next)``."""
    current = read_review({'plaid': {REVIEW_KEY: review}})
    users = [u for u in current['users'] if u != user_id]
    if reviewed:
        users.append(user_id)
    return {'users': users, 'roles': current['roles']}


# --- confidence: which machine values are doubtful ------------------------------

#: Key of the project's confidence setting under ``config.plaid``:
#: ``{'threshold': number in [0, 1]}``. The JS client's CONFIDENCE_KEY.
CONFIDENCE_KEY = 'confidence'

#: The threshold when a project sets none.
DEFAULT_CONFIDENCE_THRESHOLD = 0.5


def read_confidence_threshold(config):
    """The project's confidence threshold, or the default when it sets none
    or stores something that is not a number in [0, 1]."""
    t = (((config or {}).get('plaid') or {}).get(CONFIDENCE_KEY) or {}).get('threshold')
    if isinstance(t, (int, float)) and not isinstance(t, bool) and 0 <= t <= 1:
        return t
    return DEFAULT_CONFIDENCE_THRESHOLD


def machine_prob(metadata):
    """The producer's probability for a machine value nobody has reviewed,
    or None. None once a person confirmed or contributed it, since
    ``provProb`` describes the original prediction."""
    if prov_state(metadata) != MACHINE:
        return None
    p = metadata.get(PROV_PROB_KEY)
    if isinstance(p, (int, float)) and not isinstance(p, bool) and math.isfinite(p):
        return p
    return None


def is_doubtful(metadata, threshold=DEFAULT_CONFIDENCE_THRESHOLD):
    """Whether an unreviewed machine value is below the project's threshold."""
    p = machine_prob(metadata)
    return p is not None and p < threshold


#: The ``provDetail`` key of a producer's distribution over a span's or relation's value.
VALUE_PROBS_KEY = 'valueProbs'
#: The ``provDetail`` key of a producer's distribution over a morpheme's form.
FORM_PROBS_KEY = 'formProbs'


def read_value_probs(metadata, key=VALUE_PROBS_KEY):
    """The distribution a producer recorded under ``provDetail[key]``
    (``valueProbs`` by default, ``formProbs`` for a morpheme's form), as a
    ``{label: probability}`` dict holding only the entries whose number is a
    probability, or ``None`` when there is none."""
    detail = (metadata or {}).get(PROV_DETAIL_KEY)
    raw = detail.get(key) if isinstance(detail, dict) else None
    if not isinstance(raw, dict):
        return None
    probs = {v: p for v, p in raw.items() if isinstance(v, str) and v != '' and is_probability(p)}
    return probs or None


# --- reshapes: what a word or sentence carries through a split or merge -------

def provenance_of(metadata):
    """Just the provenance keys of a metadata dict."""
    md = metadata or {}
    return {k: md[k] for k in PROVENANCE_KEYS if k in md}


def surviving_provenance(metadatas):
    """Of several entities joined into one (tokens merged, spans joined),
    whose provenance the one left takes: the first that still needs review,
    else the first that carries any, else none. Unreviewed work is seen, not
    absorbed. The JS client's ``survivingProvenance``."""
    carrying = [m for m in (metadatas or []) if m and m.get(PROV_KEY) is not None]
    chosen = next((m for m in carrying if needs_review(m)), carrying[0] if carrying else None)
    return provenance_of(chosen)


def _with_fragment(metadata, fragment):
    out = dict(metadata or {})
    for k, v in (fragment or {}).items():
        if v is None:
            out.pop(k, None)
        else:
            out[k] = v
    return out


def survivor_patch(own, inherited, stamp):
    """The metadata patch for a token that SURVIVES a reshape (the left half
    of a split, the survivor of a merge): the provenance it inherits
    (``inherited``, :func:`surviving_provenance` of a merge's inputs, or
    nothing) and ``stamp`` of the result, only the keys that change anything.
    ``None`` when there is nothing to write. ``stamp`` is the writer's
    :meth:`WriterPolicy.reshape_stamp` for a word or a sentence. The JS
    client's ``survivorPatch``."""
    own = own or {}
    provenance = inherited if inherited else provenance_of(own)
    patch = {**provenance, **(stamp(_with_fragment(own, provenance)) or {})}
    patch = {k: v for k, v in patch.items() if not (k in own and own[k] == v)}
    return patch or None


def retyped_segment_stamps(segments, ranges, stamp):
    """The segments whose text an edit of the replaced ``ranges`` changes,
    each with ``stamp`` of its metadata, for a respelling or a retyping of
    words a segment holds: a segment's text is its value, so the change
    stamps it as an edit of the segment's own row does. ``segments`` are
    tokens of a time-aligned layer (``id``, ``begin``, ``end``,
    ``metadata``), ``ranges`` the replaced stretches of the text as it was
    (``begin``, ``end``, code points), and ``stamp`` the writer's stamp of a
    changed value (:meth:`WriterPolicy.value_edit_stamp`). A segment touched
    by no range, or whose stamp is ``None``, is left out. Returns
    ``[{'id', 'metadata'}]``. The JS client's ``retypedSegmentStamps``."""
    out = []
    for seg in segments or []:
        if not any(r['begin'] < seg['end'] and r['end'] > seg['begin'] for r in ranges or []):
            continue
        metadata = stamp(seg.get('metadata') or {})
        if metadata:
            out.append({'id': seg['id'], 'metadata': metadata})
    return out


# --- the writer's policy: what a person's writes carry --------------------------

def same_stored_value(a, b):
    """Whether two values are the same as core stores them. Core composes
    every string it is sent (Unicode NFC), so a value typed decomposed is the
    value already held. The test for :meth:`WriterPolicy.value_edit_stamp`'s
    ``changes``: ``changes=not same_stored_value(held, typed)``. Anything not
    a string compares with ``==``."""
    if a == b:
        return True
    return (isinstance(a, str) and isinstance(b, str)
            and unicodedata.normalize('NFC', a) == unicodedata.normalize('NFC', b))


class WriterPolicy:
    """What one writer's writes carry and what their review gestures act on,
    given who they are: ``contributor_id`` is their user id when their work is
    reviewed (:func:`is_reviewed`), else ``None`` for a verifier. The Python
    peer of the JS client's ``writerPolicy``."""

    def __init__(self, contributor_id=None):
        self.contributor_id = contributor_id or None

    @property
    def is_contributor(self):
        return self.contributor_id is not None

    @property
    def create_stamp(self):
        """The metadata a NEW entity carries: ``None`` for a verifier."""
        return stamp_contributed(self.contributor_id) if self.is_contributor else None

    def edit_stamp(self, metadata):
        """The fragment an EDIT that replaces no value merges over the
        entity's metadata, or ``None`` when there is nothing to merge: a
        verifier confirms what needs review; a contributor's edit marks the
        entity contributed, dropping any earlier confirmation. An edit of the
        value goes through :meth:`value_edit_stamp`."""
        if self.is_contributor:
            return contribute_on_edit(metadata, self.contributor_id)
        return verify_on_edit(metadata)

    def value_edit_stamp(self, metadata, changes=True, value=None, probs_key=VALUE_PROBS_KEY,
                         prob=None):
        """The fragment a person's edit of a VALUE merges. ``changes`` says
        the new value differs from the one the entity holds, and the caller
        must know it: the policy never sees the old value.
        :func:`same_stored_value` is the test, so a value in another Unicode
        form is no change. An edit that ``changes`` nothing is
        :meth:`edit_stamp`: a verifier confirms what needs review, a
        contributor marks it contributed.

        A VERIFIER's change makes the entity theirs: every provenance key it
        held is removed (:meth:`repoint_stamp`), so it reads as a value typed
        from scratch, a picked alternative of the producer's included.

        A CONTRIBUTOR's change is :meth:`edit_stamp` plus what it means for
        ``provProb``, the producer's probability for the value the entity
        holds. A new ``value`` the producer weighed, found in the entity's own
        ``provDetail[probs_key]`` (``valueProbs``, or ``formProbs`` for a
        morpheme's form), carries that probability. A ``prob`` in [0, 1] is
        used instead when the caller knows the number from elsewhere (a gloss
        alternative's own ``valueLinks`` entry). A new value the producer
        never weighed removes ``provProb``. ``provDetail`` stays, as history.
        ``None`` when there is nothing to merge."""
        stamp = self.edit_stamp(metadata)
        if not changes:
            return stamp
        if not self.is_contributor:
            return self.repoint_stamp(metadata)
        probs = read_value_probs(metadata, probs_key)
        weighed = probs.get(value) if probs and isinstance(value, str) else None
        p = prob if is_probability(prob) else weighed
        if p is not None:
            return {**(stamp or {}), PROV_PROB_KEY: p}
        if (metadata or {}).get(PROV_PROB_KEY) is None:
            return stamp
        return {**(stamp or {}), PROV_PROB_KEY: None}

    def repoint_stamp(self, metadata):
        """The fragment that makes a relation whose head a person moved
        theirs: every provenance key it held removed, and the create stamp
        merged, so it reads as a relation this writer drew (the convention's
        "a head re-point yields a person's relation"). ``None`` when there is
        nothing to merge."""
        md = metadata or {}
        fragment = {k: None for k in PROVENANCE_KEYS if md.get(k) is not None}
        if self.is_contributor:
            fragment.update(stamp_contributed(self.contributor_id))
        return fragment or None

    def reshape_stamp(self, metadata):
        """The fragment a split or merge of a WORD or SENTENCE token merges
        over it, or ``None``. Word and sentence tokens a person makes, splits
        or merges carry no mark, so an unmarked one gets nothing, from a
        verifier or a contributor. One that already carries a mark gets
        :meth:`edit_stamp`: a verifier's reshape confirms it, a contributor's
        marks it contributed. Both halves of a split get it, and a merge's
        survivor gets it after taking :func:`surviving_provenance` of the
        inputs (:func:`survivor_patch`)."""
        if (metadata or {}).get(PROV_KEY) is None:
            return None
        return self.edit_stamp(metadata)

    def reviewable(self, metadata):
        """Material this writer's review gestures act on: a verifier reviews
        machine and contributed material; a contributor reviews machine
        proposals only, since their own vouching is itself a contribution."""
        return is_machine(metadata) if self.is_contributor else needs_review(metadata)

    def reviewable_state(self, state):
        if self.is_contributor:
            return state == MACHINE
        return state in (MACHINE, CONTRIBUTED_STATE)

    def confirm_stamp(self, metadata):
        """The fragment an explicit confirm gesture merges, or ``None`` when
        there is nothing for this writer to confirm."""
        if not self.reviewable(metadata):
            return None
        return self.confirm_fragment()

    def confirm_fragment(self):
        """The fragment this writer's confirm merges over whatever it confirms,
        read without an entity: :meth:`confirm_stamp` of anything reviewable.
        For a gesture that confirms many entities with one stamp."""
        if self.is_contributor:
            return contribute_on_edit(None, self.contributor_id)
        return {PROV_CONFIRMED_KEY: True}

    def adopt_stamp(self, source, detail=None):
        """What an adopted suggestion is written with: born-verified with the
        suggestion's producer as its source for a verifier; contributed for a
        contributor, with the producer kept as ``provDetail.guess``."""
        if self.is_contributor:
            return {**stamp_contributed(self.contributor_id),
                    PROV_DETAIL_KEY: {**(detail or {}), 'guess': source}}
        return confirmed_inferred(source, detail=detail)
