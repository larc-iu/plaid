// The converter's page on the docs site (convert.html): files dropped or
// chosen, read as the format their names say, the import's choices as
// `describe` gives them, then one conversion and its download. For ELAN,
// TextGrid and subtitles the tiers are set on Plaid IGT's own screen
// (screen/convert-screen.js, built from plaid-igt/src/convertPage/), which
// holds the output format, Convert and the download in its card, and the
// conversion takes the screen's settings as its choices "roles",
// "fieldNames" and "speakers", as the command line takes them. The browser
// build of the package sits in lib/ beside this file, copied there by
// `bb docs`, and is all loaded with the page: after that the page fetches
// and sends nothing, and works with the network cut. It keeps nothing
// either: no storage, no cookie, and each download's object URL is revoked
// when the result is cleared.
//
// The work runs on the page's thread, which a large file holds up while it
// is read. The package's worker (plaid-convert-in-worker.js) would not, but
// it fetches its script when a conversion starts, which fails once the
// network is cut and the browser's copy of the script has expired.
//
// For the page's test only (plaid-convert/e2e/page.mjs): `?now=<ISO time>`
// gives each call that time and the ids `sequentialIds` makes from it, a
// fresh source for each call, so the page's download can be compared byte
// for byte with what Node gives. It is read only when the page is served
// from this machine (localhost or 127.0.0.1), so on the docs site it does
// nothing. Without it, ids and time are the package's defaults, as on the
// command line.

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

// The tabs are links: #about and #privacy show those panes, anything else
// Convert, and what was dropped or converted stays while another is read.
const TABS = ['convert', 'about', 'privacy'];
const showTab = () => {
  const named = location.hash.slice(1);
  const shown = TABS.includes(named) ? named : 'convert';
  for (const tab of TABS) {
    $(`pane-${tab}`).hidden = tab !== shown;
    if (tab === shown) $(`tab-${tab}`).setAttribute('aria-current', 'page');
    else $(`tab-${tab}`).removeAttribute('aria-current');
  }
};
addEventListener('hashchange', showTab);
showTab();

let lib;
let screen;
try {
  [lib, screen] = await Promise.all([
    import('./lib/plaid-convert.js'),
    import('./screen/convert-screen.js'),
  ]);
} catch {
  lib = null;
  $('unavailable').hidden = false;
}

// The formats whose tiers are set on the screen, and the choices it makes,
// which the page's own form does not show for them.
const ON_SCREEN = new Set(['eaf', 'textgrid', 'srt', 'vtt']);
const SCREEN_CHOICES = new Set(['roles', 'fieldNames', 'speakers']);

const fixed = ['localhost', '127.0.0.1'].includes(location.hostname)
  ? new URLSearchParams(location.search).get('now')
  : null;

/** The status shown, painted before the work holds the thread. */
const status = (text) =>
  new Promise((resolve) => {
    $('status').textContent = text;
    $('convert').dataset.busy = 'true';
    requestAnimationFrame(() => setTimeout(resolve));
  });

/** The status cleared once the latest call is done. */
const settled = (mine) => {
  if (mine !== run) return;
  $('status').textContent = '';
  $('convert').dataset.busy = 'false';
};

/** describe() or convert(), with the test's ids and time when it gives them. */
const call = (op, files, options) => {
  const fixedIds = fixed ? { mint: lib.sequentialIds(Date.parse(fixed)) } : {};
  return op === 'describe'
    ? lib.describe(files, { ...options, ...fixedIds })
    : lib.convert(files, { ...options, ...fixedIds, ...(fixed ? { now: fixed } : {}) });
};

/** The answers given, those not yet tried again (`waiting`) among them. */
const allAnswers = () => ({ ...answers, ...Object.fromEntries(waiting) });

/** The choices a conversion takes: `given`, the form's, and the screen's while it is up. */
const choicesGiven = (given = allAnswers()) =>
  unmountScreen ? { ...given, ...onScreen.choices } : given;

// What the page holds: the files, the format they are read as, the answers
// the person changed (the rest are the package's suggestions), and the last
// description. `run` numbers each call, so an answer that comes after the
// files changed is dropped.
let files = [];
let from = null;
let answers = {};
// The answers an earlier one may have made void, `[id, {value}]` in the
// form's order, until the files are described with those before them.
let waiting = [];
let described = null;
let run = 0;
let urls = [];
// The screen while it is up: its unmount, and what it last said, whether
// every tier is set, the choices that give its settings and the settings.
let unmountScreen = null;
let onScreen = { ready: false, choices: {} };
// The screen's settings, which a file taken out leaves for the files that
// stay, until their screen has them.
let kept = null;

