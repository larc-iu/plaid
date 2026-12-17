"""plaid-models: models trained on a Plaid IGT project's own analyses,
offered back to it as services.

  python -m plaid_models train --url URL --token-file FILE [--project ID ...] [--dry-run]
      One pass over the IGT projects the token covers, then exit. Run it
      from a nightly timer. --translation-plugin nllb also trains each
      project's translation field, --speech-plugin mms each project's
      speech-to-text model, on its time-aligned segments, and --tag-plugin
      crf each word or morpheme field other than a gloss field.
      Trains a field switched on when it has no model yet,
      when its eligible sentences grew by a fifth, or when its held-out set
      changed, and keeps the better of the new model and the one in use.
      Each training that ends posts one notice to the project's
      maintainers, unless --no-notify (or notify = false in settings.toml).

  python -m plaid_models train ... --project ID --now
      Trains each field of that project that has enough data, without
      waiting for growth. When a maintainer presses Train now on the Models
      page, the server runs a pass over the project without --now, and only
      the fields asked for train this way.

  python -m plaid_models serve --url URL --token-file FILE [--plugin NAME]
      Offers every model in use as a service on its project, and follows
      the records as models are trained, replaced or switched off. Answers
      each project's Models page, and starts Train now with the plug-in
      ``--plugin`` names and its options.

  python -m plaid_models rescore --url URL --token-file FILE [--project ID ...]
      Scores each kept model (the one in use and the one before) again on
      its own held-out set, as its documents read today, stores the scores
      and the report, and publishes the status. Trains nothing.

  python -m plaid_models use --url URL --token-file FILE --project ID --field ID --run ID
      Puts one of a field's kept models in use, as Make this the current
      model on the Models page does, and publishes the status.

  python -m plaid_models status [--project ID] [--run ID]
      Prints the records' view of each field, or one training's recipe.

Every command reads the operator's settings from ``settings.toml`` in the
home folder, if there is one (``plaid_models.settings``).

Both train and serve speak only Plaid's REST API, with a named API token
(``--token-file``). An admin's token covers every project. A maintainer's
covers the projects its owner maintains, and every other project is
skipped with one log line. They share a home folder (``--home``, default
~/.local/share/plaid-models), one per server. CWoMP, the
default model, needs the ``cwomp`` extra:
``pip install 'larc-plaid-models[cwomp]'``.
"""

import argparse
import json
import sys
import time
from pathlib import Path

from . import settings
from .home import DEFAULT_HOME, Home
from .plugins import Plugins, add_arguments as add_plugin_arguments


def _client(url: str, token_file: str):
    from plaid_client import PlaidClient
    try:
        token = Path(token_file).expanduser().read_text(encoding='utf-8').strip()
    except OSError as e:
        raise SystemExit(f'Cannot read the token file {token_file}: {e.strerror or e}.') from None
    if not token:
        raise SystemExit(f'{token_file} is empty.')
    return PlaidClient(url, token)


def _reach(client, say: bool = True):
    """The projects the token covers, said once at the start."""
    from .access import reach_of
    reach = reach_of(client)
    if say:
        print(reach.describe())
    return reach


def _reach_when_up(client, interval: float):
    """serve's reach, read again every ``interval`` seconds while the
    server cannot answer, as serve's sync does, so a serve started while
    Plaid is down waits for it."""
    while True:
        try:
            return _reach(client, say=False)
        except Exception as e:  # noqa: BLE001 - the server is down: try again
            print(f'Cannot read the account ({e}). Will try again.')
            time.sleep(interval)


def _common(p: argparse.ArgumentParser, connect: bool = True) -> None:
    p.add_argument('--home', default=str(DEFAULT_HOME), help=f'The home folder (default: {DEFAULT_HOME})')
    if connect:
        p.add_argument('--url', required=True, help='The Plaid server, e.g. http://localhost:8080')
        p.add_argument('--token-file', required=True,
                       help='A file holding a named API token: an admin\'s covers every project, a '
                            'maintainer\'s the projects that person maintains')


