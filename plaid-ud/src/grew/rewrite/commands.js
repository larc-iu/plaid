// Apply one rule's commands to a sentence graph under a match. Mutates the
// graph in place (the engine hands it a clone). Semantics follow Grew's
// default mode: an ineffective `add_edge` (the edge is already there) or
// `del_edge e` (already gone) is ignored; `del_edge X -[lab]-> Y` on a missing
// edge, a read of an undefined feature, or a command on a deleted word stops
// the rule with a GrewRuntimeError. Grew never enforces a tree, so neither
// does this: an `add_edge` may give a word a second head.
//
// The root is an edge from the anchor node (graph.js), so shifting a word's
// incoming edges moves its root status like any other head. One UD-model
// point Grew has no equivalent for: dependencies hang on the lemma span, so a
// lemma cannot be removed while the word still has one. Features set on the
// anchor are kept in the graph (Grew allows them) and never written.

import { GrewRuntimeError, GrewUnsupportedError } from '../errors.js';
import {
  getFeat,
  setFeat,
  delFeat,
  freshEdgeId,
  isFresh,
  labelParts,
  joinLabel,
  columnOf,
} from './graph.js';
import { labelMatches } from './match.js';
import { isEnhancedLabel, bareLabel, compactLabel } from '../edgeLabel.js';
import { nodesOf, scopesOf } from '../scopes.js';
import { t } from '../../../../plaid-ui/src/lib/i18n.js';

export function applyCommands(rule, match, graph) {
  const ctx = {
    rule: rule.name,
    graph,
    nodes: new Map(match.nodes),
    edges: new Map([...match.edges].filter(([k]) => typeof k === 'string')),
    lexicons: match.lexicons || {},
  };
  for (const cmd of rule.commands) applyCommand(ctx, cmd);
}

/**
 * Throws where a command of `rule` names what no match of it can have: a name
 * that is nowhere in the pattern, or only in a filter block. So a rule says so
 * before a document is read, and whether or not any sentence matches it.
 */
export function checkCommands(rule) {
  const { pattern } = scopesOf(rule);
  const nodes = new Set(pattern.nodes);
  const edges = new Set(namesOfEdges(pattern.items));
  const lexicons = rule.lexicons || {};
  const ctx = { rule: rule.name };
  const refuse = (cmd, name, msg) => {
    const block = rule.blocks.find(
      ({ type, items }) =>
        (type === 'with' || type === 'without') &&
        [...nodesOf(items), ...namesOfEdges(items)].includes(name),
    );
    if (!block) fail(ctx, cmd, msg);
    fail(
      ctx,
      cmd,
      t(
        "''{name}'' is named only in a `{block}` block. A command can use only names from `pattern`.",
        { name, block: block.type },
      ),
    );
  };
  const node = (cmd, name) => {
    if (!nodes.has(name)) refuse(cmd, name, noNode(name));
  };
  const edge = (cmd, name) => {
    if (!edges.has(name)) refuse(cmd, name, noEdge(name));
  };
  const either = (cmd, name) => {
    if (!edges.has(name)) node(cmd, name);
  };
  for (const cmd of rule.commands) {
    switch (cmd.kind) {
      case 'del_edge':
      case 'add_edge':
        if (cmd.edge) {
          edge(cmd, cmd.edge);
          break;
        }
        node(cmd, cmd.src);
        node(cmd, cmd.tgt);
        if (cmd.id && !cmd.label) edge(cmd, cmd.id);
        if (cmd.id) edges.add(cmd.id);
        break;
      case 'shift':
      case 'append_feats':
      case 'prepend_feats':
        node(cmd, cmd.src);
        node(cmd, cmd.tgt);
        break;
      case 'del_node':
        node(cmd, cmd.node);
        break;
      case 'set_feat':
        for (const atom of cmd.expr)
          if (atom.type !== 'lit' && !Object.hasOwn(lexicons, atom.node)) either(cmd, atom.node);
        either(cmd, cmd.node);
        break;
      case 'del_feat':
        either(cmd, cmd.node);
        break;
      case 'add_node': // refused as it runs, for what it is
        nodes.add(cmd.node);
        break;
      default:
        break;
    }
  }
}

const namesOfEdges = (items) => items.filter((i) => i.kind === 'edge' && i.id).map((i) => i.id);
const noNode = (name) => t("''{name}'' is not a node of the pattern.", { name });
const noEdge = (name) => t("''{name}'' is not an edge of the pattern.", { name });

