// The shape of an import plan, checked with no server: what a planner's
// tests call on what it made, and the first half of the package's
// `validate` (src/validate.js), so a plan that core would refuse for its
// shape is caught where it is made, with a sentence saying where. The shape
// itself is plaid-convert/docs/plan-format.md, core's route is
// plaid-core/.../rest_api/v1/imports.clj, and core stays the judge of every
// rule: this checks the shape and the ids, never a layer rule, a permission
// or what is stored.
//
//   checkPlan(plan, {now, limits, snapshot}) -> [{at, message, values}]
//   writesNothing(plan)                  the refusal of a body that writes nothing, or null
//   assertPlan(plan)                     throws the first few, for a test
//
// Each problem is a message as data (src/messages.js) with `at`, the part
// of the body in the path form core's `/imports` answers with
// (`documents[0].text-layers[0].token-layers[1].tokens[3]`): keys as the
// wire spells them, and the index of each row. Core names a bulk write
// without the row's index (`...tokens`), so its `at` is the start of this.
//
// Relative imports only: the converter and the e2e scripts run this from
// plain node.

import { formatMessage, message, msg } from '../../messages.js';
import { transformRequest } from '../../client/transforms.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Core takes a client's id whose time is from 2020 on and at most an hour
// ahead of its clock (plaid.sql.common/client-id!).
const EARLIEST_ID_MS = Date.UTC(2020, 0, 1);
const ID_MS_AHEAD = 3600000;

// The keys core reads at each place, and the client's own at the top.
const KEYS = {
  top: ['project', 'deletedDocuments', 'documents'],
  clientOnly: [
    'media',
    'files',
    'warnings',
    'results',
    'rulesAfter',
    'commentSources',
    'knownItems',
    'review',
    'sources',
    'added',
  ],
  project: ['id', 'name', 'config', 'setConfig', 'textLayers', 'vocabs', 'guidelines'],
  textLayer: ['id', 'name', 'config', 'setConfig', 'tokenLayers', 'tokenLayerOrder'],
  tokenLayer: [
    'id',
    'name',
    'overlapMode',
    'parentTokenLayer',
    'config',
    'setConfig',
    'constraints',
    'spanLayers',
  ],
  spanLayer: ['id', 'name', 'config', 'setConfig', 'constraints', 'relationLayers'],
  relationLayer: ['id', 'name', 'config', 'setConfig', 'constraints'],
  vocab: [
    'id',
    'name',
    'link',
    'config',
    'setConfig',
    'items',
    'setItemMetadata',
    'expected',
    'comments',
  ],
  item: ['id', 'form', 'metadata'],
  setItemMetadata: ['id', 'metadata'],
  guideline: ['id', 'title', 'body', 'pinned'],
  cell: ['namespace', 'key', 'value', 'expected'],
  document: ['id', 'name', 'metadata', 'freeName', 'textLayers', 'vocabLinks', 'comments'],
  docTextLayer: ['id', 'text', 'tokenLayers'],
  text: ['id', 'body', 'tokenEdges', 'metadata'],
  docTokenLayer: ['id', 'tokens', 'spanLayers'],
  token: ['id', 'begin', 'end', 'precedence', 'metadata'],
  docSpanLayer: ['id', 'spans', 'relationLayers'],
  span: ['id', 'tokens', 'value', 'metadata'],
  docRelationLayer: ['id', 'relations'],
  relation: ['id', 'source', 'target', 'value', 'metadata'],
  link: ['id', 'vocabItem', 'tokens', 'metadata'],
  comment: ['id', 'entityType', 'entityId', 'body', 'anchorLabel'],
};
const OVERLAP_MODES = ['any', 'non-overlapping', 'partitioning'];
const DOCUMENT_ENTITIES = ['document', 'text', 'token', 'span', 'relation'];

const isMap = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
/** A key as the wire spells it (`textLayers` is `text-layers`). */
const wire = (key) => key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
/** A value as a problem names it. */
const shownValue = (v) => (typeof v === 'string' ? v : (JSON.stringify(v) ?? String(v)));
/** Two JSON values alike, map keys in any order, as core compares a cell. */
const same = (a, b) => {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  }
  if (!isMap(a) || !isMap(b)) return false;
  const ka = Object.keys(a);
  return (
    ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
  );
};

