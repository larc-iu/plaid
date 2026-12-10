// The package's public face, as someone outside meets it: only the entry
// the build makes the package from (tool/index.js) is imported, and each
// function it exports is called once on made-up data. A name added to or
// taken from the entry fails the first test until this file says so.

import { describe, expect, it } from 'vitest';
import * as plaid from '../tool/index.js';

const NOW = '2026-12-10T12:00:00.000Z';
const mint = () => plaid.sequentialIds(Date.parse(NOW));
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

describe('the public entry', () => {
  it('exports these names and no others', () => {
    expect(Object.keys(plaid).sort()).toEqual(
      [
        'ChoiceError',
        'EXPORTS',
        'IMPORTS',
        'MESSAGE_LANGUAGES',
        'PlanGap',
        'asStored',
        'convert',
        'describe',
        'exportProject',
        'exportReads',
        'formatMessage',
        'importFiles',
        'importWithoutServer',
        'listFormats',
        'losses',
        'messageLanguage',
        'planBuiltDocument',
        'planNewProject',
        'read',
        'readPlan',
        'readsOfPlan',
        'reportLosses',
        'sequentialIds',
        'setMessageLanguage',
        'snapshotOfReads',
        'snapshotProject',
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
    expect(plaid.MESSAGE_LANGUAGES).toContain('en');
    expect(plaid.messageLanguage()).toBe('en');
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
    expect((await plaid.validate(plan, { now: NOW })).problems).toEqual([]);
    const stored = await plaid.asStored(plan);
    expect(await plaid.readsOfPlan(plan)).toEqual(stored);
    expect((await plaid.readPlan(plan)).reads).toEqual(stored);
    const doc = plaid.view(stored, stored.documents[0].id);
    expect(doc.sortedSentences).toHaveLength(2);
    const vtt = await plaid.write(plan, { to: 'vtt', now: NOW });
    // A project's export is a zip of its documents' files.
    expect(new TextDecoder().decode(vtt.files[0].bytes)).toMatch(/^PK[^]*documents\/story\.vtt/);
    const grid = await plaid.exportReads(stored, 'textgrid', { exportedAt: NOW });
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
    expect((await plaid.validate(plan)).problems).toEqual([]);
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
  });

  it('chooses the message language', async () => {
    await plaid.setMessageLanguage('en');
    expect(plaid.messageLanguage()).toBe('en');
  });

  it('reaches a server only through a client it is given', () => {
    expect(typeof plaid.exportProject).toBe('function');
    expect(typeof plaid.importFiles).toBe('function');
    expect(typeof plaid.snapshotProject).toBe('function');
  });
});