const fail = (ctx, cmd, msg) => {
  throw new GrewRuntimeError(msg, { rule: ctx.rule, line: cmd.line });
};

// `FEATS` in a pattern is a word's features as a whole (match.js), which no
// command sets, removes or reads. Written through as a feature it became a
// span `FEATS=…`.
const refuseFeatsWhole = (name, cmd) => {
  if (String(name).toLowerCase() !== 'feats') return;
  throw new GrewUnsupportedError(
    'feats-command',
    t('A command names one feature, not FEATS: X.Number = Sing, del_feat X.Number.'),
    cmd.line,
  );
};

function nodeOf(ctx, cmd, v) {
  const id = ctx.nodes.get(v);
  if (!id) {
    if (ctx.edges.has(v)) return null; // an edge variable
    fail(ctx, cmd, noNode(v));
  }
  const n = ctx.graph.nodes.get(id);
  if (!n || n.deleted)
    fail(ctx, cmd, t("''{name}'' was deleted by an earlier command.", { name: v }));
  return n;
}

function edgeOf(ctx, cmd, v) {
  if (!ctx.edges.has(v)) fail(ctx, cmd, noEdge(v));
  return ctx.graph.edges.get(ctx.edges.get(v)) || null; // null: already deleted
}

// The one label a command names: `-[obj]->`, `-[E:nsubj]->`, or the same
// spelled out as `-[1=obj, 2=lvc]->` and `-[1=nsubj, enhanced=yes]->`.
function literalLabel(ctx, cmd, label) {
  if (label.type === 'list' && !label.negated && label.labels.length === 1) return label.labels[0];
  if (label.type === 'features') {
    const mark = label.feats.filter((f) => f.key === 'enhanced');
    const parts = label.feats.filter((f) => f.key !== 'enhanced');
    // The parts spelled out in full, 1 to n: `-[2=pass]->` names no one label.
    const keys = parts.map((f) => f.key).sort((a, b) => Number(a) - Number(b));
    const plain =
      parts.length && parts.every((f) => !f.neg) && keys.every((k, i) => k === `${i + 1}`);
    if (plain && mark.every((f) => !f.neg && f.val === 'yes')) {
      const value = [...parts]
        .sort((a, b) => Number(a.key) - Number(b.key))
        .map((f) => f.val)
        .join(':');
      return compactLabel(value, mark.length > 0);
    }
  }
  throw new GrewUnsupportedError(
    'command-label',
    t('A command names one label: add_edge X -[obj]-> Y.'),
    cmd.line,
  );
}

// The value a command reads of a feature. One a word has twice has no one value
// to give.
function oneValue(ctx, cmd, node, name, feat) {
  if (!columnOf(feat)) return oneFeature(ctx, cmd, node, name, String(feat));
  return getFeat(node, feat);
}

// The same of one FEATS key, whatever it is called.
function oneFeature(ctx, cmd, node, name, key) {
  const n = 1 + (node.moreFeats.get(key)?.length || 0);
  if (n > 1) fail(ctx, cmd, t('{node}.{feat} has {n} values.', { node: name, feat: key, n }));
  return node.feats.get(key);
}

const sameEdge = (g, { id, src, tgt, label }) =>
  [...g.edges.values()].find(
    (e) => e.id !== id && e.src === src && e.tgt === tgt && e.label === label,
  );

