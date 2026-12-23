import { describe, it, expect, vi } from 'vitest';
import { renderComponent, all, texts } from '@ui/test/renderComponent.jsx';
import { UmrNode } from './UmrNode.jsx';
import { keys } from '../../../lib/keymap.js';

const node = {
  id: 'n1',
  var: 's2t',
  concept: 'thing',
  attrs: [],
  aligned: true,
  constant: false,
};
const position = { x: 100, y: 10, width: 120, height: 40 };

// A triple with this node at one end, as docTagsOf hands it over.
const tag = (id, rel, otherVar, { out = false, group = 'coref', isDefault = false } = {}) => ({
  id,
  rel,
  group,
  otherVar,
  isDefault,
  source: out ? 'n1' : `x${id}`,
  target: out ? `x${id}` : 'n1',
  text: out ? `${rel} ${otherVar}` : `${otherVar} ${rel}`,
});

const click = async (r, el) => r.step(() => el.click());
const doubleClick = async (r, el) =>
  r.step(() => {
    el.click();
    el.click();
    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  });

// A click focuses the node and a second click only keeps it focused: the
// focused node takes letters as commands, and an editor a second click
// opened took the next command letter as the new concept. A double-click
// opens the part's editor, focused or not.
describe('UmrNode parts', () => {
  const withAttrs = { ...node, attrs: [{ rel: ':aspect', value: 'state' }] };
  const parts = [
    ['.umr-node-concept', 'node.concept'],
    ['.umr-node-var', 'node.variable'],
    ['.umr-chip', 'node.attributes'],
  ];

  it('opens a part on a double-click, never on a second click', async () => {
    for (const focused of [false, true]) {
      for (const [selector, action] of parts) {
        const onAction = vi.fn();
        const onClick = vi.fn();
        const r = await renderComponent(
          <UmrNode
            node={withAttrs}
            position={position}
            focused={focused}
            onAction={onAction}
            onClick={onClick}
          />,
        );
        const part = r.container.querySelector(selector);
        await click(r, part);
        await click(r, part);
        expect(onAction).not.toHaveBeenCalled();
        // The clicks reach the node, which focuses it.
        expect(onClick).toHaveBeenCalledTimes(2);
        await doubleClick(r, part);
        expect(onAction).toHaveBeenCalledTimes(1);
        expect(onAction).toHaveBeenCalledWith(action, 'n1');
        await r.unmount();
      }
    }
  });

  it('opens nothing where there is no editing: read-only, or in a mode', async () => {
    const r = await renderComponent(<UmrNode node={withAttrs} position={position} focused />);
    for (const [selector] of parts) {
      await doubleClick(r, r.container.querySelector(selector));
    }
    expect(r.container.querySelector('.umr-node-concept').getAttribute('title')).toBeNull();
    await r.unmount();
  });

  // The hover hint (canvas.css) keys on this class: a focused node in a
  // read-only or past view, or while a mode waits, underlined its parts as
  // openers that a double-click then did not open.
  it('carries the class the opener hint needs only where a double-click edits', async () => {
    let r = await renderComponent(<UmrNode node={withAttrs} position={position} focused />);
    expect(r.container.querySelector('.umr-node').className).not.toMatch(/umr-node--editable/);
    await r.unmount();
    r = await renderComponent(
      <UmrNode node={withAttrs} position={position} focused onAction={vi.fn()} />,
    );
    expect(r.container.querySelector('.umr-node').className).toMatch(/umr-node--editable/);
    await r.unmount();
  });
});

