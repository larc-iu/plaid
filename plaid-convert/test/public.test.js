// The package's public face, as someone outside meets it: only the entries
// the build makes the package from (tool/index.js, the main entry, and
// tool/server.js, the server entry) are imported, and each function the main
// entry exports is called once on made-up data. A name added to or taken
// from an entry fails its first test until this file says so.
//
// The same tests run on the Node build (dist/node/plaid-convert.mjs) when
// there is one built after the last change to src/ and tool/: a build
// older than the code would test old code, and a test run does not build.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILT = join(HERE, 'dist/node/plaid-convert.mjs');
const BUILT_SERVER = join(HERE, 'dist/node/plaid-convert-server.mjs');
const newest = (dir) =>
  Math.max(
    ...readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => statSync(join(e.parentPath, e.name)).mtimeMs),
  );
const builtIsCurrent =
  existsSync(BUILT) &&
  statSync(BUILT).mtimeMs > Math.max(newest(join(HERE, 'src')), newest(join(HERE, 'tool')));
const ENTRIES = [
  ['tool/index.js', () => import('../tool/index.js')],
  ...(builtIsCurrent ? [['dist/node/plaid-convert.mjs', () => import(BUILT)]] : []),
];
const SERVER_ENTRIES = [
  ['tool/server.js', () => import('../tool/server.js')],
  ...(builtIsCurrent ? [['dist/node/plaid-convert-server.mjs', () => import(BUILT_SERVER)]] : []),
];

const NOW = '2026-12-10T12:00:00.000Z';
const utf8 = (s) => new TextEncoder().encode(s);
const SRT = [
  '1',
  '00:00:01,000 --> 00:00:02,500',
  'ab cd',
  '',
  '2',
  '00:00:03,000 --> 00:00:04,000',
  'ef',
  '',
].join('\n');
const files = () => [{ name: 'story.srt', bytes: utf8(SRT) }];

// Built anywhere, the same code is the same bytes: no file of the build
// names a path of the checkout it was built in (vite.config.js).
describe.runIf(builtIsCurrent)('the build', () => {
  it('names no path of where it was built', () => {
    const dist = join(HERE, 'dist');
    const files = readdirSync(dist, { recursive: true, withFileTypes: true }).filter((e) =>
      e.isFile(),
    );
    const found = files.flatMap((e) => {
      const code = readFileSync(join(e.parentPath, e.name), 'utf8');
      return ['//#region', 'node_modules/', HERE, '/home/']
        .filter((s) => code.includes(s))
        .map((s) => `${e.name}: ${s}`);
    });
    expect(files.length).toBeGreaterThan(5);
    expect(found).toEqual([]);
  });
});

