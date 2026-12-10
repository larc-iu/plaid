import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { IntlMessageFormat } from 'intl-messageformat';
import { APPS, repoRoot } from '../test/apps.js';
import { scanPath, scanSource } from '../test/i18nCensus.js';
import { I18N_DONE } from '../test/i18nDone.js';
import { LANGUAGES } from './i18n.js';

// The catalogs against the code. A translation is only as good as its match
// to the message it translates: the same values, in a message that parses.
// And a directory that says it is finished shows nothing in English only.

const root = repoRoot();
const rel = (file) => path.relative(root, file).split(path.sep).join('/');
const PACKAGES = ['plaid-ui', ...APPS.map((a) => a.dir)];
const TRANSLATED = LANGUAGES.map((l) => l.code).filter((code) => code !== 'en');
// The values i18next reads for itself (see lib/i18n.js).
const RESERVED = new Set(['count', 'context', 'lng', 'lngs', 'ns', 'defaultValue', 'replace']);

// The pure code plaid-ui and Plaid IGT moved into plaid-convert keeps its
// messages in their catalogs, so it is read as theirs.
const MOVED = { 'plaid-ui': 'plaid-convert/src/ui', 'plaid-igt': 'plaid-convert/src/igt' };
// The converter's import choices (plaid-convert/src/importers.js) are Plaid
// IGT's import screens' questions without a screen, so their labels are
// read as Plaid IGT's too.
const READ_AS = { 'plaid-igt': ['plaid-convert/src/importers.js'] };
// A finished path, and the package path its moved code sits at.
const doneHere = (file, done) => {
  const at = rel(file);
  const pkg = done.split('/')[0];
  const moved = MOVED[pkg] && `${MOVED[pkg]}${done.slice(`${pkg}/src`.length)}`;
  return [done, moved].some((d) => d && (at === d || at.startsWith(`${d}/`)));
};

const scanned = Object.fromEntries(
  PACKAGES.map((pkg) => [
    pkg,
    [
      ...scanPath(path.join(root, pkg, 'src')),
      ...(MOVED[pkg] && fs.existsSync(path.join(root, MOVED[pkg]))
        ? scanPath(path.join(root, MOVED[pkg]))
        : []),
      ...(READ_AS[pkg] ?? []).flatMap((f) => scanPath(path.join(root, f))),
    ],
  ]),
);

// {message: {translation, file}} for one package and language, and the
// messages two of its files translate differently.
function readCatalog(pkg, lng) {
  const dir = path.join(root, pkg, 'src', 'locales', lng);
  const entries = new Map();
  const clashes = [];
  if (!fs.existsSync(dir)) return { entries, clashes };
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith('.json')) continue;
    const file = rel(path.join(dir, name));
    for (const [key, value] of Object.entries(JSON.parse(fs.readFileSync(path.join(dir, name))))) {
      const had = entries.get(key);
      if (had && had.value !== value) clashes.push(`${key}: ${had.file} and ${file}`);
      entries.set(key, { value, file });
    }
  }
  return { entries, clashes };
}

// The names a message takes values under, tags included.
function valueNames(message, lng) {
  const names = new Set();
  const walk = (elements) => {
    for (const el of elements) {
      if (el.value !== undefined && el.type !== 0 && el.type !== 7) names.add(el.value);
      if (el.options) Object.values(el.options).forEach((o) => walk(o.value));
      if (el.children) walk(el.children);
    }
  };
  walk(new IntlMessageFormat(message, lng).getAst());
  return [...names].sort();
}

const parses = (message, lng) => {
  try {
    valueNames(message, lng);
    return true;
  } catch {
    return false;
  }
};