describe('UmrNode document tags', () => {
  it('marks which end of the triple the node is', async () => {
    const tags = [
      tag('a', ':before', 's3b', { out: true, group: 'temporal' }),
      tag('b', ':full-affirmative', 'author', { group: 'modal', isDefault: true }),
    ];
    const r = await renderComponent(<UmrNode node={node} position={position} docTags={tags} />);
    expect(texts(r.container, '.umr-doc-tag')).toEqual([
      '● :before s3b',
      'author :full-affirmative ●',
    ]);
    const [temporal, modal] = all(r.container, '.umr-doc-tag');
    expect(temporal.dataset.group).toBe('temporal');
    expect(modal.hasAttribute('data-default')).toBe(true);
    await r.unmount();
  });

  it('merges the triples of one relation and direction into one tag', async () => {
    const onDocTagClick = vi.fn();
    const tags = [
      tag('a', ':full-affirmative', 's3b', { group: 'modal' }),
      tag('b', ':full-affirmative', 's3m', { group: 'modal' }),
      tag('c', ':same-entity', 's1p'),
    ];
    const r = await renderComponent(
      <UmrNode
        node={node}
        position={position}
        docTags={tags}
        focused
        onAction={() => {}}
        onDocTagClick={onDocTagClick}
      />,
    );
    expect(texts(r.container, '.umr-doc-tag')).toEqual([
      's3b s3m :full-affirmative ●',
      's1p :same-entity ●',
    ]);
    // Each end of the merged tag is its own click.
    const second = r.container.querySelector('.umr-doc-tag-end[data-triple-id="b"]');
    await click(r, second);
    expect(onDocTagClick).toHaveBeenCalledWith(tags[1]);
    await r.unmount();
  });

  it('marks a merged tag when any relation in it awaits review', async () => {
    const tags = [
      { ...tag('a', ':same-entity', 's3b'), prov: null },
      {
        ...tag('b', ':same-entity', 's3m'),
        prov: 'machine',
        provTitle: 'Machine-made, unverified',
      },
    ];
    const r = await renderComponent(<UmrNode node={node} position={position} docTags={tags} />);
    const merged = r.container.querySelector('.umr-doc-tag');
    expect(merged.className).toMatch(/umr-doc-tag--machine/);
    const end = r.container.querySelector('.umr-doc-tag-end[data-triple-id="b"]');
    expect(end.dataset.prov).toBe('machine');
    expect(end.title).toBe('Machine-made, unverified');
    await r.unmount();
  });

  it('opens a tag on the first click, the node not yet focused', async () => {
    const onDocTagClick = vi.fn();
    const tags = [tag('a', ':before', 's9p', { group: 'temporal' })];
    const r = await renderComponent(
      <UmrNode
        node={node}
        position={position}
        docTags={tags}
        onAction={() => {}}
        onDocTagClick={onDocTagClick}
      />,
    );
    await r.step(() => r.container.querySelector('.umr-doc-tag').click());
    expect(onDocTagClick).toHaveBeenCalledWith(tags[0]);
    await r.unmount();
  });

  // The node 26 others are a subset of: one tag, three of the ends and a
  // count of the rest, which one click lists in full, as a tag end opens on
  // one click. It opens a closed list, so the second-click hazard is not
  // there, and it neither needs the node focused nor focuses it.
  it('caps the ends one tag lists, and the count opens on one click', async () => {
    for (const focused of [false, true]) {
      const onAction = vi.fn();
      const onClick = vi.fn();
      const tags = Array.from({ length: 26 }, (_, i) => tag(`t${i}`, ':subset-of', `s${i + 3}x`));
      const r = await renderComponent(
        <UmrNode
          node={node}
          position={position}
          docTags={tags}
          focused={focused}
          onAction={onAction}
          onClick={onClick}
        />,
      );
      expect(texts(r.container, '.umr-doc-tag')).toEqual(['s3x s4x s5x +23 :subset-of ●']);
      const more = r.container.querySelector('.umr-doc-more');
      expect(more.title.split('\n')).toHaveLength(23);
      expect(more.getAttribute('role')).toBe('button');
      await click(r, more);
      expect(onAction).toHaveBeenCalledTimes(1);
      expect(onAction).toHaveBeenCalledWith('node.docRelations', 'n1');
      expect(onClick).not.toHaveBeenCalled();
      await r.unmount();
    }
  });

  // Where nothing opens (a read-only or past view, or a mode waiting), the
  // count is only a count.
  it('the count opens nothing without onAction', async () => {
    const tags = Array.from({ length: 6 }, (_, i) => tag(`t${i}`, ':subset-of', `s${i + 3}x`));
    const r = await renderComponent(<UmrNode node={node} position={position} docTags={tags} />);
    const more = r.container.querySelector('.umr-doc-more');
    expect(more.getAttribute('role')).toBeNull();
    await click(r, more);
    await r.unmount();
  });

  it('shows five tags, and past five four and a count', async () => {
    const rels = [':before', ':after', ':overlap', ':contains', ':depends-on', ':contained'];
    const five = rels.slice(0, 5).map((rel, i) => tag(`t${i}`, rel, `s${i}e`, { out: true }));
    let r = await renderComponent(<UmrNode node={node} position={position} docTags={five} />);
    expect(all(r.container, '.umr-doc-tag')).toHaveLength(5);
    expect(all(r.container, '.umr-doc-more')).toHaveLength(0);
    await r.unmount();

    const six = rels.map((rel, i) => tag(`t${i}`, rel, `s${i}e`, { out: true }));
    r = await renderComponent(<UmrNode node={node} position={position} docTags={six} />);
    expect(texts(r.container, '.umr-doc-tag')).toEqual([
      '● :before s0e',
      '● :after s1e',
      '● :overlap s2e',
      '● :contains s3e',
      '+2',
    ]);
    // Nothing marks the count while what it hides is settled.
    expect(r.container.querySelector('.umr-doc-tag--more').dataset.prov).toBeUndefined();
    await r.unmount();

    // A relation the count hides that awaits review marks the count, as it
    // would mark its own tag: hidden, it was the one relation unmarked.
    const drafted = six.map((t, i) =>
      i === 5 ? { ...t, prov: 'machine', provTitle: 'Machine-made, unverified' } : t,
    );
    r = await renderComponent(<UmrNode node={node} position={position} docTags={drafted} />);
    const rest = r.container.querySelector('.umr-doc-tag--more');
    expect(rest.className).toMatch(/umr-doc-tag--machine/);
    expect(rest.dataset.prov).toBe('machine');
    await r.unmount();
  });
});