/**
 * What is wrong with `plan`'s shape: `[{at, message, values}]`. Checks every
 * key against the shape and each value's type, every id the plan makes for
 * a UUIDv7 named once (and, given `now`, an ISO time, dated from 2020 to an
 * hour after it, as core takes it), every id it names for a UUID, each
 * layer a document writes to against the plan's project when the plan
 * makes it, a parent layer before its children, a span, relation, link or
 * comment against what its document holds, config only on what the plan
 * makes, a borrowed vocabulary given nothing but its id, entries, cells and
 * `expected`, and `expected` only on a vocabulary that exists. Given
 * `limits.importBodyBytes`, the body's size as sent. Given `snapshot`
 * (`{project, documents, vocabularies}`, as the client's `projects.get`,
 * `projects.listDocuments` and `vocabLayers.get` answer), each layer and
 * vocabulary the plan names without making, each document it deletes and
 * each `expected` against it.
 *
 * In places it is stricter than core's /imports, where no planner makes
 * such a plan, so it is not core's exact rule (REV-STANDIN-2 N2): a link
 * whose tokens are another document's, and a relation whose spans are.
 */
export function checkPlan(plan, { now, limits, snapshot } = {}) {
  const problems = [];
  const say = (at, text, values) => problems.push({ at, ...message(text, values) });
  const nowMs = now === undefined ? null : Date.parse(now);
  const made = new Map(); // id -> where it was made
  const mint = (at, id) => {
    if (typeof id !== 'string' || !UUIDV7.test(id)) {
      say(at, msg('{id} is not a UUIDv7 (RFC 9562).'), { id: shownValue(id) });
      return;
    }
    if (nowMs !== null) {
      const ms = parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
      if (ms < EARLIEST_ID_MS || ms > nowMs + ID_MS_AHEAD) {
        say(at, msg('{id} is a UUIDv7 whose time is not between 2020 and one hour from now.'), {
          id,
        });
      }
    }
    if (made.has(id)) {
      say(at, msg('The id {id} is made twice, first at {first}.'), { id, first: made.get(id) });
    } else made.set(id, at);
  };
  const refId = (at, id) => {
    if (typeof id !== 'string' || !UUID.test(id)) {
      say(at, msg('{id} is not a UUID.'), { id: shownValue(id) });
    }
  };
  const keys = (at, value, allowed) => {
    if (!isMap(value)) {
      say(at, msg('This is not an object.'));
      return false;
    }
    for (const k of Object.keys(value)) {
      if (!allowed.includes(k)) {
        say(at, msg('Unknown key “{key}”: an import refuses a key it does not read.'), {
          key: wire(k),
        });
      }
    }
    return true;
  };
  const list = (at, value) => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      say(at, msg('This is not a list.'));
      return [];
    }
    return value;
  };
  // The types core's schema gives the values a key holds.
  const string = (at, node, key) => {
    if (node[key] !== undefined && typeof node[key] !== 'string') {
      say(at, msg('{key} is not a string.'), { key: wire(key) });
    }
  };
  const boolean = (at, node, key) => {
    if (node[key] !== undefined && typeof node[key] !== 'boolean') {
      say(at, msg('{key} is not true or false.'), { key: wire(key) });
    }
  };
  const mapOf = (at, node, key) => {
    if (node[key] !== undefined && !isMap(node[key])) {
      say(at, msg('{key} is not an object.'), { key: wire(key) });
      return false;
    }
    return node[key] !== undefined;
  };
  const cells = (at, value) =>
    list(at, value).forEach((c, i) => {
      if (keys(`${at}[${i}]`, c, KEYS.cell)) {
        if (typeof c.namespace !== 'string' || typeof c.key !== 'string') {
          say(`${at}[${i}]`, msg('A cell names its namespace and key as strings.'));
        }
      }
    });
  // `config` is namespaces, each a map of keys to values, and `constraints`
  // namespaces, each a list of rules.
  const configOf = (at, node) => {
    if (!mapOf(at, node, 'config')) return;
    for (const [ns, values] of Object.entries(node.config)) {
      if (!isMap(values))
        say(`${at}.config`, msg('Namespace “{namespace}” is not an object.'), { namespace: ns });
    }
  };
  const constraintsOf = (at, node) => {
    if (!mapOf(at, node, 'constraints')) return;
    for (const [ns, rules] of Object.entries(node.constraints)) {
      if (!Array.isArray(rules)) {
        say(`${at}.constraints`, msg('Namespace “{namespace}” is not a list of rules.'), {
          namespace: ns,
        });
      }
    }
  };
  const configOnMade = (at, node) => {
    // Core refuses a config with something in it on what exists, and takes
    // an empty one.
    if (
      node.config !== undefined &&
      !node.name &&
      !(isMap(node.config) && !Object.keys(node.config).length)
    ) {
      say(
        at,
        msg(
          'config is written only on items the plan makes (with a name). On existing ones, use set-config.',
        ),
      );
    }
    string(at, node, 'name');
    configOf(at, node);
    cells(`${at}.set-config`, node.setConfig);
  };
  const metadataOf = (at, node) => mapOf(at, node, 'metadata');
  const ids = (at, node, key) => {
    const value = list(at, node[key]);
    value.forEach((id) => refId(at, id));
    return value;
  };

  if (!isMap(plan)) return [{ at: '', ...message(msg('A plan is an object.')) }];
  for (const k of Object.keys(plan)) {
    if (!KEYS.top.includes(k) && !KEYS.clientOnly.includes(k)) {
      say('', msg('Unknown key “{key}”: an import refuses a key it does not read.'), {
        key: wire(k),
      });
    }
  }
  const project = plan.project;
  if (!keys('project', project, KEYS.project)) return problems;
  if (project.name !== undefined) mint('project', project.id);
  else refId('project', project.id);
  configOnMade('project', project);

  // The project's layers: kind and parent by id, for the documents.
  const layers = new Map(); // id -> {kind, parent}
  const tokenLayerParent = new Map();
  const named = []; // [at, id, kind] of each layer named and not made
  // A project the plan makes holds only what the plan makes in it.
  // Core writes nothing for a bare {id}, so takes it.
  const notMade = (at, layer) => {
    if (project.name !== undefined && Object.keys(layer).some((k) => k !== 'id')) {
      say(at, msg('A project the plan makes holds only the layers the plan makes (with a name).'));
    }
  };
  list('project.text-layers', project.textLayers).forEach((tl, ti) => {
    const at = `project.text-layers[${ti}]`;
    if (!keys(at, tl, KEYS.textLayer)) return;
    if (tl.name !== undefined) mint(at, tl.id);
    else {
      refId(at, tl.id);
      named.push([at, tl.id, 'text']);
      notMade(at, tl);
    }
    configOnMade(at, tl);
    layers.set(tl.id, { kind: 'text' });
    const seen = new Set();
    list(`${at}.token-layers`, tl.tokenLayers).forEach((kl, ki) => {
      const kat = `${at}.token-layers[${ki}]`;
      if (!keys(kat, kl, KEYS.tokenLayer)) return;
      if (kl.name !== undefined) mint(kat, kl.id);
      else {
        refId(kat, kl.id);
        named.push([kat, kl.id, 'token']);
        notMade(kat, kl);
      }
      configOnMade(kat, kl);
      constraintsOf(kat, kl);
      if (kl.overlapMode !== undefined && !OVERLAP_MODES.includes(kl.overlapMode)) {
        say(kat, msg('overlap-mode is one of any, non-overlapping, partitioning.'));
      }
      const parent = kl.parentTokenLayer ?? null;
      if (parent !== null) refId(kat, parent);
      if (kl.name !== undefined && parent && layers.has(parent) && !seen.has(parent)) {
        say(kat, msg('Its parent {parent} is a token layer of another text layer.'), { parent });
      }
      if (kl.name !== undefined && parent && !layers.has(parent) && plan.project.name) {
        say(
          kat,
          msg('Its parent {parent} is not a token layer of this text layer listed before it.'),
          { parent: shownValue(parent) },
        );
      }
      seen.add(kl.id);
      layers.set(kl.id, { kind: 'token', textLayer: tl.id });
      tokenLayerParent.set(kl.id, parent);
      list(`${kat}.span-layers`, kl.spanLayers).forEach((sl, si) => {
        const sat = `${kat}.span-layers[${si}]`;
        if (!keys(sat, sl, KEYS.spanLayer)) return;
        if (sl.name !== undefined) mint(sat, sl.id);
        else {
          refId(sat, sl.id);
          named.push([sat, sl.id, 'span']);
          notMade(sat, sl);
        }
        configOnMade(sat, sl);
        constraintsOf(sat, sl);
        layers.set(sl.id, { kind: 'span', tokenLayer: kl.id });
        list(`${sat}.relation-layers`, sl.relationLayers).forEach((rl, ri) => {
          const rat = `${sat}.relation-layers[${ri}]`;
          if (!keys(rat, rl, KEYS.relationLayer)) return;
          if (rl.name !== undefined) mint(rat, rl.id);
          else {
            refId(rat, rl.id);
            named.push([rat, rl.id, 'relation']);
            notMade(rat, rl);
          }
          configOnMade(rat, rl);
          constraintsOf(rat, rl);
          layers.set(rl.id, { kind: 'relation', spanLayer: sl.id });
        });
      });
    });
  });

  list('project.text-layers', project.textLayers).forEach((tl, ti) => {
    if (!isMap(tl) || tl.tokenLayerOrder === undefined) return;
    const at = `project.text-layers[${ti}].token-layer-order`;
    if (tl.name === undefined) {
      say(at, msg('token-layer-order is for a text layer this import makes.'));
    }
    const listed = (Array.isArray(tl.tokenLayers) ? tl.tokenLayers : []).map((kl) => kl?.id);
    const order = list(at, tl.tokenLayerOrder);
    if (
      order.length !== listed.length ||
      new Set(order).size !== order.length ||
      order.some((id) => !listed.includes(id))
    ) {
      say(at, msg('token-layer-order lists each token layer of this text layer once.'));
    }
  });

  // Vocabularies.
  const items = new Map(); // item id -> vocab id
  list('project.vocabs', project.vocabs).forEach((v, vi) => {
    const at = `project.vocabs[${vi}]`;
    if (!keys(at, v, KEYS.vocab)) return;
    if (v.link !== undefined) {
      if (v.link !== true) say(at, msg('link is true or absent.'));
      const extra = Object.keys(v).filter(
        (k) => !['id', 'link', 'items', 'setConfig', 'expected'].includes(k),
      );
      if (extra.length) {
        say(
          at,
          msg(
            'A borrowed vocabulary takes its id, the entries to add to it, set-config cells and expected, nothing else (it has {keys}).',
          ),
          { keys: extra.map(wire).join(', ') },
        );
      }
    }
    if (v.link !== undefined && v.name !== undefined) {
      say(at, msg('A vocabulary is made here (name) or borrowed (link), not both.'));
    }
    if (v.name !== undefined && v.link === undefined) {
      mint(at, v.id);
      if (typeof v.name !== 'string' || !v.name.trim()) {
        say(at, msg('A vocabulary made here has a name.'));
      }
      if (v.expected !== undefined) {
        say(at, msg('expected compares a vocabulary that exists with the state read of it.'));
      }
    } else refId(at, v.id);
    configOnMade(at, v);
    if (
      v.expected !== undefined &&
      !(
        isMap(v.expected) &&
        Object.keys(v.expected).length === 1 &&
        (v.expected.timeModified === null || typeof v.expected.timeModified === 'string')
      )
    ) {
      say(
        `${at}.expected`,
        msg('expected holds time-modified alone, as a read of the vocabulary gave it.'),
      );
    }
    list(`${at}.items`, v.items).forEach((it, ii) => {
      const iat = `${at}.items[${ii}]`;
      if (!keys(iat, it, KEYS.item)) return;
      mint(iat, it.id);
      items.set(it.id, v.id);
      if (typeof it.form !== 'string') say(iat, msg('An entry has a form, a string.'));
      metadataOf(iat, it);
    });
    list(`${at}.set-item-metadata`, v.setItemMetadata).forEach((u, ui) => {
      const uat = `${at}.set-item-metadata[${ui}]`;
      if (!keys(uat, u, KEYS.setItemMetadata)) return;
      refId(uat, u.id);
      if (!isMap(u.metadata)) say(uat, msg('metadata is an object of the keys to set.'));
    });
    list(`${at}.comments`, v.comments).forEach((c, ci) => {
      const cat = `${at}.comments[${ci}]`;
      if (!comment(cat, c)) return;
      if (c.entityType !== 'vocab-item') {
        say(cat, msg('A vocabulary’s comments are about its entries (vocab-item).'));
      } else if (v.name !== undefined && items.get(c.entityId) !== v.id) {
        say(cat, msg('{id} is not an entry of this vocabulary.'), { id: shownValue(c.entityId) });
      }
    });
  });
  function comment(at, c) {
    if (!keys(at, c, KEYS.comment)) return false;
    mint(at, c.id);
    refId(at, c.entityId);
    if (typeof c.body !== 'string') say(at, msg('A comment has a body, a string.'));
    if (c.anchorLabel !== null) string(at, c, 'anchorLabel');
    return true;
  }

  list('project.guidelines', project.guidelines).forEach((g, gi) => {
    const at = `project.guidelines[${gi}]`;
    if (!keys(at, g, KEYS.guideline)) return;
    mint(at, g.id);
    if (typeof g.title !== 'string' || !g.title.trim()) say(at, msg('A guideline has a title.'));
    string(at, g, 'body');
    boolean(at, g, 'pinned');
  });

  const toDelete = new Set();
  list('deleted-documents', plan.deletedDocuments).forEach((id, i) => {
    refId(`deleted-documents[${i}]`, id);
    // Core deletes the first and finds no document for the second.
    const folded = typeof id === 'string' ? id.toLowerCase() : id;
    if (toDelete.has(folded)) {
      say(`deleted-documents[${i}]`, msg('This document is listed to delete already.'));
    }
    toDelete.add(folded);
    if (project.name !== undefined) {
      say(`deleted-documents[${i}]`, msg('A project the plan makes has no document to delete.'));
    }
  });

  // Documents.
  const newProject = project.name !== undefined;
  list('documents', plan.documents).forEach((d, di) => {
    const at = `documents[${di}]`;
    if (!keys(at, d, KEYS.document)) return;
    mint(at, d.id);
    if (typeof d.name !== 'string') say(at, msg('A document has a name, a string.'));
    metadataOf(at, d);
    boolean(at, d, 'freeName');
    const own = {
      document: new Set([d.id]),
      text: new Set(),
      token: new Set(),
      span: new Set(),
      relation: new Set(),
    };
    const layerOf = (id, kind, lat) => {
      const l = layers.get(id);
      if (l && l.kind !== kind) {
        say(lat, msg('{id} is a {kind} layer, not a {wanted} layer.'), {
          id,
          kind: l.kind,
          wanted: kind,
        });
      } else if (!l && newProject) {
        say(lat, msg('{id} is not a {kind} layer of the project.'), { id: shownValue(id), kind });
      } else if (!l) {
        refId(lat, id);
        named.push([lat, id, kind]);
      }
    };
    // A text layer may be listed twice, but core makes its text once.
    const texts = new Set();
    list(`${at}.text-layers`, d.textLayers).forEach((tl, ti) => {
      const tat = `${at}.text-layers[${ti}]`;
      if (!keys(tat, tl, KEYS.docTextLayer)) return;
      layerOf(tl.id, 'text', tat);
      if (tl.text !== undefined && texts.has(tl.id)) {
        say(`${tat}.text`, msg('This document has a text on text layer {id} already.'), {
          id: shownValue(tl.id),
        });
      }
      if (tl.text !== undefined) texts.add(tl.id);
      if (tl.text !== undefined && keys(`${tat}.text`, tl.text, KEYS.text)) {
        mint(`${tat}.text`, tl.text.id);
        own.text.add(tl.text.id);
        if (typeof tl.text.body !== 'string') {
          say(`${tat}.text`, msg('A text has a body, a string.'));
        }
        metadataOf(`${tat}.text`, tl.text);
        if (list(`${tat}.text`, tl.text.tokenEdges).some((e) => !Number.isInteger(e))) {
          say(`${tat}.text`, msg('token-edges is not a list of whole numbers.'));
        }
      }
      list(`${tat}.token-layers`, tl.tokenLayers).forEach((kl, ki) => {
        const kat = `${tat}.token-layers[${ki}]`;
        if (!keys(kat, kl, KEYS.docTokenLayer)) return;
        layerOf(kl.id, 'token', kat);
        const parent = tokenLayerParent.get(kl.id);
        if (parent && tl.tokenLayers.some((x, xi) => x?.id === parent && xi > ki)) {
          say(
            kat,
            msg(
              'The tokens of this layer are listed before those of its parent layer. List a parent layer’s tokens before its children’s.',
            ),
          );
        }
        const tokens = list(`${kat}.tokens`, kl.tokens);
        if (tokens.length && tl.text === undefined) {
          say(kat, msg('Tokens need the text of their text layer in the same document.'));
        }
        tokens.forEach((tok, i) => {
          const tokat = `${kat}.tokens[${i}]`;
          if (!keys(tokat, tok, KEYS.token)) return;
          mint(tokat, tok.id);
          own.token.add(tok.id);
          if (!Number.isInteger(tok.begin) || !Number.isInteger(tok.end)) {
            say(tokat, msg('begin and end are whole numbers (code points).'));
          }
          if (tok.precedence != null && !Number.isInteger(tok.precedence)) {
            say(tokat, msg('precedence is a whole number or null.'));
          }
          metadataOf(tokat, tok);
        });
        list(`${kat}.span-layers`, kl.spanLayers).forEach((sl, si) => {
          const sat = `${kat}.span-layers[${si}]`;
          if (!keys(sat, sl, KEYS.docSpanLayer)) return;
          layerOf(sl.id, 'span', sat);
          const spansHere = new Set();
          list(`${sat}.spans`, sl.spans).forEach((sp, i) => {
            const spat = `${sat}.spans[${i}]`;
            if (!keys(spat, sp, KEYS.span)) return;
            mint(spat, sp.id);
            own.span.add(sp.id);
            spansHere.add(sp.id);
            metadataOf(spat, sp);
            const toks = ids(spat, sp, 'tokens');
            if (!toks.length) say(spat, msg('A span is on at least one token.'));
            for (const t of toks) {
              if (!own.token.has(t)) {
                say(spat, msg('Token {id} is not one this document lists before it.'), {
                  id: shownValue(t),
                });
              }
            }
          });
          list(`${sat}.relation-layers`, sl.relationLayers).forEach((rl, ri) => {
            const rat = `${sat}.relation-layers[${ri}]`;
            if (!keys(rat, rl, KEYS.docRelationLayer)) return;
            layerOf(rl.id, 'relation', rat);
            list(`${rat}.relations`, rl.relations).forEach((r, i) => {
              const relat = `${rat}.relations[${i}]`;
              if (!keys(relat, r, KEYS.relation)) return;
              mint(relat, r.id);
              own.relation.add(r.id);
              metadataOf(relat, r);
              for (const end of ['source', 'target']) {
                if (!spansHere.has(r[end])) {
                  say(
                    relat,
                    msg('The {end} {id} is not a span of this span layer in this document.'),
                    {
                      end,
                      id: shownValue(r[end]),
                    },
                  );
                }
              }
            });
          });
        });
      });
    });
    list(`${at}.vocab-links`, d.vocabLinks).forEach((l, i) => {
      const lat = `${at}.vocab-links[${i}]`;
      if (!keys(lat, l, KEYS.link)) return;
      mint(lat, l.id);
      refId(lat, l.vocabItem);
      metadataOf(lat, l);
      const toks = ids(lat, l, 'tokens');
      if (!toks.length) say(lat, msg('A link is on at least one token.'));
      for (const t of toks) {
        if (!own.token.has(t)) {
          say(lat, msg('Token {id} is not one of this document’s.'), { id: shownValue(t) });
        }
      }
    });
    list(`${at}.comments`, d.comments).forEach((c, i) => {
      const cat = `${at}.comments[${i}]`;
      if (!comment(cat, c)) return;
      if (!DOCUMENT_ENTITIES.includes(c.entityType)) {
        say(
          cat,
          msg('A document’s comments are about one of document, text, token, span, relation.'),
        );
      } else if (!own[c.entityType].has(c.entityId)) {
        say(cat, msg('The {type} {id} is not this document or one of its rows.'), {
          type: c.entityType,
          id: shownValue(c.entityId),
        });
      }
    });
  });

  // The body's size as sent: keys as the wire spells them, in UTF-8.
  if (limits?.importBodyBytes) {
    const body = { project };
    if (plan.deletedDocuments !== undefined) body.deletedDocuments = plan.deletedDocuments;
    if (plan.documents !== undefined) body.documents = plan.documents;
    const size = new TextEncoder().encode(JSON.stringify(transformRequest(body))).length;
    if (size > limits.importBodyBytes) {
      say('', msg('The import is {size} bytes, past the {cap} one import may hold.'), {
        size,
        cap: limits.importBodyBytes,
      });
    }
  }

  // Against the snapshot only a plan of the right shape, which it reads
  // as one.
  if (snapshot && !problems.length) againstSnapshot(plan, snapshot, named, say);
  return problems;
}

