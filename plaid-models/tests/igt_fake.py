"""An IGT project and its documents in the live API's shape, built from a
compact spec, and a fake client serving them: enough for the trainer's
whole pass without a core.

A sentence is a list of words, each ``(surface, analysis, prov)``:
``analysis`` is a list of ``(form, gloss)`` or None for a word nobody
analyzed, and ``prov`` is ``'human'`` or ``'machine'``.

A document's ``translations`` are one per sentence, each None or ``(text,
prov)`` with ``prov`` one of ``'human'``, ``'machine'`` or ``'verified'``.

A project made with ``alignment=True`` has a time-alignment token layer
(``ALIGN``), and ``speech_document`` builds a document of segments on it.
"""

import copy
import itertools

PID = 'p1'
TEXT_LAYER, SENT, WORD, MORPH = 'tl', 'tk-sent', 'tk-word', 'tk-morph'
GLOSS, GLOSS2, TRANS, NOTE = 'sl-gloss', 'sl-gloss-fr', 'sl-trans', 'sl-note'
VOCAB = 'v1'

MACHINE_META = {'prov': 'inferred', 'provSource': 'service:someone'}
VERIFIED_META = {**MACHINE_META, 'provConfirmed': True}
TRANS2 = 'sl-trans-2'
ALIGN = 'tk-align'
CONTRIBUTED_META = {'prov': 'contributed', 'provSource': 'user:someone'}
MEDIA_URL = '/api/v1/documents/x/media?v=1'


def project(config=None, second_gloss=False, gloss_name='Gloss', language=None, second_translation=False,
            alignment=False):
    morph_spans = [{'id': GLOSS, 'name': gloss_name,
                    'config': {'igt': {'scope': 'Morpheme', 'lexiconField': 'gloss'}}},
                   # A morpheme field with no Lexicon field: not a gloss field.
                   {'id': NOTE, 'name': 'Morph note', 'config': {'igt': {'scope': 'Morpheme'}}}]
    if second_gloss:
        morph_spans.append({'id': GLOSS2, 'name': 'Gloss (fr)',
                            'config': {'igt': {'scope': 'Morpheme', 'lexiconField': 'glossFr'}}})
    return {
        'id': PID, 'name': 'Demo',
        'config': {'igt': {'initialized': True, 'trainedModels': {'fields': {GLOSS: True, GLOSS2: True}},
                           **((config or {}).get('igt') or {})}},
        'vocabs': [{'id': VOCAB, 'name': 'Lexicon', 'config': {'igt': {'fields': {
            'gloss': {'inline': True, 'role': 'gloss'}, 'glossFr': {'inline': True, 'role': 'gloss'},
            'pos': {'role': 'pos'}}}}}],
        'text_layers': [{
            'id': TEXT_LAYER, 'name': 'Text', 'config': {'plaid': {'role': 'baseline'}},
            'token_layers': [
                {'id': SENT, 'name': 'Sentences', 'config': {'plaid': {'role': 'sentence'}},
                 'span_layers': [{'id': TRANS, 'name': 'Translation',
                                  'config': {'igt': {'scope': 'Sentence', 'sentenceRole': 'translation',
                                                     **({'language': language} if language else {})}}}]
                 + ([{'id': TRANS2, 'name': 'Translation 2',
                      'config': {'igt': {'scope': 'Sentence', 'sentenceRole': 'translation'}}}]
                    if second_translation else [])},
                {'id': WORD, 'name': 'Words',
                 'config': {'plaid': {'role': 'word',
                                      'ignoredTokens': {'type': 'unicodePunctuation', 'whitelist': []}}},
                 'span_layers': []},
                {'id': MORPH, 'name': 'Morphemes', 'config': {'plaid': {'role': 'morpheme'}},
                 'span_layers': morph_spans},
            ] + ([{'id': ALIGN, 'name': 'Alignment', 'config': {'plaid': {'role': 'time-alignment'}},
                   'span_layers': []}] if alignment else [])}],
    }