describe('UmrNode provenance', () => {
  const withMeta = (metadata) => ({ ...node, metadata });

  it('marks a machine-drafted node and a contributor', async () => {
    let r = await renderComponent(
      <UmrNode
        node={withMeta({ prov: 'inferred', provSource: 'service:umr-draft-llm' })}
        position={position}
      />,
    );
    let box = r.container.querySelector('.umr-node');
    expect(box.classList.contains('umr-node--machine')).toBe(true);
    expect(box.dataset.prov).toBe('machine');
    expect(box.title).toBe('Machine-made, unverified');
    await r.unmount();

    r = await renderComponent(
      <UmrNode
        node={withMeta({ prov: 'contributed', provSource: 'user:a@b.com' })}
        position={position}
      />,
    );
    box = r.container.querySelector('.umr-node');
    expect(box.classList.contains('umr-node--contributed')).toBe(true);
    await r.unmount();
  });

  // Plain, and a confirmed node's tooltip still names where it came from, in
  // igt's words.
  it('draws a settled node plain, confirmed or hand-made', async () => {
    for (const [metadata, title] of [
      [null, null],
      [
        { prov: 'inferred', provSource: 'service:umr-draft-llm', provConfirmed: true },
        'Machine-made, confirmed',
      ],
      [
        { prov: 'contributed', provSource: 'user:a@b.com', provConfirmed: true },
        'Contributed, confirmed',
      ],
    ]) {
      const r = await renderComponent(<UmrNode node={withMeta(metadata)} position={position} />);
      const box = r.container.querySelector('.umr-node');
      expect(box.className).not.toMatch(/umr-node--(machine|contributed)/);
      expect(box.hasAttribute('data-prov')).toBe(false);
      expect(box.getAttribute('title')).toBe(title);
      await r.unmount();
    }
  });
});

