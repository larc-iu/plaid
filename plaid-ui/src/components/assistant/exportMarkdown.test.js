import { describe, expect, it } from 'vitest';
import { marked } from 'marked';
import { conversationToMarkdown, markdownFilename } from './exportMarkdown.js';

const md = (display) =>
  conversationToMarkdown({ display }, { title: 'T' }, { origin: '', projectId: 'p1', adapter: {} });

describe('conversationToMarkdown', () => {
  // H13-PANEL: a search of the file for `Read “Lezgi` missed every label,
  // since the service puts isolates around names for the screen.
  it('writes names and values without the isolates the screen uses', () => {
    const FSI = '\u2068';
    const PDI = '\u2069';
    const out = md([
      { kind: 'user', text: 'Read it.' },
      {
        kind: 'assistant',
        text: 'Done.',
        stepsSummary: '1 step',
        steps: [{ name: 'read_document', label: `Read “${FSI}Lezgi text 1${PDI}”` }],
        plan: { id: 'p', summary: `Gloss = "${FSI}AOR${PDI}"`, changes: [] },
      },
    ]);
    expect(out).toContain('- Read “Lezgi text 1”');
    expect(out).toContain('Gloss = "AOR"');
    expect(out).not.toMatch(/[\u2066-\u2069]/);
  });

  it('writes the steps line only for a turn that called a tool, as the panel shows it', () => {
    const noTool = md([{ kind: 'assistant', text: 'Hi.', stepsSummary: '0 steps', steps: [] }]);
    expect(noTool).not.toContain('0 steps');
    const oneTool = md([
      { kind: 'assistant', text: 'Hi.', stepsSummary: '1 step', steps: [{ name: 'read' }] },
    ]);
    expect(oneTool).toContain('*1 step*');
  });

  // A4-CROSS-3: "What does section 4.2 of this grammar say" no longer said
  // which grammar. The export names the files as the chips on screen do.
  it('names the files attached to a question and the ones a reply fetched', () => {
    const out = md([
      {
        kind: 'user',
        text: 'What does 4.2 say?',
        files: [{ id: 'f1', name: 'tolemi_grammar.pdf' }],
      },
      {
        kind: 'assistant',
        text: 'It says so.',
        files: [
          { id: 'f2', name: 'g.pdf', source: 'https://r.example/a b/g.pdf' },
          { id: 'f3', name: 'notes.txt', source: 'javascript:alert(1)' },
        ],
      },
    ]);
    expect(out).toContain('*Attached: tolemi\\_grammar.pdf*');
    expect(out).toContain('*Fetched: [g.pdf](<https://r.example/a%20b/g.pdf>), notes.txt*');
  });

  it('names a file a reply made apart from what it fetched', () => {
    const out = md([
      {
        kind: 'assistant',
        text: 'Here it is.',
        files: [{ id: 'f4', name: 'words cleaned.csv', made: true }],
      },
    ]);
    expect(out).toContain('*Files: words cleaned.csv*');
    expect(out).not.toContain('Fetched');
  });

  // H10-SCRIPTS-6: the card says why a plan is out of date, and so does the
  // Markdown.
  it('gives the reason an out-of-date plan was refused, as the card does', () => {
    const reason =
      'Since it was planned, gloss "kitab" → "kutub" matches 7 places in 2 documents, not the 6 shown (1 more in "Tale")';
    const out = md([
      {
        kind: 'assistant',
        text: 'Planned.',
        status: 'stale',
        reason,
        plan: { summary: 'Gloss "kitab" → "kutub" (6 values)', ops: [], changes: [] },
      },
    ]);
    expect(out).toContain('(Out of date.)');
    expect(out).toContain('not the 6 shown \\(1 more in "Tale"). Nothing was written.');
  });

  // A6-2: the plan's summary, its rows, a rule's partial line and its sample
  // hold names and values, written as text and never as Markdown.
  it("writes a plan's summary, rows and a rule's lines as text", () => {
    const raw = '*a* [b](c) | d\ne';
    const out = md([
      {
        kind: 'assistant',
        text: 'Planned.',
        plan: {
          summary: raw,
          opCount: 2,
          ops: [],
          changes: [
            { label: raw },
            {
              label: 'rule',
              change: raw,
              rule: { total: 1, documents: [], partial: raw, sample: [{ label: raw }] },
            },
          ],
        },
      },
    ]);
    const html = marked.parse(out);
    expect(html).not.toMatch(/<em>|<a |<table/);
    const text = document.createElement('div');
    text.innerHTML = html;
    expect(text.textContent.split('*a* [b](c) | d e').length - 1).toBe(5);
  });
});

describe('a plan not written whole', () => {
  const plan = {
    id: 'p',
    summary: 'three glosses',
    opCount: 3,
    changes: [{ label: 'one' }, { label: 'two' }, { label: 'three' }],
  };
  it('says which changes were written on one that stopped partway', () => {
    const out = md([
      {
        kind: 'assistant',
        plan,
        status: 'partial',
        outcome: '1 of 3 changes written.',
        written: [1],
        unknown: true,
      },
    ]);
    expect(out).toContain('1. one (not written)\n2. two (written)\n3. three (not written)');
    expect(out).toContain('The server did not answer for the rest.');
  });

  it('says which change of an applied one wrote nothing, and its notes', () => {
    const out = md([
      { kind: 'assistant', plan, status: 'applied', unwritten: [2], applyNotes: ['It was so.'] },
    ]);
    expect(out).toContain('1. one\n2. two\n3. three (nothing written)');
    expect(out).toContain('It was so.');
  });
});

describe('what the export says as the panel does', () => {
  it('does not call a turn the person stopped an error', () => {
    const out = md([
      { kind: 'error', stopped: true, text: 'Stopped.' },
      { kind: 'error', text: 'boom' },
    ]);
    expect(out).toContain('\n> Stopped.\n');
    expect(out).toContain('> **Error:** boom');
  });

  it('dates the start where the reader is', () => {
    const at = new Date(2026, 11, 22, 23, 30);
    const early = new Date(2026, 11, 22, 0, 30);
    for (const d of [at, early])
      expect(
        conversationToMarkdown(
          { display: [] },
          { title: 'T', createdAt: d.toISOString() },
          { origin: '', projectId: 'p1', adapter: {} },
        ),
      ).toContain('Started: 2026-12-22');
  });

  it('names the project a search is of, and what it found', () => {
    const out = conversationToMarkdown(
      {
        display: [
          {
            kind: 'assistant',
            text: 'A',
            searches: [
              { project: 'p1', pattern: 'here {}', hits: 1 },
              { project: 'p2', projectName: 'Proj B', pattern: 'there {}', hits: 3 },
            ],
          },
        ],
      },
      { title: 'T' },
      { origin: '', projectId: 'p1', adapter: { searchLine: (s) => `${s.hits} hits` } },
    );
    expect(out).toContain('```\nhere {}\n```\n\n1 hits');
    expect(out).toContain('**Proj B**\n\n```\nthere {}\n```\n\n3 hits');
  });
});

describe('markdownFilename', () => {
  it('keeps vowel signs and tone marks, and cuts between whole characters', () => {
    expect(markdownFilename({ title: 'हिन्दी में क्रिया' })).toBe('हिन्दी-में-क्रिया.md');
    expect(markdownFilename({ title: 'Tone on ɔ̀ and ɛ̃' })).toBe('tone-on-ɔ̀-and-ɛ̃.md');
    expect(markdownFilename({ title: '𞋀'.repeat(70) })).toBe(`${'𞋀'.repeat(60)}.md`);
  });
});