def at_least_zero(text: str) -> float:
    """A flag's number, refused when it is not one or is below 0."""
    try:
        value = float(text)
    except ValueError:
        raise argparse.ArgumentTypeError(f'{text!r} is not a number') from None
    if not value >= 0:
        raise argparse.ArgumentTypeError(f'{text} is below 0')
    return value


def parser() -> argparse.ArgumentParser:
    top = argparse.ArgumentParser(prog='plaid-models', description='Models trained on a Plaid IGT project')
    sub = top.add_subparsers(dest='command', required=True)

    t = sub.add_parser('train', help='One training pass over the projects')
    _common(t)
    t.add_argument('--project', action='append', default=[], metavar='ID', help='Only this project (repeatable)')
    t.add_argument('--plugin', default='cwomp',
                   help='The model for gloss fields (default: cwomp, also: lookup, or none)')
    t.add_argument('--translation-plugin', default=None,
                   help='The model for the translation field (nllb or memory, default: none, so no translation '
                        'is trained)')
    t.add_argument('--speech-plugin', default=None,
                   help='The model for speech-to-text on the time-alignment layer (mms or length, default: none, '
                        'so no speech-to-text is trained)')
    t.add_argument('--tag-plugin', default=None,
                   help='The model for word and morpheme fields other than gloss fields (crf, default: none, so '
                        'no tagger is trained)')
    t.add_argument('--dry-run', action='store_true', help='Say what would be trained, train and write nothing')
    t.add_argument('--retry-failed', action='store_true',
                   help='Train a field again even on the data its last run failed on')
    t.add_argument('--asked-only', action='store_true',
                   help='Train only the fields a Train now asked for, as the pass serve starts does')
    t.add_argument('--now', action='store_true',
                   help='Train now: without the growth wait, and on data a run failed on (needs --project)')
    t.add_argument('--no-notify', action='store_true',
                   help='Post no notice to a project\'s maintainers when a training ends (default: notify in '
                        'settings.toml, on)')
    add_plugin_arguments(t)

    s = sub.add_parser('serve', help='Offer the models in use as services')
    _common(s)
    s.add_argument('--max-loaded', type=int, default=2,
                   help='Models kept loaded at once, when no GPU memory cap is set (default: 2)')
    s.add_argument('--idle-minutes', type=at_least_zero, default=None,
                   help='Drop a model nobody used for this many minutes, 0 never (default: idle_minutes '
                        'in settings.toml, 15)')
    s.add_argument('--gpu-memory-mb', type=at_least_zero, default=None,
                   help='Keep the loaded models under this many MB of GPU memory, measured as each loads, '
                        'in place of --max-loaded. Not counting the memory a model works in, so set it '
                        'below the card\'s limit (default: gpu_memory_mb in settings.toml, none)')
    s.add_argument('--sync-interval', type=float, default=30.0, help='Seconds between syncs (default: 30)')
    s.add_argument('--plugin', default='cwomp', help='The model Train now trains for gloss fields (default: cwomp)')
    s.add_argument('--translation-plugin', default=None,
                   help='The model Train now trains for the translation field (default: none). Give it as '
                        'the nightly train gets it.')
    s.add_argument('--speech-plugin', default=None,
                   help='The model Train now trains for speech-to-text (default: none). Give it as the nightly '
                        'train gets it.')
    s.add_argument('--tag-plugin', default=None,
                   help='The model Train now trains for word and morpheme fields (default: none). Give it as '
                        'the nightly train gets it.')
    add_plugin_arguments(s)

    rs = sub.add_parser('rescore', help='Score the kept models again on their held-out sets')
    _common(rs)
    rs.add_argument('--project', action='append', default=[], metavar='ID', help='Only this project (repeatable)')
    rs.add_argument('--plugin', default='cwomp',
                    help='The plug-in whose gloss models to score (default: cwomp, or none)')
    rs.add_argument('--translation-plugin', default=None,
                    help='The plug-in whose translation models to score (default: none)')
    rs.add_argument('--speech-plugin', default=None,
                    help='The plug-in whose speech-to-text models to score (default: none)')
    rs.add_argument('--tag-plugin', default=None,
                    help='The plug-in whose tag models to score (default: none)')
    add_plugin_arguments(rs)

    u = sub.add_parser('use', help='Put one of a field\'s kept models in use')
    _common(u)
    u.add_argument('--project', required=True, metavar='ID')
    u.add_argument('--field', required=True, metavar='ID',
                   help='The unit\'s layer: a gloss field\'s or the translation field\'s span layer id, or '
                        'the time-alignment token layer\'s id')
    u.add_argument('--run', required=True, metavar='ID', help='The run of the model, as `status` lists them')
    # The plug-ins read two tags of one language as one, as a pass does (``sameLanguage``).
    add_plugin_arguments(u)

    st = sub.add_parser('status', help='Print the records\' view of each field')
    _common(st, connect=False)
    st.add_argument('--project', default=None, metavar='ID')
    st.add_argument('--run', default=None, metavar='ID', help='Print this training\'s recipe instead')
    return top