// A file changed on disk after it was chosen can no longer be read: the
// browser says so in its own words, which name no file and no way out.
const errorText = (e) =>
  e.name === 'NotReadableError'
    ? 'A file changed after it was chosen. Choose the files again.'
    : (e.message ?? String(e));

const showError = (e) => {
  $('error-text').textContent = e ? errorText(e) : '';
  $('error').hidden = !e;
  if (e) $('error').scrollIntoView({ block: 'nearest' });
};

const clearResult = () => {
  for (const u of urls) URL.revokeObjectURL(u);
  urls = [];
  $('result').replaceChildren();
  $('result').hidden = true;
  $('run').hidden = false;
};

/** The import formats that read at least one of the files, by their extensions. */
const formatsFor = (chosen) =>
  Object.entries(lib.IMPORTS).filter(([, f]) =>
    chosen.some((file) => f.extensions.some((x) => file.name.toLowerCase().endsWith(x))),
  );

/** Convert, off while a conversion runs or the screen has tiers to set. */
const runnable = () => {
  $('run').disabled =
    $('run').classList.contains('working') || (!!unmountScreen && !onScreen.ready);
};

/**
 * The screen's settings: a result for other settings is cleared, and once
 * every tier is set the files are described again with them, for the
 * output formats they can go to (a subtitle file needs times).
 */
const screenSaid = (state) => {
  kept = null;
  const changed = JSON.stringify(state.choices) !== JSON.stringify(onScreen.choices);
  const readyNow = state.ready && !onScreen.ready;
  onScreen = state;
  if (changed) clearResult();
  runnable();
  if (state.ready && (changed || readyNow)) describeFiles();
};

const closeScreen = () => {
  unmountScreen?.();
  unmountScreen = null;
  onScreen = { ready: false, choices: {} };
  $('screen').hidden = true;
  document.body.classList.remove('wide');
  runnable();
};

const openScreen = () => {
  $('screen').hidden = false;
  document.body.classList.add('wide');
  unmountScreen = screen.mountScreen($('screen'), {
    files,
    title: 'Convert',
    slot: $('action'),
    home: $('setup'),
    onState: screenSaid,
    start: kept,
  });
  runnable();
};

/** Everything after the format cleared, and any call still running dropped. */
function reset() {
  closeScreen();
  answers = {};
  waiting = [];
  kept = null;
  described = null;
  run += 1;
  settled(run);
  showError(null);
  clearResult();
  $('choices').replaceChildren();
  $('said').replaceChildren();
  $('target').hidden = true;
  $('go').hidden = true;
}

/** The line the chosen format says of itself, where it has one. */
const showAbout = () => {
  const about = (from && lib.IMPORTS[from].about) || '';
  $('format-about').textContent = about;
  $('format-about').hidden = !about;
};

/**
 * The files' names, each with a button that takes it out where there are
 * several, so one file the converter cannot read does not hold up the rest.
 */
const showNames = () => {
  const several = files.length > 1;
  $('names').replaceChildren(
    ...files.map((file) =>
      el('span', { className: 'file' }, file.name, ...(several ? [removeButton(file)] : [])),
    ),
  );
};

const removeButton = (file) => {
  const button = el('button', {
    type: 'button',
    className: 'remove',
    textContent: '×',
    title: `Remove ${file.name}`,
  });
  button.setAttribute('aria-label', `Remove ${file.name}`);
  // What was set stays for the files that stay, also where they are not
  // described yet since the last one was taken out, and so does the format
  // picked where they still fit it.
  button.addEventListener('click', () => {
    const was = { from, answers: allAnswers(), settings: onScreen.settings ?? kept };
    takeFiles(files.filter((f) => f !== file));
    if (!from && formatsFor(files).some(([id]) => id === was.from)) {
      from = was.from;
      $('from').value = from;
      showAbout();
      describeFiles();
    }
    if (from !== was.from) return;
    waiting = Object.entries(was.answers);
    kept = was.settings;
  });
  return button;
};

