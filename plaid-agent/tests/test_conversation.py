"""The conversation record: pruning, the sidebar entry, plan outcomes, and
who may write a record while a request is under way."""

from fixtures import FakeClient

from plaid_agent.core.conversation import (
    CONVERSATION_BUDGET, DROPPED, ConversationStore, MissingConversation, assistant_item, build_meta,
    _owns, conv_key, conversation_bytes, error_item, find_plan, meta_key, prune, settle_plan, title_from, user_item,
)


def _conv(*items, messages=None):
    return {'messages': messages or [], 'display': list(items)}


def test_prune_drops_the_oldest_tool_results_first():
    big = 'x' * 300_000
    conv = _conv(user_item('q'), messages=[
        {'role': 'user', 'content': 'q'},
        {'role': 'assistant', 'content': None, 'tool_calls': [{'id': 'c1', 'type': 'function',
                                                                'function': {'name': 'search', 'arguments': '{}'}}]},
        {'role': 'tool', 'tool_call_id': 'c1', 'content': big},
        {'role': 'tool', 'tool_call_id': 'c2', 'content': big},
        {'role': 'tool', 'tool_call_id': 'c3', 'content': big},
        {'role': 'assistant', 'content': 'answer'},
    ])
    assert conversation_bytes(conv) > CONVERSATION_BUDGET
    out = prune(conv)
    assert conversation_bytes(out) <= CONVERSATION_BUDGET
    contents = [m.get('content') for m in out['messages'] if m['role'] == 'tool']
    assert contents[0] == DROPPED, 'the oldest result goes first'
    assert contents[-1] == big, 'the newest survives when dropping one is enough'
    assert out['messages'][-1]['content'] == 'answer'
    assert out['display'] == conv['display']
    # Within budget: untouched, same object.
    small = _conv(user_item('q'), messages=[{'role': 'tool', 'tool_call_id': 'c', 'content': 'ok'}])
    assert prune(small) is small


def test_prune_never_counts_an_already_dropped_result_twice():
    big = 'x' * 800_000
    conv = _conv(messages=[{'role': 'tool', 'tool_call_id': 'c0', 'content': DROPPED},
                           {'role': 'tool', 'tool_call_id': 'c1', 'content': big}])
    out = prune(conv)
    assert [m['content'] for m in out['messages']] == [DROPPED, DROPPED]


