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


# --- idle drop and the GPU memory cap, with faked costs and a fake clock ---------------

MB = 1024 * 1024


class Gpu:
    """A fake GPU: loads add to what is allocated, and closing gives it back."""

    def __init__(self):
        self.allocated = 0

    def probe(self):
        return self.allocated


class Clock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now


class Model:
    def __init__(self, gpu, mb):
        self.gpu, self.mb = gpu, mb
        gpu.allocated += mb * MB

    def close(self):
        self.gpu.allocated -= self.mb * MB


class Base:
    """A shared base: open while any adapter is attached."""

    def __init__(self, gpu, mb):
        self.gpu, self.mb, self.names = gpu, mb, set()

    def attach(self, name, mb):
        if not self.names:
            self.gpu.allocated += self.mb * MB
        self.names.add(name)
        self.gpu.allocated += mb * MB

    def detach(self, name, mb):
        self.names.discard(name)
        self.gpu.allocated -= mb * MB
        if not self.names:
            self.gpu.allocated -= self.mb * MB


class Adapter:
    cache_weight = 0

    def __init__(self, base, name, mb=20):
        self.shares, self.name, self.mb = base, name, mb
        base.attach(name, mb)

    def close(self):
        self.shares.detach(self.name, self.mb)


def cache(gpu, clock=None, **kw):
    logged = []
    c = ModelCache(on_free=lambda: None, probe=gpu.probe, clock=clock or Clock(), log=logged.append, **kw)
    return c, logged


def use(c, key, load, kind=None):
    with c.using(key, load, kind=kind):
        pass


def test_a_model_idle_for_idle_seconds_is_dropped_and_the_next_request_loads_it_again():
    gpu, clock = Gpu(), Clock()
    c, logged = cache(gpu, clock, idle_seconds=15 * 60)
    loads = []
    use(c, 'a', lambda: loads.append('a') or Model(gpu, 100))
    clock.now = 14 * 60
    c.drop_idle()
    assert c.loaded() == ['a']
    clock.now = 15 * 60
    c.drop_idle()
    assert c.loaded() == [] and c.drops == [('a', 'idle')] and gpu.allocated == 0
    assert 'Dropped model a (idle).' in logged
    use(c, 'a', lambda: loads.append('a') or Model(gpu, 100))
    assert loads == ['a', 'a']


def test_a_model_in_use_is_never_dropped_for_idling():
    gpu, clock = Gpu(), Clock()
    c, _ = cache(gpu, clock, idle_seconds=60)
    with c.using('a', lambda: Model(gpu, 100)):
        clock.now = 3600
        c.drop_idle()
        assert c.loaded() == ['a']
    # Its use just ended: idle from now on.
    c.drop_idle()
    assert c.loaded() == ['a']
    clock.now = 3660
    c.drop_idle()
    assert c.loaded() == []


def test_a_shared_base_leaves_with_its_last_adapter():
    gpu, clock = Gpu(), Clock()
    c, _ = cache(gpu, clock, idle_seconds=60)
    base = Base(gpu, 3000)
    use(c, 'a', lambda: Adapter(base, 'a'))
    clock.now = 30
    use(c, 'b', lambda: Adapter(base, 'b'))
    assert gpu.allocated == 3040 * MB
    clock.now = 60
    c.drop_idle()
    assert c.loaded() == ['b'] and gpu.allocated == 3020 * MB
    clock.now = 90
    c.drop_idle()
    assert c.loaded() == [] and gpu.allocated == 0 and not base.names


def test_zero_and_none_mean_never_and_the_count_holds_without_a_cap():
    gpu, clock = Gpu(), Clock()
    for idle in (0, None):
        c, _ = cache(gpu, clock, idle_seconds=idle, capacity=2)
        use(c, 'a', lambda: Model(gpu, 100))
        clock.now += 10 ** 6
        c.drop_idle()
        assert c.loaded() == ['a']
    # No cap: count-based, whatever the costs.
    for cap in (0, None):
        c, _ = cache(Gpu(), capacity=2, memory_mb=cap)
        for k in 'abc':
            use(c, k, lambda: Model(gpu, 50000))
        assert c.loaded() == ['b', 'c'] and c.drops == [('a', 'room')]