function takeFiles(list) {
  files = [...list];
  reset();
  $('setup').hidden = !files.length;
  showNames();
  const fits = formatsFor(files);
  $('format-text').hidden = fits.length !== 1;
  $('format-pick').hidden = !files.length || fits.length === 1;
  if (fits.length === 1) {
    from = fits[0][0];
    $('format-text').textContent = `Format: ${fits[0][1].label}`;
    showAbout();
    describeFiles();
  } else {
    from = null;
    const offered = fits.length ? fits : Object.entries(lib.IMPORTS);
    $('from').replaceChildren(
      el('option', { value: '', textContent: '' }),
      ...offered.map(([id, f]) => el('option', { value: id, textContent: f.label })),
    );
    showAbout();
  }
}

async function describeFiles() {
  const mine = ++run;
  await status('Reading…');
  if (mine !== run) return;
  try {
    const d = await describedWithAnswers(mine);
    if (!d) return;
    described = d;
    showError(null);
    render();
  } catch (e) {
    if (mine !== run) return;
    showError(e);
  } finally {
    settled(mine);
  }
}

/**
 * The files described with every answer given, or null where another call
 * has begun. The package refuses an answer the ones before it made void
 * (a name for a column no longer imported). Then those `waiting` are tried
 * again one at a time, in the form's order, each against the files described
 * with those before it, and one no longer on offer is dropped.
 */
async function describedWithAnswers(mine) {
  const describeWith = async (given) => {
    const d = await call('describe', files, { from, choices: choicesGiven(given) });
    return mine === run ? d : null;
  };
  if (waiting.length) {
    try {
      const d = await describeWith(allAnswers());
      if (!d) return null;
      answers = allAnswers();
      waiting = [];
      return d;
    } catch {
      if (mine !== run) return null;
    }
  }
  let d = await describeWith(answers);
  while (d && waiting.length) {
    const [[id, given], ...rest] = waiting;
    const offered = stillOffered({ [id]: given }, d.choices);
    let next = d;
    if (offered[id]) {
      try {
        next = await describeWith({ ...answers, ...offered });
      } catch {
        delete offered[id];
      }
      if (mine !== run) return null;
    }
    answers = { ...answers, ...offered };
    waiting = rest;
    d = next;
  }
  return d;
}

// ---- the choices, as describe gives them --------------------------------------

// The contents of a word list's column that holds the forms, the package's
// own value for it (src/igt/import/vocabBulk.js).
const FORM = '__form__';

const isOption = (list, value) => list.some((o) => o.value === value);

/**
 * Of the answers `given`, those `choices` still offer with the value given,
 * of an answer by key the keys still offered.
 */
const stillOffered = (given, choices) =>
  Object.fromEntries(
    Object.entries(given).flatMap(([id, { value }]) => {
      const c = choices[id];
      if (!c) return [];
      if (c.type === 'one') return isOption(c.options, value) ? [[id, { value }]] : [];
      if (c.type === 'some') {
        return value.every((v) => isOption(c.options, v)) ? [[id, { value }]] : [];
      }
      if (c.type !== 'each') return [[id, { value }]];
      const items = Object.entries(value).filter(([key, v]) => {
        const item = c.items.find((i) => i.key === key);
        return item && (!item.options || isOption(item.options, v));
      });
      return items.length ? [[id, { value: Object.fromEntries(items) }]] : [];
    }),
  );

/** Record a changed answer and describe again, since one answer can change the suggestions after it. */
const answer = (id, value) => {
  // The answers to the choices after it are tried again (describeFiles).
  const given = allAnswers();
  const order = Object.keys(described.choices);
  const after = new Set(order.slice(order.indexOf(id) + 1));
  answers = {
    ...Object.fromEntries(Object.entries(given).filter(([k]) => !after.has(k))),
    [id]: { value },
  };
  waiting = order.filter((k) => after.has(k) && given[k]).map((k) => [k, given[k]]);
  clearResult();
  describeFiles();
};