_ids = itertools.count(1)


def document(doc_id, sentences, version=1, name=None, translations=None):
    """A document of ``sentences`` (see the module docstring), each word's
    analysis on the Gloss field."""
    body, sent_toks, word_toks, morph_toks, gloss_spans = '', [], [], [], []
    for si, words in enumerate(sentences):
        start = len(body)
        for wi, (surface, analysis, prov) in enumerate(words):
            if body and not body.endswith(' '):
                body += ' '
            b = len(body)
            body += surface
            wid = f'{doc_id}-w{si}-{wi}'
            word_toks.append({'id': wid, 'text': 't', 'begin': b, 'end': len(body), 'metadata': {}})
            meta_extra = dict(MACHINE_META) if prov == 'machine' else {}
            for k, (form, gloss) in enumerate(analysis or []):
                mid = f'{wid}-m{k}'
                morph_toks.append({'id': mid, 'text': 't', 'begin': b, 'end': len(body), 'precedence': k + 1,
                                   'metadata': {'form': form, **meta_extra}})
                gloss_spans.append({'id': f'{mid}-g', 'tokens': [mid], 'value': gloss,
                                    'metadata': dict(meta_extra)})
        body += ' .'
        sent_toks.append({'id': f'{doc_id}-s{si}', 'text': 't', 'begin': start, 'end': len(body)})
        body += ' '
    trans_spans = []
    for si, t in enumerate(translations or []):
        if t is None:
            continue
        text, prov = t
        meta = {'machine': dict(MACHINE_META), 'verified': dict(VERIFIED_META)}.get(prov, {})
        trans_spans.append({'id': f'{doc_id}-s{si}-t', 'tokens': [f'{doc_id}-s{si}'], 'value': text,
                            'metadata': meta})
    return {
        'id': doc_id, 'name': name or doc_id, 'version': version, 'project': PID,
        'text_layers': [{
            'id': TEXT_LAYER, 'text': {'id': 't', 'body': body},
            'token_layers': [
                {'id': SENT, 'name': 'Sentences', 'tokens': sent_toks,
                 'span_layers': [{'id': TRANS, 'name': 'Translation',
                                  'config': {'igt': {'scope': 'Sentence', 'sentenceRole': 'translation'}},
                                  'spans': trans_spans}], 'vocabs': []},
                {'id': WORD, 'name': 'Words',
                 'config': {'plaid': {'ignoredTokens': {'type': 'unicodePunctuation', 'whitelist': []}}},
                 'tokens': word_toks, 'span_layers': [], 'vocabs': []},
                {'id': MORPH, 'name': 'Morphemes', 'tokens': morph_toks,
                 'span_layers': [{'id': GLOSS, 'name': 'Gloss', 'config': {'igt': {'scope': 'Morpheme'}},
                                  'spans': gloss_spans},
                                 {'id': NOTE, 'name': 'Morph note', 'config': {'igt': {'scope': 'Morpheme'}},
                                  'spans': []}],
                 'vocabs': []},
            ]}],
    }


