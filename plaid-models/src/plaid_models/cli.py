"""plaid-models: models trained on a Plaid IGT project's own analyses,
offered back to it as services.

  python -m plaid_models train --url URL --token-file FILE [--project ID ...] [--dry-run]
      One pass over the IGT projects the token reaches, then exit. Run it
      from a nightly timer. Trains a gloss field when it has no model yet,
      when its eligible sentences grew by a fifth, or when its held-out set
      changed, and keeps the better of the new model and the one in use.

  python -m plaid_models serve --url URL --token-file FILE
      Offers every model in use as a service on its project, and follows
      the records as models are trained, replaced or switched off.

  python -m plaid_models rollback --project ID --field ID
      Puts a field's previous model back in use.

  python -m plaid_models status [--project ID]
      Prints the records' view of each field.

Both train and serve speak only Plaid's REST API, with an admin token
(``--token-file``, a file holding a named API token). They share a home
folder (``--home``, default ~/.local/share/plaid-models). CWoMP, the
default model, needs the ``cwomp`` extra:
``pip install 'larc-plaid-models[cwomp]'``.
"""

import argparse
import json
import sys
from pathlib import Path

from .home import DEFAULT_HOME, Home
from .plugins import Plugins, add_arguments as add_plugin_arguments


def _client(url: str, token_file: str):
    from plaid_client import PlaidClient
    token = Path(token_file).expanduser().read_text(encoding='utf-8').strip()
    if not token:
        raise SystemExit(f'{token_file} is empty.')
    return PlaidClient(url, token)


def _common(p: argparse.ArgumentParser, connect: bool = True) -> None:
    p.add_argument('--home', default=str(DEFAULT_HOME), help=f'The home folder (default: {DEFAULT_HOME})')
    if connect:
        p.add_argument('--url', required=True, help='The Plaid server, e.g. http://localhost:8080')
        p.add_argument('--token-file', required=True, help='A file holding an admin\'s API token')


def parser() -> argparse.ArgumentParser:
    top = argparse.ArgumentParser(prog='plaid-models', description='Models trained on a Plaid IGT project')
    sub = top.add_subparsers(dest='command', required=True)

    t = sub.add_parser('train', help='One training pass over the projects')
    _common(t)
    t.add_argument('--project', action='append', default=[], metavar='ID', help='Only this project (repeatable)')
    t.add_argument('--plugin', default='cwomp', help='The model to train (default: cwomp, also: lookup)')
    t.add_argument('--dry-run', action='store_true', help='Say what would be trained, train and write nothing')
    t.add_argument('--retry-failed', action='store_true',
                   help='Train a field again even on the data its last run failed on')
    add_plugin_arguments(t)

    s = sub.add_parser('serve', help='Offer the models in use as services')
    _common(s)
    s.add_argument('--max-loaded', type=int, default=2, help='Models kept loaded at once (default: 2)')
    s.add_argument('--sync-interval', type=float, default=30.0, help='Seconds between syncs (default: 30)')
    add_plugin_arguments(s)

    r = sub.add_parser('rollback', help='Put a field\'s previous model back in use')
    _common(r, connect=False)
    r.add_argument('--project', required=True, metavar='ID')
    r.add_argument('--field', required=True, metavar='ID', help='The gloss field\'s span layer id')

    st = sub.add_parser('status', help='Print the records\' view of each field')
    _common(st, connect=False)
    st.add_argument('--project', default=None, metavar='ID')
    return top


def check_installed(plugins: Plugins, names) -> None:
    """Stop with one plain line when a plug-in's libraries are missing (CWoMP:
    the ``cwomp`` extra), before anything else is read or written."""
    for name in names:
        check = getattr(plugins.get(name), 'check_installed', None)
        if check:
            check()


def plugins_in_use(home: Home) -> set:
    return {r['plugin'] for r in (home.records.run(a.run_id) for a in home.records.all_active()) if r}


def main(argv=None) -> None:
    try:
        sys.stdout.reconfigure(line_buffering=True)
    except Exception:  # noqa: BLE001
        pass
    args = parser().parse_args(argv)
    home = Home(args.home)
    if args.command == 'train':
        if not args.dry_run:
            check_installed(Plugins(args), [args.plugin])
        from .trainer import Trainer
        Trainer(_client(args.url, args.token_file), home, Plugins(args), args.plugin,
                dry_run=args.dry_run, retry_failed=args.retry_failed).run(args.project)
    elif args.command == 'serve':
        check_installed(Plugins(args), sorted(plugins_in_use(home)))
        from .serve import Host
        Host(_client(args.url, args.token_file), home, Plugins(args), capacity=args.max_loaded,
             sync_interval=args.sync_interval, sync_client=_client(args.url, args.token_file)).run_forever()
    elif args.command == 'rollback':
        now = home.records.rollback(args.project, args.field)
        if now is None:
            raise SystemExit('No previous model to go back to.')
        print(f'Model {now} is in use again. A running server switches to it at its next sync.')
    elif args.command == 'status':
        for a in home.records.all_active():
            if args.project and a.project_id != args.project:
                continue
            print(json.dumps({'project': a.project_id, 'field': a.field_id, 'model': a.run_id,
                              'previous': a.previous_run_id}))
        projects = [args.project] if args.project else sorted({r['project_id'] for r in home.records.runs()})
        for pid in projects:
            for fid, st in sorted(home.records.states(pid).items()):
                print(json.dumps({'project': pid, 'field': fid, 'state': st['state'], 'reason': st['reason'],
                                  'eligible': st['eligible']}))