function applyCommand(ctx, cmd) {
  const g = ctx.graph;
  switch (cmd.kind) {
    case 'del_edge': {
      if (cmd.edge) {
        const e = edgeOf(ctx, cmd, cmd.edge);
        if (e) g.edges.delete(e.id);
        return;
      }
      const src = nodeOf(ctx, cmd, cmd.src);
      const tgt = nodeOf(ctx, cmd, cmd.tgt);
      const hits = [...g.edges.values()].filter(
        (e) => e.src === src.id && e.tgt === tgt.id && labelMatches(cmd.label, e.label),
      );
      if (!hits.length)
        fail(ctx, cmd, t('No edge {src} -> {tgt} to delete.', { src: cmd.src, tgt: cmd.tgt }));
      hits.forEach((e) => g.edges.delete(e.id));
      return;
    }
    case 'add_edge': {
      const src = nodeOf(ctx, cmd, cmd.src);
      const tgt = nodeOf(ctx, cmd, cmd.tgt);
      let label;
      if (cmd.label) label = literalLabel(ctx, cmd, cmd.label);
      else {
        const e = edgeOf(ctx, cmd, cmd.id);
        if (!e) fail(ctx, cmd, t("Edge ''{name}'' was already deleted.", { name: cmd.id }));
        label = e.label;
      }
      const twin = sameEdge(g, { src: src.id, tgt: tgt.id, label });
      if (twin) {
        // Nothing to add, and the name given is that edge's.
        if (cmd.id && cmd.label) ctx.edges.set(cmd.id, twin.id);
        return;
      }
      const id = freshEdgeId(g);
      g.edges.set(id, { id, src: src.id, tgt: tgt.id, label, metadata: null });
      if (cmd.id && cmd.label) ctx.edges.set(cmd.id, id);
      return;
    }
    case 'del_node': {
      const n = nodeOf(ctx, cmd, cmd.node);
      if (n.anchor)
        fail(
          ctx,
          cmd,
          t("''{name}'' is the root anchor and cannot be deleted.", { name: cmd.node }),
        );
      n.deleted = true;
      for (const e of [...g.edges.values()])
        if (e.src === n.id || e.tgt === n.id) g.edges.delete(e.id);
      return;
    }
    case 'add_node':
      throw new GrewUnsupportedError(
        'add_node',
        t('Adding words is not supported: words come from the text.'),
        cmd.line,
      );
    case 'shift': {
      const src = nodeOf(ctx, cmd, cmd.src);
      const tgt = nodeOf(ctx, cmd, cmd.tgt);
      // Edges between the two words stay where they are.
      for (const e of [...g.edges.values()]) {
        if (!labelMatches(cmd.filter, e.label)) continue;
        if (e.tgt === src.id && e.src !== tgt.id && cmd.mode !== 'out') {
          e.tgt = tgt.id;
        } else if (e.src === src.id && e.tgt !== tgt.id && cmd.mode !== 'in') {
          e.src = tgt.id;
        } else continue;
        // Of two edges now the same, the stored one stays: it is moved, not
        // deleted and made again. A name given to the other is now its name.
        const twin = sameEdge(g, e);
        if (!twin) continue;
        const [kept, gone] = isFresh(twin) ? [e, twin] : [twin, e];
        g.edges.delete(gone.id);
        for (const [name, id] of ctx.edges) if (id === gone.id) ctx.edges.set(name, kept.id);
      }
      return;
    }
    case 'set_feat': {
      refuseFeatsWhole(cmd.feat, cmd);
      const value = evalExpr(ctx, cmd, cmd.expr);
      const n = nodeOf(ctx, cmd, cmd.node);
      if (n) {
        setFeat(n, cmd.feat, value);
        return;
      }
      const e = edgeOf(ctx, cmd, cmd.node);
      if (!e) fail(ctx, cmd, t("Edge ''{name}'' was deleted.", { name: cmd.node }));
      e.label = setLabelPart(e.label, cmd.feat, value);
      return;
    }
    case 'del_feat': {
      refuseFeatsWhole(cmd.feat, cmd);
      const n = nodeOf(ctx, cmd, cmd.node);
      if (n) {
        if (
          columnOf(cmd.feat) === 'lemma' &&
          [...g.edges.values()].some((e) => e.src === n.id || e.tgt === n.id)
        ) {
          fail(
            ctx,
            cmd,
            t('{node}.lemma cannot be removed while the word has dependencies.', {
              node: cmd.node,
            }),
          );
        }
        if (columnOf(cmd.feat) === 'form')
          fail(ctx, cmd, t('form cannot be removed: every word has one.'));
        delFeat(n, cmd.feat);
        return;
      }
      const e = edgeOf(ctx, cmd, cmd.node);
      if (!e) fail(ctx, cmd, t("Edge ''{name}'' was deleted.", { name: cmd.node }));
      e.label = setLabelPart(e.label, cmd.feat, null);
      return;
    }
    case 'append_feats':
    case 'prepend_feats': {
      // Every FEATS key of X (never form/lemma/upos/xpos), optionally only
      // those the filter names, onto Y; joined with the separator where Y
      // already has the key.
      const src = nodeOf(ctx, cmd, cmd.src);
      const tgt = nodeOf(ctx, cmd, cmd.tgt);
      for (const [name, v] of src.feats) {
        if (cmd.filter && !labelMatches(cmd.filter, name)) continue;
        // Read and written as FEATS and not by name: a feature called `Form`
        // is not the word's form.
        const cur = oneFeature(ctx, cmd, tgt, cmd.tgt, name);
        oneFeature(ctx, cmd, src, cmd.src, name);
        if (cur === undefined) tgt.feats.set(name, v);
        else
          tgt.feats.set(
            name,
            cmd.kind === 'append_feats' ? `${cur}${cmd.sep}${v}` : `${v}${cmd.sep}${cur}`,
          );
      }
      return;
    }
    default:
      throw new GrewUnsupportedError(
        cmd.kind,
        t('Unsupported command: {command}', { command: cmd.kind }),
        cmd.line,
      );
  }
}