describe('the messages in the code', () => {
  it('each parse as ICU MessageFormat and name no value i18next reads itself', () => {
    const bad = [];
    for (const pkg of PACKAGES) {
      for (const f of scanned[pkg]) {
        for (const k of f.keys) {
          if (!parses(k.key, 'en')) bad.push(`${rel(f.file)}:${k.line} does not parse: ${k.key}`);
          else if (valueNames(k.key, 'en').some((n) => RESERVED.has(n))) {
            bad.push(`${rel(f.file)}:${k.line} names a reserved value: ${k.key}`);
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });
});

describe('the census', () => {
  it('reads a message made of another, inside a spread too', () => {
    const { keys } = scanSource(
      "const p = { at: '', ...message(msg('A plan is an object.')) };\n" +
        "const q = message(msg('{n} left.'), { n: 1 });\n",
    );
    expect(keys.map((k) => k.key)).toEqual(['A plan is an object.', '{n} left.']);
  });
});

// The package's messages are data (plaid-convert/src/messages.js), each
// shown in the interface's language where an app shows it (tm() in
// lib/i18n.js), from the apps' catalogs. So each must have a translation
// there that renders. Every one had one when the messages became data.
// The French is filled with a sample value for each name, which every
// argument type reads.
const CONVERT_SRC = path.join(root, 'plaid-convert/src');
const packageMessages = scanPath(CONVERT_SRC)
  .filter((f) => !/\.test\.js$/.test(f.file))
  .flatMap((f) => f.keys.map((k) => ({ ...k, at: `${rel(f.file)}:${k.line}` })));
const sampleValues = (message, lng) =>
  Object.fromEntries(valueNames(message, lng).map((n) => [n, 1]));

describe.each(TRANSLATED)('the package’s messages in %s', (lng) => {
  it('each has a translation in the catalogs that renders', () => {
    const catalog = new Map([
      ...readCatalog('plaid-ui', lng).entries,
      ...readCatalog('plaid-igt', lng).entries,
    ]);
    const bad = [];
    for (const { key, at } of packageMessages) {
      const entry = catalog.get(key);
      if (!entry) {
        bad.push(`no translation: ${at}: ${key}`);
        continue;
      }
      try {
        const shown = new IntlMessageFormat(entry.value, lng, undefined, {
          ignoreTag: true,
        }).format(sampleValues(key, 'en'));
        if (typeof shown !== 'string' || !shown.trim()) bad.push(`renders empty: ${at}: ${key}`);
      } catch (e) {
        bad.push(`does not render: ${at}: ${key} (${e.message})`);
      }
    }
    expect(packageMessages.length).toBeGreaterThan(500);
    expect(bad).toEqual([]);
  });
});

describe.each(TRANSLATED)('the %s catalogs', (lng) => {
  const shared = readCatalog('plaid-ui', lng);

  it.each(PACKAGES)('%s: every translation matches a message the code has', (pkg) => {
    const { entries, clashes } = readCatalog(pkg, lng);
    const used = new Set(scanned[pkg].flatMap((f) => f.keys.map((k) => k.key)));
    const bad = [...clashes.map((c) => `translated two ways: ${c}`)];
    for (const [key, { value, file }] of entries) {
      const at = `${file}: ${key}`;
      // common.json is the words every package shares, wherever they are used.
      if (!used.has(key) && !file.endsWith('/common.json')) {
        bad.push(`no such message in ${pkg}/src: ${at}`);
      }
      if (typeof value !== 'string' || value.trim() === '') bad.push(`empty: ${at}`);
      else if (!parses(value, lng)) bad.push(`does not parse: ${at}`);
      else if (String(valueNames(value, lng)) !== String(valueNames(key, 'en'))) {
        bad.push(`takes other values than its message: ${at}`);
      }
      // ICU reads a straight apostrophe as the start of quoted text.
      else if (value.includes("'")) bad.push(`straight apostrophe, write ’: ${at}`);
      // An app's catalog loads over the shared one, so it must not disagree.
      if (
        pkg !== 'plaid-ui' &&
        shared.entries.has(key) &&
        shared.entries.get(key).value !== value
      ) {
        bad.push(`translated otherwise in plaid-ui: ${at}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('every finished path is all in messages, and every message is translated', () => {
    const bad = [];
    for (const done of I18N_DONE) {
      const pkg = done.split('/')[0];
      const own = readCatalog(pkg, lng).entries;
      const files = scanned[pkg].filter((f) => doneHere(f.file, done));
      if (!files.length) bad.push(`${done}: no such source`);
      for (const f of files) {
        for (const u of f.unwrapped) {
          if (u.kind !== 'sentence') bad.push(`${rel(f.file)}:${u.line} [${u.kind}] ${u.text}`);
        }
        for (const k of f.keys) {
          if (!own.has(k.key) && !shared.entries.has(k.key)) {
            bad.push(`${rel(f.file)}:${k.line} has no ${lng} translation: ${k.key}`);
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });
});