def check_task_plugins(plugins: Plugins, args) -> None:
    """Stop with one plain line when a plug-in the options name for a task
    is no plug-in, trains another task, or lacks its libraries."""
    from .tasks import GLOSS, SPEECH, TAG, TRANSLATION, task_of
    for task, name in ((GLOSS, gloss_plugin(args)), (TRANSLATION, args.translation_plugin),
                       (SPEECH, args.speech_plugin), (TAG, args.tag_plugin)):
        if name is None:
            continue
        try:
            plugin = plugins.get(name)
        except KeyError as e:
            raise SystemExit(e.args[0]) from None
        if task_of(plugin) != task:
            raise SystemExit(f'The plug-in "{name}" trains {task_of(plugin)}, not {task}.')
        check_installed(plugins, [name])


def check_installed(plugins: Plugins, names) -> None:
    """Stop with one plain line when a plug-in's libraries are missing (CWoMP:
    the ``cwomp`` extra), before anything else is read or written."""
    for name in names:
        check = getattr(plugins.get(name), 'check_installed', None)
        if check:
            check()


#: The train options a server passes on to Train now's pass: the ones both
#: commands take, plug-in options included. A train-only switch is not.
_NOT_PASSED_ON = {'help', 'project', 'dry_run', 'retry_failed', 'now', 'no_notify', 'asked_only', 'command'}


def train_argv(args: argparse.Namespace, project_id: str) -> list:
    """The command line of the pass ``serve`` starts over one project for
    the trainings asked for there, from the server's own options: the same
    server, token, home, plug-in and plug-in options, and ``--asked-only``:
    it trains the fields asked for and no other, even one due by the
    growth rule, which the nightly pass trains. Not ``--now``: that would
    train every field switched on."""
    train = parser()._subparsers._group_actions[0].choices['train']
    argv = [sys.executable, '-m', 'plaid_models', 'train']
    for action in train._actions:
        if action.dest in _NOT_PASSED_ON or not action.option_strings or not hasattr(args, action.dest):
            continue
        value = getattr(args, action.dest)
        if value is None or (value == action.default and action.dest not in ('home', 'plugin')):
            continue
        if isinstance(action, argparse._StoreTrueAction):
            if value:
                argv.append(action.option_strings[0])
            continue
        argv += [action.option_strings[0], str(value)]
    return argv + ['--asked-only', '--project', project_id]


def gloss_plugin(args):
    """``--plugin``, or None for ``none``: no gloss field is trained."""
    return None if args.plugin == 'none' else args.plugin


def task_plugin_names(args) -> list:
    return [n for n in (gloss_plugin(args), args.translation_plugin, args.speech_plugin, args.tag_plugin) if n]


def plugins_in_use(home: Home) -> set:
    return {r['plugin'] for r in (home.records.run(a.run_id) for a in home.records.all_active()) if r}