// `e.label` is the whole label as Grew writes it, `E:` and all. `e.1`, `e.2`, …
// are the deprel's ':'-separated parts, and `e.enhanced` is which graph the
// edge is in: `e.enhanced = yes` moves a basic edge to the enhanced graph, and
// `del_feat e.enhanced` brings one back.
function setLabelPart(label, feat, value) {
  if (feat === 'label') return value ?? '';
  if (feat === 'enhanced') {
    if (value != null && value !== 'yes') {
      throw new GrewUnsupportedError('edge-feature', t("`enhanced` takes one value: 'yes'."));
    }
    return compactLabel(bareLabel(label), value != null);
  }
  const i = Number(feat);
  if (!Number.isInteger(i) || i < 1) {
    throw new GrewUnsupportedError(
      'edge-feature',
      t("Edge feature ''{feat}'' is not supported. Use e.label, e.1, e.2, e.enhanced.", { feat }),
    );
  }
  const parts = labelParts(label);
  if (value == null) parts.splice(i - 1, 1);
  else {
    while (parts.length < i - 1) parts.push('');
    parts[i - 1] = value;
  }
  return compactLabel(joinLabel(parts), isEnhancedLabel(label));
}

// What a command reads off an edge, by the same names.
function labelPart(label, feat) {
  if (feat === 'label') return label;
  if (feat === 'enhanced') return isEnhancedLabel(label) ? 'yes' : undefined;
  return labelParts(label)[Number(feat) - 1];
}

function evalExpr(ctx, cmd, atoms) {
  return atoms
    .map((a) => {
      if (a.type === 'lit') return String(a.value);
      if (!ctx.nodes.has(a.node) && !ctx.edges.has(a.node) && ctx.lexicons[a.node]) {
        return lexValue(ctx, cmd, a);
      }
      const n = nodeOf(ctx, cmd, a.node);
      let v;
      if (n) {
        refuseFeatsWhole(a.feat, cmd);
        v = oneValue(ctx, cmd, n, a.node, a.feat);
      } else {
        const e = edgeOf(ctx, cmd, a.node);
        if (!e) fail(ctx, cmd, t("Edge ''{name}'' was deleted.", { name: a.node }));
        v = labelPart(e.label, a.feat);
      }
      if (v === undefined)
        fail(ctx, cmd, t('{node}.{feat} is undefined.', { node: a.node, feat: a.feat }));
      if (!a.slice) return String(v);
      const chars = Array.from(String(v));
      const [s, e] = a.slice;
      return chars.slice(s ?? 0, e ?? chars.length).join('');
    })
    .join('');
}

// `lex.field` in a command: the one value the entries the pattern left agree
// on. Several different values is an error, as Grew reports it.
function lexValue(ctx, cmd, a) {
  const lex = ctx.lexicons[a.node];
  if (!lex.fields.includes(a.feat))
    fail(
      ctx,
      cmd,
      t("Lexicon ''{lex}'' has no field ''{field}''.", { lex: a.node, field: a.feat }),
    );
  const values = [...new Set(lex.entries.map((e) => e[a.feat]))];
  if (values.length !== 1) {
    fail(
      ctx,
      cmd,
      t('{node}.{feat} is ambiguous: {entries} entries match, with {values} different values.', {
        node: a.node,
        feat: a.feat,
        entries: lex.entries.length,
        values: values.length,
      }),
    );
  }
  const v = values[0];
  if (!a.slice) return v;
  const chars = Array.from(v);
  const [s, e] = a.slice;
  return chars.slice(s ?? 0, e ?? chars.length).join('');
}