describe.each(ENTRIES)('the public entry, %s', (entry, load) => {
  let plaid;
  beforeAll(async () => {
    plaid = await load();
  });
  const mint = () => plaid.sequentialIds(Date.parse(NOW));
  it('exports these names and no others', () => {
    expect(Object.keys(plaid).sort()).toEqual(
      [
        'ChoiceError',
        'EXPORTS',
        'IMPORTS',
        'PlanGap',
        'asStored',
        'convert',
        'describe',
        'exportReads',
        'formatMessage',
        'importWithoutServer',
        'listFormats',
        'losses',
        'planBuiltDocument',
        'planNewProject',
        'read',
        'reportLosses',
        'sequentialIds',
        'snapshotOfReads',
        'validate',
        'view',
        'write',
      ].sort(),
    );
  });

  it('lists the formats', () => {
    expect(plaid.listFormats().some((f) => f.id === 'srt' && f.direction === 'both')).toBe(true);
    expect(plaid.EXPORTS.elan).toBeTruthy();
    expect(plaid.IMPORTS.srt).toBeTruthy();
  });

  it('describes, converts the same bytes twice, and reports losses', async () => {
    const { choices, targets } = await plaid.describe(files(), { from: 'srt' });
    expect(targets).toContain('elan');
    const once = await plaid.convert(files(), {
      from: 'srt',
      to: 'elan',
      choices,
      mint: mint(),
      now: NOW,
    });
    const twice = await plaid.convert(files(), {
      from: 'srt',
      to: 'elan',
      choices,
      mint: mint(),
      now: NOW,
    });
    expect(once.files).toHaveLength(1);
    expect(once.files[0].bytes).toEqual(twice.files[0].bytes);
    const report = await plaid.losses(files(), { from: 'srt', mint: mint() });
    expect(report.targets.map((t) => t.to)).toContain('elan');
    // The time is now: the package's own name for it is refused, not replaced.
    await expect(
      plaid.convert(files(), { from: 'srt', to: 'vtt', choices, exportedAt: NOW }),
    ).rejects.toThrow(/now, not exportedAt/);
    // Given no id source and no time, the entry gives a fresh one and the clock's.
    const fresh = await plaid.convert(files(), { from: 'srt', to: 'vtt', choices });
    expect(fresh.files).toHaveLength(1);
    expect((await plaid.read(files(), { from: 'srt', choices })).plan.documents).toHaveLength(1);
    await expect(plaid.convert(files(), { from: 'srt', to: 'nothing' })).rejects.toBeInstanceOf(
      plaid.ChoiceError,
    );
  });

  it('reads a plan, validates it, stores it, views it and writes it', async () => {
    const { plan, warnings, notes, notRead } = await plaid.read(files(), {
      from: 'srt',
      mint: mint(),
    });
    expect([warnings, notes, notRead].every(Array.isArray)).toBe(true);
    expect(await plaid.validate(plan, { now: NOW })).toEqual({ problems: [], unchecked: [] });
    const stored = await plaid.asStored(plan);
    const doc = plaid.view(stored, stored.documents[0].id);
    expect(doc.sortedSentences).toHaveLength(2);
    const vtt = await plaid.write(plan, { to: 'vtt', now: NOW });
    // A project's export is a zip of its documents' files.
    expect(new TextDecoder().decode(vtt.files[0].bytes)).toMatch(/^PK[^]*documents\/story\.vtt/);
    const grid = await plaid.exportReads(stored, 'textgrid', { now: NOW });
    expect(new TextDecoder().decode(grid.files[0].bytes)).toMatch(/^PK[^]*\.TextGrid/);
    const report = await plaid.reportLosses(stored, { from: 'srt', targets: ['vtt'] });
    expect(report.targets).toHaveLength(1);
    expect((await plaid.snapshotOfReads(stored, { media: false })).documents).toBeTruthy();
    const imported = await plaid.importWithoutServer(files(), { from: 'srt', mint: mint() });
    expect(imported.reads.documents).toHaveLength(1);
  });

  it('plans a project by hand, and says what a server would refuse in it', async () => {
    const ids = mint();
    const project = plaid.planNewProject(
      { projectName: 'By hand', fields: [{ name: 'Gloss', scope: 'Word' }] },
      { mint: ids },
    );
    const { document } = plaid.planBuiltDocument(
      {
        body: 'ab cd',
        sentences: [{ begin: 0, end: 5, fields: {} }],
        words: [
          { begin: 0, end: 2, fields: { Gloss: 'one' }, morphemes: [] },
          { begin: 3, end: 5, fields: { Gloss: 'two' }, morphemes: [] },
        ],
        alignments: [],
      },
      project,
      { name: 'One', mint: ids },
    );
    const plan = { project, documents: [document] };
    expect(await plaid.validate(plan)).toEqual({ problems: [], unchecked: [] });
    const text = await plaid.write(plan, { to: 'plaintext', now: NOW });
    expect(new TextDecoder().decode(text.files[0].bytes)).toMatch(/^PK[^]*documents\/One\.txt/);

    document.textLayers[0].tokenLayers[1].tokens[1].end = 99;
    const { problems } = await plaid.validate(plan);
    expect(problems).toHaveLength(1);
    expect(problems[0].at).toBe('documents[0].text-layers[0].token-layers[1].tokens');
    expect(plaid.formatMessage(problems[0])).toMatch(/beyond the end/);
    expect(plaid.formatMessage('as it is')).toBe('as it is');

    const addition = { project: { id: project.id }, documents: [] };
    await expect(plaid.asStored(addition)).rejects.toBeInstanceOf(plaid.PlanGap);
    await expect(plaid.write(addition, { to: 'vtt' })).rejects.toThrow(
      /^Only a Plaid server reads this plan: only a new project is read\.$/,
    );
  });
});

describe.each(SERVER_ENTRIES)('the server entry, %s', (entry, load) => {
  it('exports these names and no others, each a function of a client it is given', async () => {
    const server = await load();
    expect(Object.keys(server).sort()).toEqual(['exportProject', 'importFiles', 'snapshotProject']);
    for (const f of Object.values(server)) expect(typeof f).toBe('function');
  });
});

// Importing the main entry defines its functions and does nothing else: no
// listener on the page or the process, no global, no open handle, and no
// module loaded from outside plaid-convert/ but the packages it may use.
// Each import runs in a Node process of its own (test/imported.mjs). The
// server entry adds the client's two page listeners, which shows the check
// sees them.
const imported = (file, aliased) =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [
        ...(aliased ? ['--import', join(HERE, '../plaid-igt/e2e/live/aliases.mjs')] : []),
        join(HERE, 'test/imported.mjs'),
        file,
      ],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
    ),
  );
const PACKAGES =
  /\/node_modules\/(fflate|saxes|xmlchars|intl-messageformat|@formatjs\/[^/]+|tslib)\//;

describe('importing', () => {
  const MAIN = [
    ['tool/index.js', join(HERE, 'tool/index.js'), true],
    ...(builtIsCurrent ? [['dist/node/plaid-convert.mjs', BUILT, false]] : []),
  ];
  it.each(MAIN)('the main entry, %s, does nothing but define it', (name, file, aliased) => {
    const { listeners, globals, handles, processListeners, loaded } = imported(file, aliased);
    expect({ listeners, globals, handles, processListeners }).toEqual({
      listeners: [],
      globals: [],
      handles: 0,
      processListeners: 0,
    });
    const outside = loaded.filter(
      (u) =>
        !(u.startsWith(`file://${HERE}/`) && !u.includes('/node_modules/')) && !PACKAGES.test(u),
    );
    expect(outside).toEqual([]);
    expect(loaded.some((u) => u.includes('i18next'))).toBe(false);
  });

  it('the server entry adds the page listeners the main entry does not', () => {
    const { listeners, loaded } = imported(join(HERE, 'tool/server.js'), true);
    expect(listeners.sort()).toEqual(['pagehide', 'pageshow']);
    expect(loaded.some((u) => u.includes('/i18next/'))).toBe(true);
  });
}, 60_000);