const control = (id, c) => {
  const key = `choice-${id}`;
  const label = el('label', { htmlFor: key, textContent: c.label });
  switch (c.type) {
    case 'text': {
      const input = el('input', {
        type: 'text',
        id: key,
        value: c.value ?? '',
        placeholder: c.placeholder ?? '',
      });
      input.addEventListener('change', () =>
        answer(id, c.nullable && !input.value ? null : input.value),
      );
      return el('div', { className: 'field' }, label, input);
    }
    case 'number': {
      const input = el('input', {
        type: 'number',
        id: key,
        min: c.min,
        max: c.max,
        value: c.value,
      });
      input.addEventListener('change', () => answer(id, Number(input.value)));
      return el('div', { className: 'field' }, label, input);
    }
    case 'bool': {
      const input = el('input', { type: 'checkbox', id: key, checked: c.value });
      input.addEventListener('change', () => answer(id, input.checked));
      return el('div', { className: 'field' }, el('div', { className: 'check' }, input, label));
    }
    case 'one': {
      const select = el('select', { id: key }, ...options(c.options, c.value));
      select.addEventListener('change', () => answer(id, c.options[select.selectedIndex].value));
      return el('div', { className: 'field' }, label, select);
    }
    case 'some': {
      if (!c.options.length) return null;
      const boxes = c.options.map((o, i) => {
        const box = el('input', {
          type: 'checkbox',
          id: `${key}-${i}`,
          checked: c.value.includes(o.value),
        });
        box.addEventListener('change', () =>
          answer(
            id,
            c.options.filter((_, k) => $(`${key}-${k}`).checked).map((p) => p.value),
          ),
        );
        return el(
          'div',
          { className: 'check' },
          box,
          el('label', { htmlFor: `${key}-${i}`, textContent: o.label }),
        );
      });
      return el(
        'fieldset',
        { className: 'field' },
        el('legend', { textContent: c.label }),
        ...boxes,
      );
    }
    case 'each': {
      if (!c.items.length) return null;
      const rows = c.items.map((item, i) => {
        const at = `${key}-${i}`;
        const given = (v) => {
          const others = Object.entries(allAnswers()[id]?.value ?? {}).filter(
            // One column of a word list is the form: the last one given it.
            ([, was]) => !(from === 'lexicon' && id === 'columns' && v === FORM && was === FORM),
          );
          answer(id, { ...Object.fromEntries(others), [item.key]: v });
        };
        let input;
        if (item.options) {
          input = el('select', { id: at }, ...options(item.options, c.value[item.key]));
          input.addEventListener('change', () => given(item.options[input.selectedIndex].value));
        } else {
          input = el('input', { type: 'text', id: at, value: c.value[item.key] ?? '' });
          input.addEventListener('change', () => given(input.value));
        }
        return [el('label', { htmlFor: at, textContent: item.label }), input];
      });
      return el(
        'fieldset',
        { className: 'field' },
        el('legend', { textContent: c.label }),
        el('div', { className: 'rows' }, ...rows.flat()),
      );
    }
    default:
      return null;
  }
};

const options = (list, value) =>
  list.map((o) => el('option', { textContent: o.label, selected: o.value === value }));

const list = (items) => el('ul', {}, ...items.map((t) => el('li', { textContent: t })));

function render() {
  // The control that had the focus has it again once the form is rebuilt,
  // and a box being typed in keeps what was typed and where.
  const active = document.activeElement;
  const focused = active?.id;
  const typing =
    active?.tagName === 'INPUT' && $('choices').contains(active)
      ? { value: active.value, from: active.selectionStart, to: active.selectionEnd }
      : null;
  const screened = ON_SCREEN.has(from);
  $('choices').replaceChildren(
    ...Object.entries(described.choices)
      .filter(([id]) => !(screened && SCREEN_CHOICES.has(id)))
      .map(([id, c]) => control(id, c))
      .filter(Boolean),
  );
  // The screen says what is left to set on its tiers.
  const problems = screened ? [] : described.problems;
  $('said').replaceChildren(
    ...(problems.length ? [list(problems)] : []),
    ...(described.notes.length ? [list(described.notes)] : []),
  );
  const was = $('to').value;
  $('to').replaceChildren(
    ...described.targets.map((to) =>
      el('option', { value: to, textContent: lib.EXPORTS[to], selected: to === was }),
    ),
  );
  $('target').hidden = !described.targets.length;
  $('go').hidden = !described.targets.length;
  if (screened && !unmountScreen) openScreen();
  const again = focused && $(focused);
  if (!again) return;
  if (typing && again.tagName === 'INPUT') {
    again.value = typing.value;
    if (typing.from != null) again.setSelectionRange(typing.from, typing.to);
  }
  again.focus();
}