// What a screen reader hears, as CANVAS.md specified: the node, where it
// hangs, its problems, and names for the controls inside it.
describe('UmrNode names', () => {
  const name = (r) => r.container.querySelector('.umr-node').getAttribute('aria-label');

  it('names the node with its parent and relation, or as the root', async () => {
    let r = await renderComponent(
      <UmrNode node={node} position={position} parent="ARG0 of leave-02" />,
    );
    expect(name(r)).toBe('s2t thing, ARG0 of leave-02');
    await r.unmount();
    r = await renderComponent(<UmrNode node={{ ...node, root: true }} position={position} />);
    expect(name(r)).toBe('s2t thing, root');
    await r.unmount();
  });

  it('counts its problems', async () => {
    const problems = [
      { level: 'error', message: 'a' },
      { level: 'error', message: 'b' },
      { level: 'warning', message: 'c' },
    ];
    const r = await renderComponent(
      <UmrNode node={node} position={position} parent="mod of city" problems={problems} />,
    );
    expect(name(r)).toBe('s2t thing, mod of city, 2 errors, 1 warning');
    await r.unmount();
  });

  it('names the menu button for its node, and the chain chip for what it does', async () => {
    const r = await renderComponent(
      <UmrNode
        node={node}
        position={position}
        onMenu={() => {}}
        chain={{ index: 0, color: 'blue', size: 3 }}
      />,
    );
    expect(r.container.querySelector('.umr-more').getAttribute('aria-label')).toBe(
      'Actions for s2t',
    );
    expect(r.container.querySelector('.umr-chain').getAttribute('aria-label')).toBe(
      'Next mention in coreference chain 1, 3 mentions',
    );
    await r.unmount();
  });

  it("says a tag's dot as this node, in the order the relation runs", async () => {
    const tags = [
      tag('a', ':before', 's3b', { out: true, group: 'temporal' }),
      tag('b', ':full-affirmative', 'author', { group: 'modal' }),
      tag('c', ':same-entity', 's1p'),
      tag('d', ':same-entity', 's4p'),
    ];
    const r = await renderComponent(
      <UmrNode node={node} position={position} docTags={tags} onDocTagClick={() => {}} />,
    );
    expect(all(r.container, '.umr-doc-tag').map((t) => t.getAttribute('aria-label'))).toEqual([
      'this node :before s3b',
      'author :full-affirmative this node',
      's1p s4p :same-entity this node',
    ]);
    expect(all(r.container, '.umr-doc-tag').map((t) => t.getAttribute('role'))).toEqual([
      'button',
      'button',
      'group',
    ]);
    // The dot itself is not read.
    const dots = all(r.container, '.umr-doc-tag [aria-hidden="true"]');
    expect(dots.map((d) => d.textContent)).toEqual(['●', '●', '●']);
    await r.unmount();
  });
});

// ui-shared-r3#6: the tooltip named Shift+Backspace whatever the key was.
describe('UmrNode tag tooltip', () => {
  it('names the key that deletes, as it is set', async () => {
    const title = async () => {
      const r = await renderComponent(
        <UmrNode
          node={node}
          position={position}
          docTags={[tag('t1', ':same-entity', 's1p')]}
          onDocTagClick={() => {}}
          onAction={() => {}}
          onClick={() => {}}
        />,
      );
      const said = r.container.querySelector('.umr-doc-tag').title;
      await r.unmount();
      return said;
    };
    expect(await title()).toContain(keys.words('node.delete'));
    keys.setOverrides({ 'node.delete': ['Alt+J'] });
    try {
      expect(await title()).toContain(keys.words('node.delete'));
      expect(await title()).not.toContain('Backspace');
    } finally {
      keys.setOverrides({});
    }
  });
});
