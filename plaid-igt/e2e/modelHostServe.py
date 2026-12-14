"""For admin-model-server.spec.js: a real ``plaid_models serve`` with a
training under way and one waiting. It makes two IGT projects as
plaid-models' live tests make one, trains the first once with the CPU
``lookup`` plug-in, then records the first's gloss as training under a pass
of another process (it holds the home's ``train.lock``, as a command-line
pass does) and the second's gloss as asked for. It prints both project ids
as JSON on one line, then serves until interrupted.

With ``--fail-pass``, for a second account's server: it makes one project,
runs a nightly pass in which that project fails on an error, prints the
project's id as JSON, then serves.

  python modelHostServe.py --url URL --token-file FILE --home DIR [--fail-pass]
"""

import argparse
import fcntl
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(REPO / 'plaid-models' / 'tests'), str(REPO / 'plaid-models' / 'src'),
                str(REPO / 'plaid-client-py' / 'src')]

import igt_fake as F  # noqa: E402
from plaid_client import PlaidClient  # noqa: E402
from plaid_models import cli  # noqa: E402
from plaid_models.home import Home  # noqa: E402
from plaid_models.trainer import Trainer  # noqa: E402
from test_live import seed  # noqa: E402

WORDS = ['ev=house', 'gel+iyor=come+PROG', 'kedi=cat', 'su=water', 'bak+tı=look+PST']


def docs(n):
    return [F.document(f'd{i}', [F.human_sentence(*[WORDS[(i + k + j) % 5] for j in range(3)])
                                 for k in range(2)]) for i in range(n)]


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument('--url', required=True)
    p.add_argument('--token-file', required=True)
    p.add_argument('--home', required=True)
    p.add_argument('--fail-pass', action='store_true')
    args = p.parse_args()
    client = PlaidClient(args.url, Path(args.token_file).read_text(encoding='utf-8').strip())
    base = ['--url', args.url, '--token-file', args.token_file, '--home', args.home, '--plugin', 'lookup']
    # The logs go to stderr, so stdout holds the answer alone.
    out = sys.stdout
    if args.fail_pass:
        a, _ids = seed(client, docs(12))
        sys.stdout = sys.stderr
        try:
            def fails(self, project_id):
                raise RuntimeError('This project fails, for the test.')

            real, Trainer.project_pass = Trainer.project_pass, fails
            cli.main(['train', *base])
            Trainer.project_pass = real
            print(json.dumps({'projectId': a}), file=out, flush=True)
            cli.main(['serve', *base, '--sync-interval', '5'])
        finally:
            sys.stdout = out
        return
    a, a_ids = seed(client, docs(12))
    b, b_ids = seed(client, docs(2))
    sys.stdout = sys.stderr
    try:
        cli.main(['train', *base, '--project', a])
        records = Home(args.home).records
        lock = open(Path(args.home) / 'train.lock', 'a')
        fcntl.flock(lock, fcntl.LOCK_EX)
        records.add_run(project_id=a, field_id=a_ids[F.GLOSS], field_name='Gloss', plugin='lookup',
                        status='training', snapshot={'trigger': 'grew'})
        records.ask(b, b_ids[F.GLOSS], 'Gloss', 'lookup')
        print(json.dumps({'projectId': a, 'waitingProjectId': b}), file=out, flush=True)
        cli.main(['serve', *base, '--sync-interval', '5'])
    finally:
        sys.stdout = out


if __name__ == '__main__':
    main()