def speech_document(doc_id, segments, version=1, media=True, name=None):
    """A document whose transcript is ``segments``, each ``(text, start,
    end, prov)`` with ``prov`` one of ``'human'``, ``'machine'``,
    ``'verified'`` or ``'contributed'``: one segment and one sentence per
    text, on a text body of the texts joined by spaces."""
    body, align, sents = '', [], []
    metas = {'machine': MACHINE_META, 'verified': VERIFIED_META, 'contributed': CONTRIBUTED_META}
    for i, (text, start, end, prov) in enumerate(segments):
        if body:
            body += ' '
        b = len(body)
        body += text
        align.append({'id': f'{doc_id}-a{i}', 'text': 't', 'begin': b, 'end': len(body),
                      'metadata': {'timeBegin': start, 'timeEnd': end, **metas.get(prov, {})}})
        sents.append({'id': f'{doc_id}-s{i}', 'text': 't', 'begin': b, 'end': len(body)})
    return {
        'id': doc_id, 'name': name or doc_id, 'version': version, 'project': PID,
        'media_url': MEDIA_URL.replace('/x/', f'/{doc_id}/') if media else None,
        'text_layers': [{
            'id': TEXT_LAYER, 'text': {'id': 't', 'body': body},
            'token_layers': [
                {'id': SENT, 'name': 'Sentences', 'tokens': sents,
                 'span_layers': [{'id': TRANS, 'name': 'Translation',
                                  'config': {'igt': {'scope': 'Sentence', 'sentenceRole': 'translation'}},
                                  'spans': []}], 'vocabs': []},
                {'id': WORD, 'name': 'Words', 'tokens': [], 'span_layers': [], 'vocabs': []},
                {'id': MORPH, 'name': 'Morphemes', 'tokens': [],
                 'span_layers': [{'id': GLOSS, 'name': 'Gloss', 'config': {'igt': {'scope': 'Morpheme'}},
                                  'spans': []}], 'vocabs': []},
                {'id': ALIGN, 'name': 'Alignment', 'tokens': align, 'span_layers': [], 'vocabs': []},
            ]}],
    }


def human_sentence(*words):
    """A sentence of human-analyzed words, each ``'form=gloss'`` or ``'f1+f2=g1+g2'``."""
    out = []
    for w in words:
        forms, glosses = w.split('=')
        pieces = list(zip(forms.split('+'), glosses.split('+')))
        out.append((''.join(f for f, _ in pieces), pieces, 'human'))
    return out


class FakeClient:
    """projects.list/get/list_documents/set_config/notify, documents.get,
    vocab_layers.get and messages.discover_services over one project,
    counting the document fetches."""

    def __init__(self, proj, docs):
        self.project = proj
        self.docs = {d['id']: d for d in docs}
        self.fetched = []
        self.config_writes = []
        #: Other projects the listing names, by id (not IGT unless their config says).
        self.others = {}
        self.list_fails = False
        #: The notices posted, each ``(project id, notify's keyword arguments)``.
        self.notices = []
        #: An exception ``projects.notify`` raises, when set.
        self.notify_error = None
        outer = self

        class Projects:
            def list(self):
                if outer.list_fails:
                    raise ConnectionError('the server is down')
                return [{'id': outer.project['id'], 'name': outer.project['name'],
                         'config': copy.deepcopy(outer.project['config']),
                         'maintainers': list(outer.project.get('maintainers') or [])}] + \
                    [{'id': pid, 'name': pid, 'config': {}} for pid in outer.others]

            def get(self, pid):
                return copy.deepcopy(outer.project)

            def list_documents(self, pid):
                return [{'id': d['id'], 'name': d['name'], 'version': d['version']} for d in outer.docs.values()]

            def set_config(self, pid, ns, key, value, audit_message=None):
                outer.config_writes.append((ns, key, copy.deepcopy(value)))
                outer.project['config'].setdefault(ns, {})[key] = copy.deepcopy(value)

            def delete_config(self, pid, ns, key, audit_message=None):
                outer.config_writes.append((ns, key, None))
                outer.project['config'].get(ns, {}).pop(key, None)

            def notify(self, pid, **kw):
                if outer.notify_error is not None:
                    raise outer.notify_error
                outer.notices.append((pid, copy.deepcopy(kw)))
                return {'count': 1}

        class Documents:
            def get(self, did, include_body=False):
                outer.fetched.append(did)
                return copy.deepcopy(outer.docs[did])

        class VocabLayers:
            def get(self, vid, include_items=False):
                return {'id': vid, 'items': []}

        #: The services each project lists, by project id (messages.discover_services).
        self.services = {}

        class Messages:
            def discover_services(self, pid):
                return copy.deepcopy(outer.services.get(pid, []))

        self.projects, self.documents, self.vocab_layers = Projects(), Documents(), VocabLayers()
        self.messages = Messages()

    def put(self, doc):
        self.docs[doc['id']] = doc