def test_a_record_is_measured_the_way_the_server_measures_it():
    """Core counts the UTF-8 bytes of the value's JSON, each character written
    as itself (H20-2). The record is weighed the same way, so a Cyrillic
    conversation is not taken for three times its size (H2-4-1): it is pruned
    when its UTF-8 weight passes the budget, and not before."""
    cyrillic = 'предложение' * 20_000   # 2 bytes per character as UTF-8, 6 escaped
    conv = _conv(messages=[{'role': 'tool', 'tool_call_id': 'c1', 'content': cyrillic}])
    n = conversation_bytes(conv)
    assert len(cyrillic.encode('utf-8')) < n < len(cyrillic.encode('utf-8')) + 200, 'UTF-8, not escaped'
    big = cyrillic * (CONVERSATION_BUDGET // len(cyrillic.encode('utf-8')) + 1)
    conv = _conv(messages=[{'role': 'tool', 'tool_call_id': 'c1', 'content': big}])
    assert conversation_bytes(conv) > CONVERSATION_BUDGET
    out = prune(conv)
    assert out['messages'][0]['content'] == DROPPED
    # A slash is one byte, as core writes it.
    assert conversation_bytes(_conv(messages=['a/b'])) == conversation_bytes(_conv(messages=['a_b']))


def test_the_record_budget_is_the_cap_the_server_publishes():
    from plaid_agent.core.conversation import record_budget

    class Server:
        def __init__(self, limits):
            self._limits = limits

        def limits(self):
            return self._limits

    class C:
        def __init__(self, limits):
            self.server = Server(limits)

    # Less the browser's room: it adds the next message to the record as the
    # service left it, and a record filled to the cap refused that message.
    assert record_budget(C({'user_data_value_bytes': 1_000_000})) == 900_000
    # Not reported, reported as nonsense, or no /info at all: the fallback.
    assert record_budget(C({})) == CONVERSATION_BUDGET
    assert record_budget(C({'user_data_value_bytes': 'lots'})) == CONVERSATION_BUDGET
    assert record_budget(FakeClient()) == CONVERSATION_BUDGET


def test_title_and_meta():
    assert title_from('  what   is\nthis ') == 'what is this'
    assert len(title_from('w' * 100)) == 60 and title_from('w' * 100).endswith('…')
    conv = _conv(user_item('First question here'), assistant_item('a', None, [], [], '', 'm'),
                 user_item('Second'))
    meta = build_meta(None, 'c1', conv, 'igt:assist:m', 'm', pending={'kind': 'turn', 'request_id': 'r1'})
    assert meta['id'] == 'c1' and meta['title'] == 'First question here'
    assert meta['turns'] == 2 and meta['pending'] == {'kind': 'turn', 'request_id': 'r1'}
    assert meta['service_id'] == 'igt:assist:m' and meta['model'] == 'm'
    assert meta['created_at'] and meta['updated_at']
    # A later write keeps the title and creation time, clears pending by default.
    later = build_meta(meta, 'c1', conv, None, None)
    assert later['title'] == meta['title'] and later['created_at'] == meta['created_at']
    assert later['pending'] is None and later['service_id'] == 'igt:assist:m'
    # A browser-made entry (camelCase on its side) reads the same once recased.
    assert build_meta({'title': 'Kept'}, 'c1', conv, 's', 'm')['title'] == 'Kept'


def test_the_document_a_docked_conversation_is_about_survives_a_write():
    """The app writes `about` once, when it opens the conversation, and the
    service rewrites the whole record on every settle. Dropping it meant the
    panel forgot its document the moment the first reply landed, and opening
    the panel on that document again started a new thread instead of resuming."""
    conv = {'display': [{'kind': 'user', 'text': 'Which words have no lemma?'}]}
    about = {'documentId': 'd1', 'documentName': 'Viaje'}
    meta = build_meta({'about': about}, 'c1', conv, 's', 'm')
    assert meta['about'] == about
    assert build_meta(meta, 'c1', conv, None, None)['about'] == about
    assert build_meta(None, 'c1', conv, 's', 'm')['about'] is None


def test_items_and_plan_settlement():
    plan = {'id': 'p1', 'summary': '1 field value', 'ops': [], 'changes': [], 'documents': [], 'proposed': []}
    conv = _conv(user_item('fix it'), assistant_item('Here is a plan.', plan, [], [], '', 'm'),
                 messages=[{'role': 'user', 'content': 'fix it'}, {'role': 'assistant', 'content': 'Here is a plan.'}])
    assert find_plan(conv, 'p1')[0] == 1
    assert find_plan(conv, 'nope') == (-1, None)
    out = settle_plan(conv, 1, 'applied', '(note) applied', as_human=True)
    assert out['display'][1]['status'] == 'applied' and out['display'][1]['as_human'] is True
    assert out['display'][0] == conv['display'][0]
    assert out['messages'][-1] == {'role': 'user', 'content': '(note) applied'}
    assert conv['display'][1]['status'] is None, 'the input is not mutated'
    assert out['display'][1]['plan'] == {'id': 'p1', 'summary': '1 field value', 'changes': [], 'op_count': 0,
                                         'proposed': []}, \
        'a settled plan keeps its card and drops what only approving it needed'
    undated = lambda item: {k: v for k, v in item.items() if k != 'created_at'}  # noqa: E731
    assert undated(error_item('Stopped.', 'stopped')) == {'kind': 'error', 'text': 'Stopped.', 'reason': 'stopped',
                                                       'stopped': True}
    assert undated(error_item('x', 'other')) == {'kind': 'error', 'text': 'x', 'reason': 'other'}
    assert error_item('x', 'other')['created_at'].endswith('Z')


def test_store_round_trip_and_ownership():
    c = FakeClient()
    store = ConversationStore(c, 'u@x', 'p1', 'igt')
    try:
        store.load('c1')
    except MissingConversation:
        pass
    else:
        raise AssertionError('a missing record must raise')
    conv = _conv(user_item('hi'), messages=[{'role': 'user', 'content': 'hi'}])
    meta = build_meta(None, 'c1', conv, 's', 'm', pending={'kind': 'turn', 'request_id': 'r1'})
    store.save('c1', conv, meta)
    got_conv, got_meta = store.load('c1')
    assert got_conv == conv and got_meta == meta
    assert set(c.user_data.store) == {('u@x', conv_key('igt', 'p1', 'c1')), ('u@x', meta_key('igt', 'p1', 'c1'))}
    # Ownership: the pending marker names the request that may write.
    def owned_by(request_id):
        return _owns(store.meta('c1'), request_id)
    assert owned_by('r1')
    assert not owned_by('r2'), 'another request has taken the conversation'
    assert owned_by(None), 'a caller without a request id (a script) may write'
    store.save('c1', conv, build_meta(meta, 'c1', conv, 's', 'm'))
    assert owned_by('r2'), 'nothing pending: anyone may write'
    c.user_data.delete('u@x', meta_key('igt', 'p1', 'c1'))
    assert not owned_by('r1'), 'a deleted conversation is not resurrected'


def test_prune_can_actually_reach_its_budget():
    """It measured `display` and pruned only `messages`, so a conversation
    whose weight was in the display came back still over budget with every
    tool result destroyed for nothing, and the save was then refused."""
    from plaid_agent.core.conversation import CONVERSATION_BUDGET, conversation_bytes, prune

    heavy = 'x' * 200_000
    conv = {
        'messages': [{'role': 'tool', 'tool_call_id': 't1', 'content': 'y' * 50_000}],
        'display': [
            {'kind': 'user', 'text': 'first'},
            {'kind': 'assistant', 'text': 'a', 'plan': None,
             'citations': [{'text': heavy}], 'steps': [{'out': heavy}],
             'status': None, 'model': 'm', 'steps_summary': 's'},
            {'kind': 'assistant', 'text': 'b', 'plan': None,
             'citations': [{'text': heavy}], 'steps': [{'out': heavy}],
             'status': None, 'model': 'm', 'steps_summary': 's'},
            {'kind': 'assistant', 'text': 'newest', 'plan': None,
             'citations': [{'text': 'small'}], 'steps': [], 'status': None,
             'model': 'm', 'steps_summary': 's'},
        ],
    }
    assert conversation_bytes(conv) > CONVERSATION_BUDGET
    out = prune(conv, CONVERSATION_BUDGET)
    assert conversation_bytes(out) <= CONVERSATION_BUDGET, 'still over budget'
    # The newest reply keeps its evidence, and no plan was touched.
    assert out['display'][-1]['citations'] == [{'text': 'small'}]
    assert all(i.get('plan') is None for i in out['display'] if i['kind'] == 'assistant')


def test_prune_leaves_a_record_that_already_fits_alone():
    from plaid_agent.core.conversation import prune

    conv = {'messages': [{'role': 'tool', 'tool_call_id': 't', 'content': 'small'}],
            'display': [{'kind': 'user', 'text': 'hi'}]}
    assert prune(conv) == conv


def test_every_settled_plan_is_compacted_and_an_undecided_one_never_is():
    """Eline's 1MB thread was 618KB of plans, most of them already applied or
    discarded, and prune never touched a plan. The card is drawn from
    `changes` and `labels`, so dropping `ops` and `documents` changes nothing
    on screen."""
    ops = [{'kind': 'set_span', 'value': 'x' * 1000}] * 50
    docs = [{'id': 'd1', 'name': 'Text', 'version': 3}]

    def item(status, pid):
        return {**assistant_item('a', {'id': pid, 'summary': '50 field values', 'ops': ops,
                                       'changes': [{'label': 'l'}] * 50,
                                       'documents': docs, 'proposed': [['set_span', 't', 'x']] * 50},
                                 [], [], '', 'm'), 'status': status}

    conv = _conv(item('applied', 'p1'), item('discarded', 'p2'), item('stale', 'p3'), item(None, 'p4'))
    out = prune(conv, 10_000_000)
    for d in out['display'][:3]:
        assert 'ops' not in d['plan'] and 'documents' not in d['plan']
        assert d['plan']['op_count'] == 50 and len(d['plan']['changes']) == 50
        assert len(d['plan']['proposed']) == 50, 'what it proposed stays'
    assert out['display'][3]['plan']['ops'] == ops, 'an undecided plan can still be approved'
    assert out['display'][3]['plan']['documents'] == docs


def test_the_transcript_is_held_to_the_models_share_even_when_the_record_fits():
    """The record's limit is 5MB by default, far past any model's window, so the record
    fitting says nothing about whether the next turn can be sent. Old tool
    results go until the transcript fits its token budget, oldest first."""
    words = lambda v: len(str(v).split())  # a stand-in tokenizer: one token a word
    result = ' '.join(['w'] * 1000)
    conv = _conv(user_item('q'), messages=[
        {'role': 'user', 'content': 'q'},
        {'role': 'tool', 'tool_call_id': 'a', 'content': result},
        {'role': 'tool', 'tool_call_id': 'b', 'content': result},
        {'role': 'tool', 'tool_call_id': 'c', 'content': result},
        {'role': 'assistant', 'content': 'answer'},
    ])
    out = prune(conv, 10_000_000, (2500, words))
    contents = [m['content'] for m in out['messages'] if m['role'] == 'tool']
    assert contents == [DROPPED, result, result], 'one dropped result is enough, and it is the oldest'
    assert sum(words(m) for m in out['messages']) <= 2500
    # Within both budgets: untouched.
    assert prune(conv, 10_000_000, (10_000, words)) is conv


def test_a_model_of_unknown_window_keeps_the_old_byte_bound_on_its_transcript():
    """Without a window there is no token budget, and the transcript is held
    to CONVERSATION_BUDGET bytes, what the 1MB record limit used to give it."""
    big = 'x' * (CONVERSATION_BUDGET // 2)
    conv = _conv(messages=[{'role': 'tool', 'tool_call_id': str(i), 'content': big} for i in range(3)])
    out = prune(conv, 10_000_000)
    assert conversation_bytes(out) <= CONVERSATION_BUDGET
    assert out['messages'][-1]['content'] == big


# --- past the tool results: old calls' arguments, then old long replies --------

def _chars(v):
    """A stand-in tokenizer: one token a character of the value's JSON."""
    import json
    return len(json.dumps(v))


def _turn(n, code='x = 1\n' * 600, reply='Found it.', result=DROPPED):
    """One turn as a chat stores it: the question, a run_code call, its
    answer and the reply."""
    import json
    return [{'role': 'user', 'content': f'question {n}'},
            {'role': 'assistant', 'content': None,
             'tool_calls': [{'id': f'c{n}', 'type': 'function',
                             'function': {'name': 'run_code', 'arguments': json.dumps({'code': code})}}]},
            {'role': 'tool', 'tool_call_id': f'c{n}', 'content': result},
            {'role': 'assistant', 'content': reply}]


def _turns(n, **kw):
    messages = [m for i in range(n) for m in _turn(i, **kw)]
    display = [d for i in range(n) for d in (user_item(f'question {i}'),
                                             assistant_item('r', None, [], [], '', 'm'))]
    return {'messages': messages, 'display': display}


def _args(m):
    return [c['function']['arguments'] for c in m.get('tool_calls') or []]


def test_old_calls_keep_their_arguments_while_dropping_results_is_enough():
    conv = _turns(3, result='y' * 5000)
    limit = _chars(conv['messages']) - 6000
    out = prune(conv, 10_000_000, (limit, _chars))
    assert [m['content'] for m in out['messages'] if m['role'] == 'tool'] == [DROPPED, DROPPED, 'y' * 5000]
    assert [_args(m) for m in out['messages']] == [_args(m) for m in conv['messages']], 'no call was thinned'


def test_old_calls_lose_their_arguments_once_every_result_is_gone_oldest_first():
    import json
    from plaid_agent.core.conversation import ARGUMENTS_DROPPED

    conv = _turns(4, result='y' * 100)
    code_weight = _chars(conv['messages'][1]) - _chars({**conv['messages'][1], 'tool_calls': []})
    limit = _chars(conv['messages']) - 4 * 100 - code_weight // 2
    out = prune(conv, 10_000_000, (limit, _chars))
    assert all(m['content'] == DROPPED for m in out['messages'] if m['role'] == 'tool'), 'results go first'
    calls = [m for m in out['messages'] if m.get('tool_calls')]
    assert _args(calls[0]) == [ARGUMENTS_DROPPED], 'the oldest call goes first'
    assert _args(calls[1]) == _args(conv['messages'][5]), 'one stub was enough'
    # The stub is JSON a provider parses, and the call keeps its id, type and
    # name, and its answer right after it.
    assert isinstance(json.loads(ARGUMENTS_DROPPED), dict)
    stubbed = calls[0]['tool_calls'][0]
    assert (stubbed['id'], stubbed['type'], stubbed['function']['name']) == ('c0', 'function', 'run_code')
    assert out['messages'][2] == {'role': 'tool', 'tool_call_id': 'c0', 'content': DROPPED}
    assert len(out['messages']) == len(conv['messages'])
    assert sum(_chars(m) for m in out['messages']) <= limit


def test_the_newest_turn_and_every_user_message_stay_whole():
    conv = _turns(3, reply='r' * 5000)
    out = prune(conv, 10_000_000, (10, _chars))   # nothing can make it fit
    newest = conv['messages'][8:]
    assert out['messages'][8:] == [newest[0], newest[1], {**newest[2], 'content': DROPPED}, newest[3]], \
        'only its result, as stage one always took'
    assert [m for m in out['messages'] if m['role'] == 'user'] == [m for m in conv['messages'] if m['role'] == 'user']
    # A transcript that cannot fit is left over its limit, to be refused.
    assert sum(_chars(m) for m in out['messages']) > 10


def test_old_long_replies_are_cut_last_and_once():
    from plaid_agent.core.conversation import ARGUMENTS_DROPPED, REPLY_CUT
    from plaid_agent.core.limits import PRUNED_REPLY_KEPT_CHARS, PRUNED_REPLY_OVER_CHARS

    assert PRUNED_REPLY_KEPT_CHARS + len(REPLY_CUT) + 2 < PRUNED_REPLY_OVER_CHARS, 'a cut reply is never cut again'
    long_reply = 'Head of the reply. ' + 'r' * 6000
    conv = _turns(4, reply=long_reply)
    conv['messages'][7] = {**conv['messages'][7], 'content': 'short'}
    floor = sum(_chars(m) for m in prune(conv, 10_000_000, (1, _chars))['messages'])
    stubbed_only = [_arguments_stub(m) for m in conv['messages'][:12]] + conv['messages'][12:]
    limit = sum(_chars(m) for m in stubbed_only) - 3000
    out = prune(conv, 10_000_000, (limit, _chars))
    replies = [m['content'] for m in out['messages'] if m['role'] == 'assistant' and m.get('content')]
    assert replies[0] == f'{long_reply[:PRUNED_REPLY_KEPT_CHARS]}\n\n{REPLY_CUT}', 'the oldest long reply goes first'
    assert replies[1] == 'short', 'a short reply is never cut'
    assert replies[2] == long_reply, 'one cut was enough'
    assert replies[3] == long_reply, 'the newest turn stays whole'
    assert all(_args(m) == [ARGUMENTS_DROPPED] for m in out['messages'][:12] if m.get('tool_calls')), \
        'every old call lost its arguments before a reply was cut'
    # Pruned again, a cut reply stays as it is.
    again = prune(out, 10_000_000, (1, _chars))
    assert [m['content'] for m in again['messages'] if m['role'] == 'assistant' and m.get('content')][0] == replies[0]
    assert sum(_chars(m) for m in again['messages']) == floor


def _arguments_stub(m):
    from plaid_agent.core.conversation import _arguments_dropped
    return _arguments_dropped(m)


def test_a_conversation_heavy_with_run_code_now_fits():
    """The survey's dead conversation (2026-12-01): 82 run_code calls averaging
    3,700 characters, every result already dropped, a quarter of the rest in
    replies. Prune had nothing left to take and every later message was
    refused. Its calls' code now goes, and it fits."""
    code = 'rows = query("x")\n' * 205   # about 3,700 characters
    conv = _turns(82, code=code, reply='Here is what I found. ' * 70)
    before = _chars(conv['messages'])
    limit = int(before * 0.6)
    out = prune(conv, 10_000_000, (limit, _chars))
    assert sum(_chars(m) for m in out['messages']) <= limit
    assert out['messages'][-4:] == conv['messages'][-4:], 'the newest turn stays whole'
    assert [m for m in out['messages'] if m['role'] == 'user'] == [m for m in conv['messages'] if m['role'] == 'user']


def test_the_turn_of_a_plan_still_waiting_keeps_its_calls():
    """The model states a plan still waiting again from its own calls, so the
    turn that staged it is left whole like the newest one. Only that turn:
    the turns asked after it thin as any other (REV-PRUNE S1)."""
    from plaid_agent.core.conversation import ARGUMENTS_DROPPED

    conv = _turns(4)
    conv['display'][3] = {**conv['display'][3], 'plan': {'id': 'p1', 'ops': []}, 'status': None}
    out = prune(conv, 10_000_000, (1, _chars))
    calls = [m for m in out['messages'] if m.get('tool_calls')]
    was = [_args(m) for m in conv['messages'] if m.get('tool_calls')]
    assert [_args(m) for m in calls] == [[ARGUMENTS_DROPPED], was[1], [ARGUMENTS_DROPPED], was[3]], \
        'the waiting plan\'s turn and the newest stay whole, the turns between them do not'
    # Settled, the plan's turn is thinned like any other.
    conv['display'][3] = {**conv['display'][3], 'status': 'applied'}
    out = prune(conv, 10_000_000, (1, _chars))
    assert [_args(m) for m in out['messages'] if m.get('tool_calls')][:3] == [[ARGUMENTS_DROPPED]] * 3


def test_a_plan_left_waiting_early_does_not_keep_every_later_turn_whole():
    """A plan staged in turn 1 and left on its card while the user asked 19
    more questions: the transcript still comes under a limit it reaches with
    no plan waiting, and turn 1 keeps its call (REV-PRUNE S1)."""
    from plaid_agent.core.conversation import ARGUMENTS_DROPPED

    floor = sum(_chars(m) for m in prune(_turns(21), 10_000_000, (1, _chars))['messages'])
    limit = floor + 1000 + _chars(_turn(1)[1])
    conv = _turns(21)
    conv['display'][3] = {**conv['display'][3], 'plan': {'id': 'p1', 'ops': []}, 'status': None}
    out = prune(conv, 10_000_000, (limit, _chars))
    assert sum(_chars(m) for m in out['messages']) <= limit
    calls = [m for m in out['messages'] if m.get('tool_calls')]
    assert _args(calls[1]) == _args(conv['messages'][5]), 'the waiting plan\'s turn stays whole'
    assert _args(calls[2]) == [ARGUMENTS_DROPPED], 'a turn after it thins'
    assert _args(calls[-1]) == _args(conv['messages'][-3]), 'the newest turn stays whole'


def test_a_record_over_its_byte_budget_thins_old_calls_with_the_transcript_under_its_limit():
    """The transcript fits the model's window, but the stored record is over
    the byte budget its server allows: old code goes all the same, so the
    save is not refused (REV-PRUNE S5)."""
    from plaid_agent.core.conversation import ARGUMENTS_DROPPED

    conv = _turns(6, code='x = 1\n' * 6000)
    size = conversation_bytes(conv)
    out = prune(conv, size // 2, (10 ** 9, _chars))
    assert conversation_bytes(out) <= size // 2
    calls = [m for m in out['messages'] if m.get('tool_calls')]
    assert _args(calls[0]) == [ARGUMENTS_DROPPED]
    assert _args(calls[-1]) == _args(conv['messages'][-3]), 'the newest turn stays whole'


def _with_steps(conv, steps):
    conv['display'] = [{**d, 'steps': list(steps)} if d.get('kind') == 'assistant' else d for d in conv['display']]
    return conv


HEAVY_STEPS = [{'id': f's{k}', 'name': 'read', 'label': 'Read', 'said': 'z' * 2000} for k in range(25)]


def test_a_record_over_its_byte_budget_drops_old_steps_before_what_the_model_remembers():
    """The transcript fits its window and the record is over its byte budget
    by less than one old step list: the steps go, and no call or reply of
    the model's is thinned (REV2-CORE M1)."""
    import json
    long_reply = 'word ' * 800
    conv = _with_steps(_turns(6, code='x = 1\n' * 600, reply=long_reply), HEAVY_STEPS)
    budget = conversation_bytes(conv) - len(json.dumps(HEAVY_STEPS)) // 2
    out = prune(conv, budget, (10 ** 9, _chars))
    assert conversation_bytes(out) <= budget
    assert out['messages'] == conv['messages'], 'the transcript is as it was'
    assert out['display'][1]['steps'] == [] and out['display'][3]['steps'] == HEAVY_STEPS


def test_a_record_still_over_with_every_old_step_gone_thins_old_calls_last():
    """The display stages cannot bring the record under its byte budget: then
    the model's old code goes, after every old step list (REV2-CORE M1)."""
    from plaid_agent.core.conversation import ARGUMENTS_DROPPED

    conv = _with_steps(_turns(6, code='x = 1\n' * 6000), HEAVY_STEPS[:2])
    size = conversation_bytes(conv)
    out = prune(conv, size // 2, (10 ** 9, _chars))
    assert conversation_bytes(out) <= size // 2
    assert all(d['steps'] == [] for d in out['display'][:-1] if d.get('kind') == 'assistant')
    assert _args([m for m in out['messages'] if m.get('tool_calls')][0]) == [ARGUMENTS_DROPPED]


def test_a_transcript_over_its_limit_thins_old_calls_and_keeps_the_steps():
    """Over the model's window with the record under its byte budget: the
    transcript stages run, and the display is left as it was."""
    from plaid_agent.core.conversation import ARGUMENTS_DROPPED

    conv = _with_steps(_turns(4), HEAVY_STEPS[:2])
    out = prune(conv, 10 ** 9, (1, _chars))
    assert out['display'] == conv['display']
    assert _args([m for m in out['messages'] if m.get('tool_calls')][0]) == [ARGUMENTS_DROPPED]


def test_a_question_asked_again_is_found_from_the_end():
    """The same words asked twice ("go on"): the newest turn starts at the
    later one."""
    from plaid_agent.core.conversation import ARGUMENTS_DROPPED

    conv = _turns(3)
    for i in (0, 2):
        conv['messages'][4 * i] = {'role': 'user', 'content': 'go on'}
        conv['display'][2 * i] = user_item('go on')
    out = prune(conv, 10_000_000, (1, _chars))
    assert [_args(m) for m in out['messages'] if m.get('tool_calls')][:2] == [[ARGUMENTS_DROPPED]] * 2
    assert out['messages'][9] == conv['messages'][9]


def test_a_failed_turns_kept_steps_are_thinned_before_its_retry():
    """Retry asks the question again after the steps a failed turn kept, up
    to 15,000 characters of code a try. Those steps are older than the
    question asked again, so they go like any old call."""
    from plaid_agent.core.conversation import ARGUMENTS_DROPPED, FAILED_TURN

    conv = _turns(2)
    q = conv['messages'][4]
    failed = [{**m, FAILED_TURN: True} for m in conv['messages'][5:7]] + [
        {'role': 'user', 'content': '(note) Your turn ended here without a reply.', FAILED_TURN: True}]
    conv['messages'] = conv['messages'][:5] + failed + [q]
    conv['display'] = conv['display'][:3] + [error_item('The model service refused the request.', 'model'),
                                             user_item('question 1')]
    out = prune(conv, 10_000_000, (1, _chars))
    assert [_args(m) for m in out['messages'] if m.get('tool_calls')] == [[ARGUMENTS_DROPPED]] * 2
    assert out['messages'][-1] == q


def test_a_model_of_unknown_window_thins_old_calls_by_bytes_too():
    from plaid_agent.core.conversation import ARGUMENTS_DROPPED

    conv = _turns(3, code='x' * (CONVERSATION_BUDGET // 2))
    out = prune(conv, 100_000_000)
    assert conversation_bytes({'messages': out['messages']}) <= CONVERSATION_BUDGET
    calls = [m for m in out['messages'] if m.get('tool_calls')]
    assert _args(calls[0]) == [ARGUMENTS_DROPPED] and _args(calls[2]) == _args(conv['messages'][9])


def test_a_new_plan_replaces_every_plan_still_waiting_and_no_other():
    """Luke's ruling (2026-10-05). Eline's thread had two approvable cards over
    overlapping changes after the model restaged its plan without Q. A settled
    plan keeps its outcome."""
    from plaid_agent.core.conversation import replace_undecided

    def item(pid, status=None, **extra):
        return {**assistant_item('a', {'id': pid, 'summary': '1 field value', 'ops': [{'kind': 'x'}],
                                       'changes': [{'label': 'l'}], 'documents': [],
                                       'proposed': [['x', 't', None]]},
                                 [], [], '', 'm'), 'status': status, **extra}

    display = [user_item('q'), item('waiting'), item('applied', 'applied'),
               item('waiting too'), assistant_item('no plan', None, [], [], '', 'm')]
    out = replace_undecided(display)
    assert out[1]['status'] == 'replaced' and out[1]['settled_at']
    assert 'ops' not in out[1]['plan'] and out[1]['plan']['op_count'] == 1
    assert out[2]['status'] == 'applied'
    assert out[3]['status'] == 'replaced'
    assert out[0] == display[0] and out[4] == display[4]


def test_a_record_over_its_byte_budget_is_brought_under_it_whatever_the_budget():
    """A dropped result leaves its stand-in, so it saves its bytes less the
    stand-in's: a budget a few bytes short of what one drop saves needs a
    second, and the record never comes back over a budget it can meet."""
    conv = _turns(4, result='y' * 1000)
    size = conversation_bytes(conv)
    floor = conversation_bytes(prune(conv, 1, (10 ** 9, _chars)))
    for budget in range(size - 1100, size - 900):
        out = prune(conv, budget, (10 ** 9, _chars))
        assert floor > budget or conversation_bytes(out) <= budget, budget


def test_old_steps_go_before_old_citations():
    """Citations are the evidence a reply rests on, so a record over its
    byte budget by less than one old step list keeps them."""
    import json
    cites = [{'text': 'c' * 2000}]
    conv = _with_steps(_turns(6), HEAVY_STEPS)
    conv['display'] = [{**d, 'citations': cites} if d.get('kind') == 'assistant' else d for d in conv['display']]
    budget = conversation_bytes(conv) - len(json.dumps(HEAVY_STEPS)) // 2
    out = prune(conv, budget, (10 ** 9, _chars))
    assert conversation_bytes(out) <= budget
    assert out['display'][1]['steps'] == [] and all(d['citations'] == cites for d in out['display']
                                                    if d.get('kind') == 'assistant')


def test_an_old_reply_under_the_mark_is_never_cut():
    from plaid_agent.core.limits import PRUNED_REPLY_OVER_CHARS
    reply = 'r' * PRUNED_REPLY_OVER_CHARS
    conv = _turns(4, reply=reply)
    out = prune(conv, 10_000_000, (1, _chars))
    assert [m['content'] for m in out['messages'] if m['role'] == 'assistant' and m.get('content')] == [reply] * 4


def test_a_call_whose_arguments_are_shorter_than_the_stub_keeps_them():
    """The stub replaces only what it is lighter than: a call is never made
    heavier, and one with no arguments to speak of stays as it was."""
    conv = _turns(4, code='')
    for m in conv['messages']:
        for c in m.get('tool_calls') or []:
            c['function']['arguments'] = '{}'
    out = prune(conv, 10_000_000, (1, _chars))
    assert [_args(m) for m in out['messages']] == [_args(m) for m in conv['messages']]


def test_the_newest_reply_keeps_its_steps_and_citations_when_the_record_stays_over():
    """The display stages leave the last item whole, the reply on screen,
    even when what the older ones give up does not bring the record under
    its budget."""
    conv = _with_steps(_turns(3), HEAVY_STEPS[:1])
    conv['display'][-1] = {**conv['display'][-1], 'steps': HEAVY_STEPS, 'citations': [{'text': 'c' * 5000}]}
    out = prune(conv, conversation_bytes(conv) // 4, (10 ** 9, _chars))
    assert out['display'][1]['steps'] == []
    assert out['display'][-1] == conv['display'][-1]


def test_a_record_over_its_byte_budget_by_its_steps_is_brought_under_it_whatever_the_budget():
    """An old step list taken leaves an empty list in its place, so it saves
    its bytes less the empty list's: the record never comes back a byte or
    two over a budget it can meet."""
    import json
    conv = _with_steps(_turns(3), HEAVY_STEPS[:1])
    size = conversation_bytes(conv)
    weight = len(json.dumps(HEAVY_STEPS[:1], separators=(',', ':')))
    for budget in range(size - weight - 5, size - weight + 5):
        out = prune(conv, budget, (10 ** 9, _chars))
        assert conversation_bytes(out) <= budget, budget


def test_the_newest_turn_is_kept_whole_from_its_question_when_a_note_follows_its_calls():
    """A failed turn's kept steps end in a note, a user message after the
    question: the newest turn still starts at the question, so its call is
    kept whole when the record is saved, and older ones thin first."""
    from plaid_agent.core.conversation import ARGUMENTS_DROPPED, FAILED_TURN

    conv = _turns(3)
    failed = [{**m, FAILED_TURN: True} for m in conv['messages'][9:11]] + [
        {'role': 'user', 'content': '(note) Your turn ended here without a reply.', FAILED_TURN: True}]
    conv['messages'] = conv['messages'][:9] + failed
    conv['display'] = conv['display'][:5] + [error_item('The model service refused the request.', 'model')]
    out = prune(conv, 10_000_000, (1, _chars))
    calls = [m for m in out['messages'] if m.get('tool_calls')]
    assert [_args(m) for m in calls[:2]] == [[ARGUMENTS_DROPPED]] * 2
    assert _args(calls[2]) == _args(conv['messages'][9])