/**
 * What validate (src/validate.js) says it did not check of a plan, each a
 * message as data: here, with the package's other sentences about plans.
 */
/**
 * A document name the project holds already, said of a plan that adds a
 * document under it. validate compares the names as core does (composed
 * and case-folded), which this module, shared with the apps, cannot.
 */
export const nameHeld = (name) =>
  message(msg('The project holds a document named “{name}” already.'), { name });

export const unchecked = {
  addition: () =>
    message(
      msg(
        'Names, metadata, texts, tokens, spans, links, rules and comments: a plan that adds to a project is checked for them only against a snapshot of the project that holds its token layers (snapshot.tokenLayers).',
      ),
    ),
  cells: () =>
    message(
      msg(
        'Whether each set-config cell on items the plan makes holds the value its expected gives.',
      ),
    ),
  vocabulary: (id) =>
    message(
      msg(
        'Whether the vocabulary {id}, which the plan does not make, exists and takes the plan’s additions to it.',
      ),
      {
        id,
      },
    ),
  itemValues: () =>
    message(msg('The values set on the entries of a vocabulary the plan does not make.')),
  entries: (n) =>
    message(
      msg(
        '{n, plural, one {Whether the entry that links name and the plan does not make exists.} other {Whether the # entries that links name and the plan does not make exist.}}',
      ),
      {
        n,
      },
    ),
  rulesOnExisting: () =>
    message(
      msg(
        'Whether the project’s layers take the rules the plan declares on them: the server holds them to the layers’ current contents.',
      ),
    ),
  rest: (at) =>
    message(
      msg('The rest of the plan from {at}, which the reading without a server does not read.'),
      {
        at,
      },
    ),
};