def test_under_a_cap_models_are_juggled_least_recently_used_first():
    gpu = Gpu()
    c, logged = cache(gpu, capacity=1, memory_mb=1000)
    seen = []

    def load(mb=400):
        seen.append(gpu.allocated // MB)
        return Model(gpu, mb)
    use(c, 'a', load, kind='m')
    # b is new, of a kind measured at 400: it fits beside a.
    use(c, 'b', load, kind='m')
    use(c, 'a', lambda: pytest.fail('a is loaded'), kind='m')
    # c borrows its kind's 400: b, the least recently used, goes before c loads.
    use(c, 'c', load, kind='m')
    assert seen == [0, 400, 400] and c.loaded() == ['a', 'c'] and c.drops == [('b', 'room')]
    assert 'Dropped model b (room).' in logged
    # b's own cost is known: room is made before it loads.
    use(c, 'b', load, kind='m')
    assert seen[-1] == 400 and c.loaded() == ['c', 'b'] and c.drops[-1] == ('a', 'room')
    assert c.summary() == 'Models loaded: 2, 800 MB held, cap 1000 MB.'


def test_a_shared_base_counts_once_under_a_cap():
    gpu = Gpu()
    c, _ = cache(gpu, memory_mb=3200)
    base = Base(gpu, 3000)
    for k in 'abcd':
        use(c, k, lambda k=k: Adapter(base, k), kind='nllb')
    # The base and four adapters: 3080 MB.
    assert c.loaded() == list('abcd') and c.summary().startswith('Models loaded: 4, 3080 MB held')
    use(c, 'other', lambda: Model(gpu, 500))
    # Room for 500 more: the adapters go, the base with the last of them.
    assert c.loaded() == ['other'] and not base.names and gpu.allocated == 500 * MB


def test_a_pinned_model_survives_the_cap():
    gpu = Gpu()
    c, _ = cache(gpu, memory_mb=1000)
    with c.using('a', lambda: Model(gpu, 600)):
        with c.using('b', lambda: Model(gpu, 600)):
            # Both in use: over the cap, and neither goes.
            assert c.loaded() == ['a', 'b'] and c.drops == []
        # b's use ended while a's goes on: b is the one that may go.
        assert c.loaded() == ['a'] and c.drops == [('b', 'room')]
    assert c.loaded() == ['a']


def test_a_model_over_the_cap_loads_alone_and_says_so():
    gpu = Gpu()
    c, logged = cache(gpu, memory_mb=1000)
    use(c, 'small', lambda: Model(gpu, 300))
    use(c, 'huge', lambda: Model(gpu, 2500))
    assert c.loaded() == ['huge'] and c.drops == [('small', 'room')]
    assert any('huge needs 2500 MB, over the cap of 1000 MB' in line for line in logged)


def test_a_sync_drops_and_frees_nothing_while_a_load_is_measured():
    """Another model's memory given back during a load would be counted
    against the load: its cost would read as less than it is."""
    gpu, clock = Gpu(), Clock()
    freed = []
    c = ModelCache(on_free=lambda: freed.append(1), probe=gpu.probe, clock=clock, idle_seconds=60,
                   memory_mb=10000)
    use(c, 'old', lambda: Model(gpu, 1000), kind='m')
    clock.now = 120

    def load():
        # A sync tick arrives while the new model loads.
        c.drop_idle()
        c.discard(lambda k: False)
        c.free_pending()
        return Model(gpu, 500)
    use(c, 'new', load, kind='m')
    assert c.loaded() == ['old', 'new'] and c._cost['new'] == 500 * MB and freed == []
    c.drop_idle()
    c.free_pending()
    assert c.loaded() == ['new'] and freed == [1]


def test_a_load_that_fails_leaves_the_sync_free_to_drop():
    gpu, clock = Gpu(), Clock()
    c, _ = cache(gpu, clock, idle_seconds=60)
    use(c, 'old', lambda: Model(gpu, 100))

    def broken():
        raise OSError('no such file')
    with pytest.raises(OSError):
        use(c, 'new', broken)
    clock.now = 120
    c.drop_idle()
    assert c.loaded() == [] and c._pins == {}


def test_a_long_request_leaves_its_model_used_at_its_end():
    gpu, clock = Gpu(), Clock()
    c, _ = cache(gpu, clock, idle_seconds=15 * 60)
    with c.using('a', lambda: Model(gpu, 100)):
        clock.now = 20 * 60  # a 20-minute request
    clock.now += 30  # the next sync
    c.drop_idle()
    assert c.loaded() == ['a']


def test_a_model_dropped_for_idling_is_freed_at_the_same_sync(tmp_path):
    import igt_fake as F
    from test_serve import SyncClient, trained_home
    from plaid_models.plugins import Plugins
    from plaid_models.serve import Host
    home = trained_home(tmp_path)
    host = Host(None, home, Plugins(), sync_client=SyncClient(F.project()), idle_minutes=1, log=lambda m: None)
    freed = []
    host.cache._on_free = lambda: freed.append(1)
    now = [0.0]
    host.cache._clock = lambda: now[0]
    host.sync()
    [spec] = [s for s, _r, _s in host.channels.values()]
    with host.cache.using(spec.run_id, lambda: object()):
        pass
    now[0] = 61
    host.sync()
    assert host.cache.loaded() == [] and freed == [1]


def test_under_a_cap_a_model_of_a_kind_never_measured_loads_with_no_idle_model_beside_it():
    gpu = Gpu()
    c, _ = cache(gpu, memory_mb=8000)
    use(c, 'a', lambda: Model(gpu, 1000), kind='cwomp')
    use(c, 'b', lambda: Model(gpu, 1000), kind='cwomp')
    seen = []
    use(c, 'n', lambda: seen.append(gpu.allocated // MB) or Model(gpu, 3000), kind='nllb')
    # Nothing is known of nllb: every idle model went before it loaded.
    assert seen == [0] and c.loaded() == ['n'] and c.drops == [('a', 'room'), ('b', 'room')]
    # A model in use stays, even then.
    with c.using('a', lambda: Model(gpu, 1000), kind='cwomp'):
        use(c, 'm', lambda: Model(gpu, 500), kind='memory')
        assert c.loaded() == ['a', 'm']


def test_a_new_run_borrows_its_plugins_cost_and_its_bases():
    gpu = Gpu()
    c, _ = cache(gpu, memory_mb=4000)
    base = Base(gpu, 3000)
    use(c, 'r1', lambda: Adapter(base, 'r1'), kind='nllb')
    # A new nllb run with its base loaded borrows the adapter's cost (booked 0): nothing goes.
    use(c, 'r2', lambda: Adapter(base, 'r2'), kind='nllb')
    assert c.drops == [] and c.loaded() == ['r1', 'r2']
    c.discard(lambda k: False)
    assert not base.names
    use(c, 'g1', lambda: Model(gpu, 1500), kind='cwomp')
    # With its base gone, a new nllb run borrows the base's 3000 too: g1 makes room before it loads.
    seen = []
    use(c, 'r3', lambda: seen.append(gpu.allocated // MB) or Adapter(base, 'r3'), kind='nllb')
    assert seen == [0] and c.loaded() == ['r3'] and c.drops[-1] == ('g1', 'room')
    # A new cwomp run borrows 1500: r3 and its base go before it loads.
    use(c, 'g2', lambda: seen.append(gpu.allocated // MB) or Model(gpu, 1500), kind='cwomp')
    assert seen[-1] == 0 and c.loaded() == ['g2'] and not base.names


def test_without_a_cap_the_kind_changes_nothing():
    for kind in (None, 'new'):
        gpu = Gpu()
        c, _ = cache(gpu, capacity=2)
        for k in 'ab':
            use(c, k, lambda: Model(gpu, 50000), kind='old')
        use(c, 'c', lambda: Model(gpu, 50000), kind=kind)
        assert c.loaded() == ['b', 'c'] and c.drops == [('a', 'room')]