def main(argv=None) -> None:
    # Before anything can start CUDA: cuda:N is the GPU nvidia-smi numbers N,
    # for every plug-in alike.
    from .plugins.cwomp import number_gpus_as_nvidia_smi
    number_gpus_as_nvidia_smi()
    try:
        sys.stdout.reconfigure(line_buffering=True)
    except Exception:  # noqa: BLE001
        pass
    args = parser().parse_args(argv)
    home = Home(args.home)
    settings.use(settings.load_home(home.path))
    if args.command == 'train':
        if args.now and not args.project:
            raise SystemExit('--now trains one project: name it with --project.')
        if not args.dry_run:
            check_task_plugins(Plugins(args), args)
        from .trainer import Trainer
        client = _client(args.url, args.token_file)
        Trainer(client, home, Plugins(args), gloss_plugin(args),
                translation_plugin=args.translation_plugin, speech_plugin=args.speech_plugin,
                tag_plugin=args.tag_plugin, dry_run=args.dry_run, retry_failed=args.retry_failed,
                force=args.now, asked_only=args.asked_only, notify=False if args.no_notify else None,
                reach=_reach(client)).run(args.project)
    elif args.command == 'rescore':
        check_task_plugins(Plugins(args), args)
        from .trainer import Trainer
        client = _client(args.url, args.token_file)
        Trainer(client, home, Plugins(args), gloss_plugin(args),
                translation_plugin=args.translation_plugin, speech_plugin=args.speech_plugin,
                tag_plugin=args.tag_plugin, reach=_reach(client)).rescore(args.project)
    elif args.command == 'serve':
        # What Train now trains with too: a server that could not train
        # would answer Train now and then train nothing.
        check_task_plugins(Plugins(args), args)
        check_installed(Plugins(args), sorted(plugins_in_use(home)))
        from .serve import Host
        client = _client(args.url, args.token_file)
        Host(client, home, Plugins(args), capacity=args.max_loaded,
             memory_mb=args.gpu_memory_mb, idle_minutes=args.idle_minutes,
             sync_interval=args.sync_interval, sync_client=_client(args.url, args.token_file),
             train_command=lambda pid: train_argv(args, pid),
             translating=args.translation_plugin is not None,
             speaking=args.speech_plugin is not None,
             tagging=args.tag_plugin is not None,
             glossing=gloss_plugin(args) is not None,
             reach=_reach_when_up(client, args.sync_interval),
             train_plugins=task_plugin_names(args)).run_forever()
    elif args.command == 'use':
        from plaid_client.services import Refusal
        from .project import enabled_fields, igt_shape
        from .records import now_iso
        from .serve import FIELD_TRAINING, check_use, field_training
        from .status import publish, published_abouts, shown_units, units_status
        from .trainer import served_by_another
        client = _client(args.url, args.token_file)
        reach = _reach(client, say=False)
        project = client.projects.get(args.project)
        if not reach.covers(project):
            raise SystemExit(reach.skipped(project))
        holder = served_by_another(client, args.project)
        if holder is not None:
            raise SystemExit(f'The model server of {holder} holds this project: its models are put in use there.')
        try:
            check_use(home.records, args.project, args.field, args.run)
            if field_training(home, args.project, args.field):
                raise Refusal(FIELD_TRAINING)
        except Refusal as e:
            raise SystemExit(str(e)) from None
        home.records.promote(args.project, args.field, args.run)
        shape = igt_shape(project)
        if shape is not None:
            units = shown_units(shape, home.records, args.project)
            publish(client, project, units_status(home, args.project, units, published_abouts(project),
                                                  enabled_fields(project.get('config')), Plugins(args)),
                    checked_at=now_iso())
        print(f'Model {args.run} is in use. A running server switches to it at its next sync.')
    elif args.command == 'status' and args.run:
        recipe = home.records.recipe(args.run)
        if recipe is None:
            raise SystemExit(f'Training {args.run} has no recipe.')
        for group, key, value in recipe:
            print(json.dumps({'group': group, 'key': key, 'value': value}, ensure_ascii=False))
    elif args.command == 'status':
        for a in home.records.all_active():
            if args.project and a.project_id != args.project:
                continue
            kept = home.records.kept_models(a.project_id, a.field_id, settings.current().other_models_kept)
            print(json.dumps({'project': a.project_id, 'field': a.field_id, 'model': a.run_id, 'kept': kept}))
        projects = [args.project] if args.project else sorted({r['project_id'] for r in home.records.runs()})
        for pid in projects:
            for fid, st in sorted(home.records.states(pid).items()):
                print(json.dumps({'project': pid, 'field': fid, 'state': st['state'], 'reason': st['reason'],
                                  'eligible': st['eligible']}))
