// Rewrite one sentence graph with a rule set, the way Grew does: a rule
// application is one match and its commands, and a strategy says how rule
// applications chain. Every strategy here yields ONE graph (Grew's `Pick`
// everywhere), with the first match in the matcher's deterministic order
// where Grew would choose arbitrarily.
//
//   rule R      first match of R, or fails when R does not match
//   Seq(S, T)   T on the result of S; fails when either fails
//   Alt(S, T)   S, or T when S fails
//   Pick(S)     S
//   Try(S)      S, or the input graph when S fails
//   Empty       the input graph
//   Iter(S)     S again and again until it fails; never fails
//   Onf(S)      Pick(Iter(S)), the same thing here
//
// With no `strat main`, the rule set runs as Onf(Alt(rules in order)), which
// is what a corpus rewrite with Grew does. Grew relies on the author's
// `without` clauses for termination and stops at a hard cap; here a rule that
// matches but changes nothing stops at once with an error, since it could
// only ever loop, and the cap is the backstop.

import { GrewRuntimeError } from '../errors.js';
import { t } from '../../../../plaid-ui/src/lib/i18n.js';
import { cloneGraph } from './graph.js';
import { firstMatch } from './match.js';
import { applyCommands } from './commands.js';

// A refusal names its rule: "The rule" for one written without a name,
// which the parser calls `rule`, a name the parser refuses for a named one.
// Each message selects on `rule` for that.

const MAX_APPLICATIONS = 1000;

// The strategy the rule set runs under: `main`, else the first declared, else
// Onf(Alt(rules)).
export function mainStrategy(grs) {
  const main = grs.strats.find((s) => s.name === 'main') || grs.strats[0];
  if (main) return main.expr;
  return {
    op: 'Onf',
    args: [{ op: 'Alt', args: grs.rules.map((r) => ({ op: 'rule', name: r.name })) }],
  };
}

/** Throws where a strategy names a rule or strategy that is not there. */
export function checkStrats(grs) {
  const known = new Set([...grs.rules, ...grs.strats].map((x) => x.name));
  const check = (expr) => {
    if (expr.op === 'rule' && !known.has(expr.name)) throw unknownRule(expr.name);
    (expr.args || []).forEach(check);
  };
  grs.strats.forEach((s) => check(s.expr));
}

const unknownRule = (name) =>
  new GrewRuntimeError(t("Unknown rule or strategy ''{name}''.", { name }));

// Returns { graph, applications } — the rewritten copy and one entry per rule
// application ({ rule, nodes }) — or throws a GrewRuntimeError / GrewUnsupportedError.
export function rewriteSentence(grs, graph, { maxApplications = MAX_APPLICATIONS } = {}) {
  const rules = new Map(grs.rules.map((r) => [r.name, r]));
  const strats = new Map(grs.strats.map((s) => [s.name, s.expr]));
  const applications = [];

  const applyRule = (rule, g) => {
    const m = firstMatch(rule, g);
    if (!m) return null;
    if (applications.length >= maxApplications) {
      throw new GrewRuntimeError(
        t(
          "{rule, select, rule {The rule} other {Rule ''{rule}''}} did not terminate after {max} applications. Add a `without` clause that stops it.",
          { rule: rule.name, max: maxApplications },
        ),
        { rule: rule.name, line: rule.line },
      );
    }
    const next = cloneGraph(g);
    applyCommands(rule, m, next);
    applications.push({ rule: rule.name, nodes: m.nodes });
    return next;
  };

  const run = (expr, g, depth = 0) => {
    if (depth > 64) throw new GrewRuntimeError(t('Strategy nesting is too deep.'));
    switch (expr.op) {
      case 'rule': {
        const rule = rules.get(expr.name);
        if (rule) return applyRule(rule, g);
        if (strats.has(expr.name)) return run(strats.get(expr.name), g, depth + 1);
        throw unknownRule(expr.name);
      }
      case 'Empty':
        return g;
      case 'Pick':
        return run(expr.args[0], g, depth + 1);
      case 'Try':
        return run(expr.args[0], g, depth + 1) ?? g;
      case 'Seq': {
        let cur = g;
        const applied = applications.length;
        for (const a of expr.args) {
          cur = run(a, cur, depth + 1);
          if (cur == null) {
            // What the members before it did is thrown away with it.
            applications.length = applied;
            return null;
          }
        }
        return cur;
      }
      case 'Alt': {
        for (const a of expr.args) {
          const r = run(a, g, depth + 1);
          if (r != null) return r;
        }
        return null;
      }
      case 'Iter':
      case 'Onf': {
        let cur = g;
        for (;;) {
          const applied = applications.length;
          const r = run(expr.args[0], cur, depth + 1);
          if (r == null) return cur;
          // No rule matched under a strategy that never fails (Try, Iter).
          if (applications.length === applied) return cur;
          if (fingerprint(r) === fingerprint(cur)) {
            const last = applications[applications.length - 1];
            throw new GrewRuntimeError(
              t(
                "{rule, select, rule {The rule} other {Rule ''{rule}''}} matched but changed nothing and would match forever. Add a `without` clause that stops it.",
                { rule: last.rule },
              ),
              { rule: last.rule, line: rules.get(last.rule)?.line ?? null },
            );
          }
          cur = r;
        }
      }
      default:
        throw new GrewRuntimeError(t("Unknown strategy ''{name}''.", { name: expr.op }));
    }
  };

  const result = run(mainStrategy(grs), graph) ?? graph;
  return { graph: result, applications };
}

// Everything a command can change, as one string.
function fingerprint(g) {
  const nodes = g.order.map((id) => {
    const n = g.nodes.get(id);
    if (n.deleted) return [id, 'deleted'];
    return [
      id,
      n.form,
      n.lemma,
      n.upos,
      n.xpos,
      [...n.feats].sort(),
      [...n.moreFeats.keys()].sort(),
    ];
  });
  const edges = [...g.edges.values()].map((e) => [e.src, e.tgt, e.label]).sort();
  return JSON.stringify([nodes, edges]);
}