/**
 * The refusal of a plan that, sent as one body, writes nothing, as core
 * refuses one, or null. Not part of checkPlan: a plan that keeps every file
 * as it was is not sent at all.
 */
export function writesNothing(plan) {
  const p = plan?.project;
  if (!isMap(p)) return null;
  const writes =
    p.name !== undefined ||
    plan.documents?.length ||
    plan.deletedDocuments?.length ||
    p.textLayers?.length ||
    (isMap(p.config) && Object.keys(p.config).length) ||
    p.setConfig?.length ||
    p.vocabs?.length ||
    p.guidelines?.length;
  return writes ? null : { at: '', ...message(msg('This import writes nothing.')) };
}

/**
 * The checks of a plan against what was read of the project it adds to
 * (`snapshot`): the project, each layer and vocabulary it names without
 * making, each document it deletes, and each `expected`.
 */
function againstSnapshot(plan, snapshot, named, say) {
  const { project } = plan;
  const read = snapshot.project;
  if (!isMap(read) || project.name !== undefined) return;
  if (read.id !== project.id) {
    say('project', msg('The plan adds to project {id}, and the snapshot is of {other}.'), {
      id: shownValue(project.id),
      other: shownValue(read.id),
    });
    return;
  }
  // The snapshot is the caller's: only its rows that are maps are read.
  const rows = (v) => (Array.isArray(v) ? v.filter(isMap) : []);
  const held = new Map(); // id -> {kind, config}
  for (const xl of rows(read.textLayers)) {
    held.set(xl.id, { kind: 'text', config: xl.config });
    for (const tl of rows(xl.tokenLayers)) {
      held.set(tl.id, { kind: 'token', config: tl.config });
      for (const sl of rows(tl.spanLayers)) {
        held.set(sl.id, { kind: 'span', config: sl.config });
        for (const rl of rows(sl.relationLayers)) {
          held.set(rl.id, { kind: 'relation', config: rl.config });
        }
      }
    }
  }
  // A layer the plan makes may be named by a document of it too.
  const makes = new Set();
  for (const xl of project.textLayers || []) {
    if (xl.name !== undefined) makes.add(xl.id);
    for (const tl of xl.tokenLayers || []) {
      if (tl.name !== undefined) makes.add(tl.id);
      for (const sl of tl.spanLayers || []) {
        if (sl.name !== undefined) makes.add(sl.id);
        for (const rl of sl.relationLayers || []) if (rl.name !== undefined) makes.add(rl.id);
      }
    }
  }
  for (const [at, id, kind] of named) {
    if (!makes.has(id) && held.get(id)?.kind !== kind) {
      say(at, msg('{id} is not a {kind} layer of the project.'), { id: shownValue(id), kind });
    }
  }
  const cellsAgainst = (at, cellList, config) =>
    (cellList || []).forEach((c, i) => {
      if (!same(config?.[c.namespace]?.[c.key] ?? null, c.expected ?? null)) {
        say(
          `${at}.set-config[${i}]`,
          msg(
            'This cell no longer holds the value the plan expects: the project changed since it was read.',
          ),
        );
      }
    });
  cellsAgainst('project', project.setConfig, read.config);
  (project.textLayers || []).forEach((xl, ti) => {
    const at = `project.text-layers[${ti}]`;
    cellsAgainst(at, xl.setConfig, held.get(xl.id)?.config);
    (xl.tokenLayers || []).forEach((tl, ki) => {
      const kat = `${at}.token-layers[${ki}]`;
      cellsAgainst(kat, tl.setConfig, held.get(tl.id)?.config);
      (tl.spanLayers || []).forEach((sl, si) => {
        const sat = `${kat}.span-layers[${si}]`;
        cellsAgainst(sat, sl.setConfig, held.get(sl.id)?.config);
        (sl.relationLayers || []).forEach((rl, ri) => {
          cellsAgainst(`${sat}.relation-layers[${ri}]`, rl.setConfig, held.get(rl.id)?.config);
        });
      });
    });
  });
  const vocabsRead = new Map(rows(snapshot.vocabularies).map((v) => [v.id, v]));
  const ownVocabs = new Set(rows(read.vocabs).map((v) => v.id));
  (project.vocabs || []).forEach((v, vi) => {
    const at = `project.vocabs[${vi}]`;
    if (v.name !== undefined) return;
    if (!v.link && !ownVocabs.has(v.id)) {
      say(at, msg('{id} is not a vocabulary of this project.'), { id: shownValue(v.id) });
      return;
    }
    const vocab = vocabsRead.get(v.id);
    if (!vocab) return;
    if (v.expected && (vocab.timeModified ?? null) !== v.expected.timeModified) {
      say(at, msg('This vocabulary was changed by someone else since it was read.'));
    }
    cellsAgainst(at, v.setConfig, vocab.config);
  });
  if (Array.isArray(snapshot.documents)) {
    const docs = new Set(rows(snapshot.documents).map((d) => d.id));
    const deleted = Array.isArray(plan.deletedDocuments) ? plan.deletedDocuments : [];
    deleted.forEach((id, i) => {
      if (!docs.has(id)) {
        say(`deleted-documents[${i}]`, msg('The project holds no document {id} to delete.'), {
          id: shownValue(id),
        });
      }
    });
  }
}

/** Throw when `plan` is not well formed, naming the first problems. For tests. */
export function assertPlan(plan) {
  const problems = checkPlan(plan);
  if (problems.length) {
    const shown = problems
      .slice(0, 10)
      .map(
        (p) => `${p.at || '(plan)'}: ${formatMessage({ message: p.message, values: p.values })}`,
      );
    throw new Error(
      `The plan is not well formed (${problems.length}):\n${shown.join('\n')}${problems.length > 10 ? '\n…' : ''}`,
    );
  }
}
