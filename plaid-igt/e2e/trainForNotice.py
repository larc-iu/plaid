"""For trained-models-notices.spec.js: make an IGT project with a gloss
field switched on and twelve analyzed documents, as plaid-models' live tests
make one, then run one ``plaid_models train`` pass over it with the CPU
``lookup`` plug-in. Prints the project's id and the training's run id as
JSON.

  python trainForNotice.py --url URL --token-file FILE --home DIR
"""

import argparse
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
from test_live import seed  # noqa: E402

WORDS = ['ev=house', 'gel+iyor=come+PROG', 'kedi=cat', 'su=water', 'bak+tı=look+PST']


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument('--url', required=True)
    p.add_argument('--token-file', required=True)
    p.add_argument('--home', required=True)
    args = p.parse_args()
    client = PlaidClient(args.url, Path(args.token_file).read_text(encoding='utf-8').strip())
    docs = [F.document(f'd{i}', [F.human_sentence(*[WORDS[(i + k + j) % 5] for j in range(3)])
                                 for k in range(2)]) for i in range(12)]
    pid, ids = seed(client, docs)
    # The training's own log goes to stderr, so stdout holds the answer alone.
    out = sys.stdout
    sys.stdout = sys.stderr
    try:
        cli.main(['train', '--url', args.url, '--token-file', args.token_file, '--home', args.home,
                  '--plugin', 'lookup', '--project', pid])
    finally:
        sys.stdout = out
    run = Home(args.home).records.last_run(pid, ids[F.GLOSS])
    print(json.dumps({'projectId': pid, 'runId': run['id']}))


if __name__ == '__main__':
    main()