// ---- converting -----------------------------------------------------------------

// How long the button takes to fill, in step with convert.css. The result
// waits for it, so a quick conversion still shows the fill.
const FILL_MS = 700;

async function convert() {
  const mine = ++run;
  const to = $('to').value;
  const button = $('run');
  showError(null);
  clearResult();
  button.disabled = true;
  button.classList.add('working');
  button.textContent = 'Converting…';
  $('convert').dataset.busy = 'true';
  const filled = new Promise((resolve) => setTimeout(resolve, FILL_MS));
  // Painted before the work holds the thread.
  await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
  try {
    const out = await call('convert', files, { from, to, choices: choicesGiven() });
    await filled;
    // Another output format chosen meanwhile: this result is not its.
    if (mine !== run || $('to').value !== to) return;
    showResult(out);
  } catch (e) {
    if (mine !== run || $('to').value !== to) return;
    showError(e);
  } finally {
    button.classList.remove('working');
    button.textContent = 'Convert';
    runnable();
    settled(mine);
  }
}

/** The check mark drawn in the download button. */
const check = () => {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('tick');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', 'M4 10.5l4 4 8-9');
  svg.append(path);
  return svg;
};

const counted = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// The download takes the Convert button's place. Under it, one line says how
// many warnings and losses there are, and opens to the package's own words.
function showResult({ files: made, warnings, notes, losses }) {
  const links = made.map((f) => {
    const url = URL.createObjectURL(new Blob([f.bytes]));
    urls.push(url);
    return el(
      'p',
      {},
      el(
        'a',
        { className: 'download', href: url, download: f.name },
        check(),
        `Download ${f.name}`,
      ),
    );
  });
  const said = [...warnings, ...notes];
  // The report's parts, each said once: what the files held that was not
  // read, the counts, then each loss.
  const target = losses.targets[0];
  const unread = losses.notRead.filter((r) => r.kind === 'unread').map((r) => r.sentence);
  const each = target
    ? [
        target.leftOut?.sentence,
        ...target.lost.map((f) => f.sentence),
        ...target.dropped.map((f) => f.sentence),
      ].filter(Boolean)
    : [];
  const kept = unread.length + each.length;
  const summary = [
    said.length ? counted(said.length, 'warning', 'warnings') : null,
    kept
      ? counted(kept, 'thing this format could not keep', 'things this format could not keep')
      : null,
  ].filter(Boolean);
  const more = [];
  if (said.length) more.push(el('h2', { textContent: 'Warnings' }), list(said));
  more.push(el('h2', { textContent: 'Losses' }));
  if (unread.length) more.push(list(unread));
  if (target) {
    more.push(el('p', { textContent: target.counts }));
    if (each.length) more.push(list(each));
  }
  more.push(el('p', { className: 'scope', textContent: losses.scope }));
  const details = el(
    'details',
    {},
    el('summary', { textContent: summary.join(' · ') || 'What this format kept' }),
    ...more,
  );
  $('result').replaceChildren(...links, details);
  $('result').hidden = false;
  $('run').hidden = true;
}

// ---- the files ------------------------------------------------------------------

if (lib) {
  $('convert').hidden = false;
  // The input emptied once its files are taken, so a file chosen again,
  // edited since, is read again.
  $('files').addEventListener('change', (e) => {
    takeFiles(e.target.files);
    e.target.value = '';
  });
  $('from').addEventListener('change', () => {
    from = $('from').value || null;
    reset();
    showAbout();
    if (from) describeFiles();
  });
  // What was set on the files is kept nowhere, so a reload or leaving the
  // page with files chosen asks first.
  addEventListener('beforeunload', (e) => {
    if (files.length) e.preventDefault();
  });
  // Another output format: the result shown was for the last one.
  $('to').addEventListener('change', clearResult);
  $('run').addEventListener('click', convert);
  // A drop anywhere on the page, so a file dropped beside the area is not
  // opened by the browser in place of the page. A drop with no files (text,
  // a link) changes nothing.
  const drop = document.querySelector('.drop');
  document.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('over');
  });
  document.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) drop.classList.remove('over');
  });
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    if (e.dataTransfer.files.length) takeFiles(e.dataTransfer.files);
  });
}
