// The shape of an import plan, checked with no server: what a planner's
// tests call on what it made, so a plan that core would refuse for its shape
// is caught where it is made, with a sentence saying where. The shape itself
// is PLAN-SHAPE.md (round 2026-12-08), core's route is
// plaid-core/.../rest_api/v1/imports.clj, and core stays the judge of every
// rule: this checks the shape and the ids, never a layer rule, a permission
// or what is stored.
//
//   checkPlan(plan) -> [{at, error}]     empty when the plan is well formed
//   assertPlan(plan)                     throws the first few, for a test
//
// Relative imports only: the converter and the e2e scripts run this from
// plain node.

const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// The keys core reads at each place, and the client's own at the top.
const KEYS = {
  top: ['project', 'deletedDocuments', 'documents'],
  clientOnly: [
    'media',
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

/**
 * What is wrong with `plan`'s shape: `[{at, error}]`, `at` a path in the
 * plan (`documents[0].textLayers[0].tokenLayers[1].tokens[3]`). Checks every
 * key against the shape, every id the plan makes for a UUIDv7 named once,
 * each layer a document writes to against the plan's project when the plan
 * makes it, a parent layer before its children, a span, relation, link or
 * comment against what its document holds, config only on what the plan
 * makes, a borrowed vocabulary given nothing but its id, and `expected`
 * only on a vocabulary that exists. In places it is stricter than core's
 * /imports, where no planner makes such a plan, so it is not core's exact
 * rule (REV-STANDIN-2 N2).
 */
export function checkPlan(plan) {
  const problems = [];
  const say = (at, error) => problems.push({ at, error });
  const made = new Map(); // id -> where it was made
  const mint = (at, id) => {
    if (typeof id !== 'string' || !UUIDV7.test(id)) {
      say(
        at,
        `id ${JSON.stringify(id)} is not a UUIDv7 string (made with uuidv7 from @larc-iu/plaid-client)`,
      );
      return;
    }
    if (made.has(id)) say(at, `id ${id} is made twice (first at ${made.get(id)})`);
    else made.set(id, at);
  };
  const refId = (at, id, what) => {
    if (typeof id !== 'string' || !UUIDV7.test(id)) {
      say(at, `${what} ${JSON.stringify(id)} is not a UUIDv7 string`);
    }
  };
  const keys = (at, value, allowed) => {
    if (!isMap(value)) {
      say(at, 'is not an object');
      return false;
    }
    for (const k of Object.keys(value)) {
      if (!allowed.includes(k)) say(at, `unknown key "${k}" (core refuses a key it does not read)`);
    }
    return true;
  };
  const list = (at, value) => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      say(at, 'is not a list');
      return [];
    }
    return value;
  };
  const cells = (at, value) =>
    list(at, value).forEach((c, i) => {
      if (keys(`${at}[${i}]`, c, KEYS.cell)) {
        if (typeof c.namespace !== 'string' || typeof c.key !== 'string') {
          say(`${at}[${i}]`, 'a cell names its namespace and key as strings');
        }
        if (!('expected' in c)) say(`${at}[${i}]`, 'a cell says what it expects (null for absent)');
      }
    });
  const configOnMade = (at, node) => {
    if (node.config !== undefined && !node.name) {
      say(
        at,
        'config is written only on what the plan makes (name). On what exists, use setConfig',
      );
    }
    if (node.config !== undefined && !isMap(node.config)) say(`${at}.config`, 'is not an object');
    cells(`${at}.setConfig`, node.setConfig);
  };

  if (!isMap(plan)) return [{ at: '', error: 'a plan is an object' }];
  for (const k of Object.keys(plan)) {
    if (!KEYS.top.includes(k) && !KEYS.clientOnly.includes(k)) {
      say(
        '',
        `unknown key "${k}" (core reads ${KEYS.top.join(', ')}, the client ${KEYS.clientOnly.join(', ')})`,
      );
    }
  }
  const project = plan.project;
  if (!keys('project', project, KEYS.project)) return problems;
  if (project.name !== undefined) mint('project', project.id);
  else refId('project', project.id, 'project id');
  configOnMade('project', project);

  // The project's layers: kind and parent by id, for the documents.
  const layers = new Map(); // id -> {kind, parent}
  const tokenLayerParent = new Map();
  list('project.textLayers', project.textLayers).forEach((tl, ti) => {
    const at = `project.textLayers[${ti}]`;
    if (!keys(at, tl, KEYS.textLayer)) return;
    if (tl.name !== undefined) mint(at, tl.id);
    else refId(at, tl.id, 'layer id');
    configOnMade(at, tl);
    layers.set(tl.id, { kind: 'text' });
    const seen = new Set();
    list(`${at}.tokenLayers`, tl.tokenLayers).forEach((kl, ki) => {
      const kat = `${at}.tokenLayers[${ki}]`;
      if (!keys(kat, kl, KEYS.tokenLayer)) return;
      if (kl.name !== undefined) mint(kat, kl.id);
      else refId(kat, kl.id, 'layer id');
      configOnMade(kat, kl);
      if (kl.overlapMode !== undefined && !OVERLAP_MODES.includes(kl.overlapMode)) {
        say(kat, `overlapMode is one of ${OVERLAP_MODES.join(', ')}`);
      }
      const parent = kl.parentTokenLayer ?? null;
      if (kl.name !== undefined && parent && layers.has(parent) && !seen.has(parent)) {
        say(kat, 'a token layer is listed after its parent');
      }
      if (kl.name !== undefined && parent && !layers.has(parent) && plan.project.name) {
        say(kat, `its parent ${parent} is not a token layer of this text layer listed before it`);
      }
      seen.add(kl.id);
      layers.set(kl.id, { kind: 'token', textLayer: tl.id });
      tokenLayerParent.set(kl.id, parent);
      list(`${kat}.spanLayers`, kl.spanLayers).forEach((sl, si) => {
        const sat = `${kat}.spanLayers[${si}]`;
        if (!keys(sat, sl, KEYS.spanLayer)) return;
        if (sl.name !== undefined) mint(sat, sl.id);
        else refId(sat, sl.id, 'layer id');
        configOnMade(sat, sl);
        layers.set(sl.id, { kind: 'span', tokenLayer: kl.id });
        list(`${sat}.relationLayers`, sl.relationLayers).forEach((rl, ri) => {
          const rat = `${sat}.relationLayers[${ri}]`;
          if (!keys(rat, rl, KEYS.relationLayer)) return;
          if (rl.name !== undefined) mint(rat, rl.id);
          else refId(rat, rl.id, 'layer id');
          configOnMade(rat, rl);
          layers.set(rl.id, { kind: 'relation', spanLayer: sl.id });
        });
      });
    });
  });

  list('project.textLayers', project.textLayers).forEach((tl, ti) => {
    if (!isMap(tl) || tl.tokenLayerOrder === undefined) return;
    const at = `project.textLayers[${ti}].tokenLayerOrder`;
    if (tl.name === undefined) say(at, 'is for a text layer the plan makes');
    const listed = (tl.tokenLayers || []).map((kl) => kl?.id);
    const order = list(at, tl.tokenLayerOrder);
    if (
      order.length !== listed.length ||
      new Set(order).size !== order.length ||
      order.some((id) => !listed.includes(id))
    ) {
      say(at, 'lists each token layer of this text layer once');
    }
  });

  // Vocabularies.
  const items = new Map(); // item id -> vocab id
  list('project.vocabs', project.vocabs).forEach((v, vi) => {
    const at = `project.vocabs[${vi}]`;
    if (!keys(at, v, KEYS.vocab)) return;
    if (v.link !== undefined) {
      if (v.link !== true) say(at, 'link is true or absent');
      const extra = Object.keys(v).filter(
        (k) => !['id', 'link', 'items', 'setConfig', 'expected'].includes(k),
      );
      if (extra.length) {
        say(
          at,
          `a borrowed vocabulary takes its id, entries to add and setConfig cells (has ${extra.join(', ')})`,
        );
      }
    }
    if (v.link !== undefined && v.name !== undefined)
      say(at, 'a vocabulary is made (name) or borrowed (link), not both');
    if (v.name !== undefined && v.link === undefined) {
      mint(at, v.id);
      if (typeof v.name !== 'string' || !v.name.trim())
        say(at, 'a vocabulary made here has a name');
      if (v.expected !== undefined) say(at, 'expected is for a vocabulary that exists');
    } else refId(at, v.id, 'vocabulary id');
    configOnMade(at, v);
    if (v.expected !== undefined && !(isMap(v.expected) && 'timeModified' in v.expected)) {
      say(`${at}.expected`, 'is {timeModified}, as a read of the vocabulary gave it');
    }
    list(`${at}.items`, v.items).forEach((it, ii) => {
      const iat = `${at}.items[${ii}]`;
      if (!keys(iat, it, KEYS.item)) return;
      mint(iat, it.id);
      items.set(it.id, v.id);
      if (typeof it.form !== 'string') say(iat, 'an entry has a form, a string');
      if (it.metadata !== undefined && !isMap(it.metadata))
        say(`${iat}.metadata`, 'is not an object');
    });
    list(`${at}.setItemMetadata`, v.setItemMetadata).forEach((u, ui) => {
      const uat = `${at}.setItemMetadata[${ui}]`;
      if (!keys(uat, u, KEYS.setItemMetadata)) return;
      refId(uat, u.id, 'entry id');
      if (!isMap(u.metadata)) say(`${uat}.metadata`, 'is an object of the keys to set');
    });
    list(`${at}.comments`, v.comments).forEach((c, ci) => {
      const cat = `${at}.comments[${ci}]`;
      if (!comment(cat, c)) return;
      if (c.entityType !== 'vocab-item')
        say(cat, "a vocabulary's comments are about its entries (vocab-item)");
      else if (v.name !== undefined && items.get(c.entityId) !== v.id) {
        say(cat, `${c.entityId} is not an entry of this vocabulary`);
      }
    });
  });
  function comment(at, c) {
    if (!keys(at, c, KEYS.comment)) return false;
    mint(at, c.id);
    refId(at, c.entityId, 'entityId');
    if (typeof c.body !== 'string') say(at, 'a comment has a body, a string');
    return true;
  }

  list('project.guidelines', project.guidelines).forEach((g, gi) => {
    const at = `project.guidelines[${gi}]`;
    if (!keys(at, g, KEYS.guideline)) return;
    mint(at, g.id);
    if (typeof g.title !== 'string' || !g.title.trim()) say(at, 'a guideline has a title');
  });

  list('deletedDocuments', plan.deletedDocuments).forEach((id, i) =>
    refId(`deletedDocuments[${i}]`, id, 'document id'),
  );

  // Documents.
  const newProject = project.name !== undefined;
  list('documents', plan.documents).forEach((d, di) => {
    const at = `documents[${di}]`;
    if (!keys(at, d, KEYS.document)) return;
    mint(at, d.id);
    if (typeof d.name !== 'string') say(at, 'a document has a name, a string');
    const own = {
      document: new Set([d.id]),
      text: new Set(),
      token: new Set(),
      span: new Set(),
      relation: new Set(),
    };
    const layerOf = (id, kind, lat) => {
      const l = layers.get(id);
      if (l && l.kind !== kind) say(lat, `${id} is a ${l.kind} layer, not a ${kind} layer`);
      else if (!l && newProject) say(lat, `${id} is not a ${kind} layer of the plan's project`);
    };
    list(`${at}.textLayers`, d.textLayers).forEach((tl, ti) => {
      const tat = `${at}.textLayers[${ti}]`;
      if (!keys(tat, tl, KEYS.docTextLayer)) return;
      layerOf(tl.id, 'text', tat);
      if (tl.text !== undefined && keys(`${tat}.text`, tl.text, KEYS.text)) {
        mint(`${tat}.text`, tl.text.id);
        own.text.add(tl.text.id);
        if (typeof tl.text.body !== 'string') say(`${tat}.text`, 'a text has a body, a string');
      }
      const listed = new Set();
      list(`${tat}.tokenLayers`, tl.tokenLayers).forEach((kl, ki) => {
        const kat = `${tat}.tokenLayers[${ki}]`;
        if (!keys(kat, kl, KEYS.docTokenLayer)) return;
        layerOf(kl.id, 'token', kat);
        const parent = tokenLayerParent.get(kl.id);
        if (parent && (tl.tokenLayers || []).some((x, xi) => x?.id === parent && xi > ki)) {
          say(kat, "a token layer's tokens are listed after its parent layer's");
        }
        listed.add(kl.id);
        if (list(`${kat}.tokens`, kl.tokens).length && tl.text === undefined) {
          say(kat, 'tokens need the text of their text layer in the same document');
        }
        (kl.tokens || []).forEach((tok, i) => {
          const tokat = `${kat}.tokens[${i}]`;
          if (!keys(tokat, tok, KEYS.token)) return;
          mint(tokat, tok.id);
          own.token.add(tok.id);
          if (!Number.isInteger(tok.begin) || !Number.isInteger(tok.end)) {
            say(tokat, 'begin and end are whole numbers (code points)');
          }
        });
        list(`${kat}.spanLayers`, kl.spanLayers).forEach((sl, si) => {
          const sat = `${kat}.spanLayers[${si}]`;
          if (!keys(sat, sl, KEYS.docSpanLayer)) return;
          layerOf(sl.id, 'span', sat);
          const spansHere = new Set();
          list(`${sat}.spans`, sl.spans).forEach((sp, i) => {
            const spat = `${sat}.spans[${i}]`;
            if (!keys(spat, sp, KEYS.span)) return;
            mint(spat, sp.id);
            own.span.add(sp.id);
            spansHere.add(sp.id);
            const toks = list(`${spat}.tokens`, sp.tokens);
            if (!toks.length) say(spat, 'a span is on at least one token');
            for (const t of toks) {
              if (!own.token.has(t))
                say(spat, `token ${t} is not one this document lists before it`);
            }
          });
          list(`${sat}.relationLayers`, sl.relationLayers).forEach((rl, ri) => {
            const rat = `${sat}.relationLayers[${ri}]`;
            if (!keys(rat, rl, KEYS.docRelationLayer)) return;
            layerOf(rl.id, 'relation', rat);
            list(`${rat}.relations`, rl.relations).forEach((r, i) => {
              const relat = `${rat}.relations[${i}]`;
              if (!keys(relat, r, KEYS.relation)) return;
              mint(relat, r.id);
              own.relation.add(r.id);
              for (const end of ['source', 'target']) {
                if (!spansHere.has(r[end]))
                  say(relat, `${end} ${r[end]} is not a span of this span layer in this document`);
              }
            });
          });
        });
      });
    });
    list(`${at}.vocabLinks`, d.vocabLinks).forEach((l, i) => {
      const lat = `${at}.vocabLinks[${i}]`;
      if (!keys(lat, l, KEYS.link)) return;
      mint(lat, l.id);
      refId(lat, l.vocabItem, 'vocabItem');
      const toks = list(`${lat}.tokens`, l.tokens);
      if (!toks.length) say(lat, 'a link is on at least one token');
      for (const t of toks)
        if (!own.token.has(t)) say(lat, `token ${t} is not one of this document's`);
    });
    list(`${at}.comments`, d.comments).forEach((c, i) => {
      const cat = `${at}.comments[${i}]`;
      if (!comment(cat, c)) return;
      if (!DOCUMENT_ENTITIES.includes(c.entityType)) {
        say(cat, `a document's comments are about one of ${DOCUMENT_ENTITIES.join(', ')}`);
      } else if (!own[c.entityType].has(c.entityId)) {
        say(cat, `${c.entityType} ${c.entityId} is not this document or one of its rows`);
      }
    });
  });
  return problems;
}

/** Throw when `plan` is not well formed, naming the first problems. For tests. */
export function assertPlan(plan) {
  const problems = checkPlan(plan);
  if (problems.length) {
    const shown = problems.slice(0, 10).map((p) => `${p.at || '(plan)'}: ${p.error}`);
    throw new Error(
      `The plan is not well formed (${problems.length}):\n${shown.join('\n')}${problems.length > 10 ? '\n…' : ''}`,
    );
  }
}
