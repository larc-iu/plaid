"""The loaded models (least recently used goes first, never one in use) and
the request queue (one at a time, in arrival order, a stopped request leaves)."""

import threading
import time

import pytest

from plaid_models.cache import ModelCache, RequestQueue


def test_the_least_recently_used_idle_model_is_dropped():
    c = ModelCache(2)
    for k in ('a', 'b'):
        with c.using(k, lambda: k.upper()):
            pass
    with c.using('a', lambda: pytest.fail('a is loaded')):
        pass
    with c.using('c', lambda: 'C'):
        pass
    assert c.loaded() == ['a', 'c'] and c.dropped == ['b']


def test_a_model_in_use_is_never_dropped():
    c = ModelCache(1)
    with c.using('a', lambda: 'A') as a:
        with c.using('b', lambda: 'B'):
            assert set(c.loaded()) == {'a', 'b'}
        assert a == 'A' and 'a' in c.loaded()
    assert c.loaded() == ['a'] and c.dropped == ['b']


def test_a_model_no_channel_serves_is_discarded():
    c = ModelCache(3)
    for k in ('a', 'b'):
        with c.using(k, lambda: k):
            pass
    c.discard(lambda k: k == 'b')
    assert c.loaded() == ['b']


def test_requests_take_turns_in_arrival_order():
    q = RequestQueue()
    order, waits = [], []
    gate = threading.Event()

    def first():
        with q.turn():
            gate.wait(5)
            order.append(1)

    def later(n):
        with q.turn(lambda ahead: waits.append((n, ahead)), interval=0.05):
            order.append(n)

    t1 = threading.Thread(target=first)
    t1.start()
    time.sleep(0.05)
    t2 = threading.Thread(target=later, args=(2,))
    t2.start()
    time.sleep(0.05)
    t3 = threading.Thread(target=later, args=(3,))
    t3.start()
    time.sleep(0.15)
    gate.set()
    for t in (t1, t2, t3):
        t.join(5)
    assert order == [1, 2, 3]
    assert (2, 1) in waits and (3, 2) in waits


def test_a_request_stopped_while_waiting_leaves_the_queue():
    q = RequestQueue()
    gate = threading.Event()
    order = []

    class Stopped(BaseException):
        pass

    def first():
        with q.turn():
            gate.wait(5)

    def stopped():
        def wait(ahead):
            raise Stopped()
        try:
            with q.turn(wait):
                order.append('never')
        except Stopped:
            order.append('left')

    def last():
        with q.turn(interval=0.05):
            order.append('last')

    t1 = threading.Thread(target=first)
    t1.start()
    time.sleep(0.05)
    stopped()
    t3 = threading.Thread(target=last)
    t3.start()
    gate.set()
    t1.join(5)
    t3.join(5)
    assert order == ['left', 'last'] and q.waiting() == 0


def test_a_dropped_model_is_freed_before_the_next_loads():
    import weakref

    class Model:
        pass

    refs, freed = [], []
    c = ModelCache(1, on_free=lambda: freed.append([r() is None for r in refs]))

    def load():
        m = Model()
        refs.append(weakref.ref(m))
        return m

    with c.using('a', load):
        pass
    with c.using('b', load):
        pass
    # Room was made, and memory given back, before b loaded: a is gone by then.
    assert freed == [[True]] and c.loaded() == ['b']
    c.discard(lambda k: False)
    c.free_pending()
    assert freed[-1] == [True, True]
    c.free_pending()
    assert len(freed) == 2  # nothing dropped since: nothing to give back
