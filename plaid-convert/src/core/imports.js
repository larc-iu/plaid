// The stand-in's `POST /imports`: a body, as the clients send it (kebab-case
// keys), turned into the requests core's own route compiles it into
// (plaid-core/.../rest_api/v1/imports.clj, `compile-import`), in the same
// order and the same chunks, so the stand-in writes it through its own small
// routes in one transaction and a document's version moves as core's does.
//
// It is here only while the converter reads the native archive by writing
// it into the stand-in: once the converter reads a plan with vocabularies,
// links, comments and guidelines directly (plaid-convert/src/planReads.js),
// this goes with the stand-in. It decides no rule: each part meets the
// stand-in's small route for it, and the end of the transaction its rules.

const CHUNK = 500;

const seg = (x) => encodeURIComponent(String(x));
const op = (method, path, body) => (body === undefined ? { method, path } : { method, path, body });
const withMetadata = (m, metadata) =>
  metadata && Object.keys(metadata).length ? { ...m, metadata } : m;
const chunks = (rows, whole) => {
  if (!rows.length) return [];
  if (whole) return [rows];
  const out = [];
  for (let i = 0; i < rows.length; i += CHUNK) out.push(rows.slice(i, i + CHUNK));
  return out;
};

function configOps(kind, id, config) {
  const out = [];
  for (const [ns, cells] of Object.entries(config || {})) {
    for (const [k, v] of Object.entries(cells || {})) {
      if (v !== null && v !== undefined) {
        out.push(op('PUT', `/api/v1/${kind}/${seg(id)}/config/${seg(ns)}/${seg(k)}`, v));
      }
    }
  }
  return out;
}

const setConfigOps = (kind, id, cells) =>
  (cells || []).map((c) =>
    op(
      'PUT',
      `/api/v1/${kind}/${seg(id)}/config/${seg(c.namespace)}/${seg(c.key)}?if-unchanged=true`,
      { expected: c.expected ?? null, value: c.value },
    ),
  );

const constraintOps = (kind, id, constraints) =>
  Object.entries(constraints || {}).map(([ns, rules]) =>
    op('PUT', `/api/v1/${kind}/${seg(id)}/constraints/${seg(ns)}`, {
      constraints: rules,
      expected: null,
    }),
  );

function layerOps(kind, layer, createBody, children = []) {
  return [
    ...(layer.name !== undefined
      ? [op('POST', `/api/v1/${kind}`, { id: layer.id, name: layer.name, ...createBody })]
      : []),
    ...configOps(kind, layer.id, layer.config),
    ...setConfigOps(kind, layer.id, layer['set-config']),
    ...constraintOps(kind, layer.id, layer.constraints),
    ...children,
  ];
}

// The shifts that move token layers made in the order `ids` into the order
// `wanted`, as core's route sends them.
function shiftOps(ids, wanted) {
  const current = [...ids];
  const out = [];
  wanted.forEach((id, i) => {
    for (let j = current.indexOf(id); j > i; j -= 1) {
      out.push(op('POST', `/api/v1/token-layers/${seg(id)}/shift`, { direction: 'up' }));
      [current[j - 1], current[j]] = [current[j], current[j - 1]];
    }
  });
  return out;
}

function projectOps(project) {
  return [
    ...(project.name !== undefined
      ? [op('POST', '/api/v1/projects', { id: project.id, name: project.name })]
      : []),
    ...configOps('projects', project.id, project.config),
    ...setConfigOps('projects', project.id, project['set-config']),
    ...(project['text-layers'] || []).flatMap((tl) =>
      layerOps(
        'text-layers',
        tl,
        { 'project-id': project.id },
        (tl['token-layers'] || [])
          .flatMap((kl) =>
            layerOps(
              'token-layers',
              kl,
              {
                'text-layer-id': tl.id,
                ...(kl['overlap-mode'] ? { 'overlap-mode': kl['overlap-mode'] } : {}),
                ...(kl['parent-token-layer']
                  ? { 'parent-token-layer-id': kl['parent-token-layer'] }
                  : {}),
              },
              (kl['span-layers'] || []).flatMap((sl) =>
                layerOps(
                  'span-layers',
                  sl,
                  { 'token-layer-id': kl.id },
                  (sl['relation-layers'] || []).flatMap((rl) =>
                    layerOps('relation-layers', rl, { 'span-layer-id': sl.id }),
                  ),
                ),
              ),
            ),
          )
          .concat(
            tl['token-layer-order']?.length
              ? shiftOps(
                  (tl['token-layers'] || []).map((kl) => kl.id),
                  tl['token-layer-order'],
                )
              : [],
          ),
      ),
    ),
  ];
}

const commentOps = (comments) =>
  (comments || []).map((c) =>
    op('POST', '/api/v1/comments', {
      id: c.id,
      'entity-type': c['entity-type'],
      'entity-id': c['entity-id'],
      body: c.body,
      ...('anchor-label' in c ? { 'anchor-label': c['anchor-label'] } : {}),
    }),
  );

function vocabOps(projectId, vocabs) {
  return (vocabs || []).flatMap((v) => [
    ...(v.name !== undefined
      ? [op('POST', '/api/v1/vocab-layers', { id: v.id, name: v.name, 'project-id': projectId })]
      : []),
    ...(v.link ? [op('POST', `/api/v1/projects/${seg(projectId)}/vocabs/${seg(v.id)}`)] : []),
    ...configOps('vocab-layers', v.id, v.config),
    ...setConfigOps('vocab-layers', v.id, v['set-config']),
    ...chunks(
      (v.items || []).map((it) =>
        withMetadata({ id: it.id, 'vocab-layer-id': v.id, form: it.form }, it.metadata),
      ),
      false,
    ).map((part) => op('POST', '/api/v1/vocab-items/bulk', part)),
    ...chunks(v['set-item-metadata'] || [], false).map((part) =>
      op(
        'PATCH',
        '/api/v1/vocab-items/bulk',
        part.map((u) => ({
          id: u.id,
          metadata: Object.entries(u.metadata).map(([k, value]) => ({
            op: 'set',
            path: [k],
            value,
          })),
        })),
      ),
    ),
    ...commentOps(v.comments),
  ]);
}

function documentOps(projectId, d, partitioning) {
  const out = [
    op('POST', '/api/v1/documents', {
      ...withMetadata({ id: d.id, 'project-id': projectId, name: d.name }, d.metadata),
      ...(d['free-name'] ? { 'free-name': true } : {}),
    }),
  ];
  for (const tl of d['text-layers'] || []) {
    const text = tl.text;
    if (text) {
      out.push(
        op('POST', '/api/v1/texts', {
          ...withMetadata(
            { id: text.id, 'text-layer-id': tl.id, 'document-id': d.id, body: text.body },
            text.metadata,
          ),
          ...(text['token-edges']?.length ? { 'token-edges': text['token-edges'] } : {}),
        }),
      );
    }
    for (const kl of tl['token-layers'] || []) {
      const tokens = (kl.tokens || []).map((t) => ({
        ...withMetadata(
          { id: t.id, 'token-layer-id': kl.id, text: text?.id, begin: t.begin, end: t.end },
          t.metadata,
        ),
        ...(t.precedence != null ? { precedence: t.precedence } : {}),
      }));
      for (const part of chunks(tokens, partitioning(kl.id))) {
        out.push(op('POST', '/api/v1/tokens/bulk', part));
      }
      for (const sl of kl['span-layers'] || []) {
        const spans = (sl.spans || []).map((s) => ({
          ...withMetadata({ id: s.id, 'span-layer-id': sl.id, tokens: s.tokens }, s.metadata),
          ...('value' in s ? { value: s.value } : {}),
        }));
        for (const part of chunks(spans, false)) out.push(op('POST', '/api/v1/spans/bulk', part));
        for (const rl of sl['relation-layers'] || []) {
          const relations = (rl.relations || []).map((r) => ({
            ...withMetadata(
              { id: r.id, 'relation-layer-id': rl.id, source: r.source, target: r.target },
              r.metadata,
            ),
            ...('value' in r ? { value: r.value } : {}),
          }));
          for (const part of chunks(relations, false)) {
            out.push(op('POST', '/api/v1/relations/bulk', part));
          }
        }
      }
    }
  }
  const links = (d['vocab-links'] || []).map((l) =>
    withMetadata({ id: l.id, 'vocab-item': l['vocab-item'], tokens: l.tokens }, l.metadata),
  );
  for (const part of chunks(links, false)) out.push(op('POST', '/api/v1/vocab-links/bulk', part));
  out.push(...commentOps(d.comments));
  return out;
}

/**
 * The requests that write `body` (an import as sent, kebab-case), in core's
 * order: the project and its layers, its vocabularies with their entries,
 * values and comments, its guidelines, the documents it deletes, then each
 * document. `partitioning(id)` says whether a token layer partitions its
 * text, whose tokens go in one request.
 */
export function compileImport(body, partitioning) {
  const project = body.project;
  return [
    ...projectOps(project),
    ...vocabOps(project.id, project.vocabs),
    ...(project.guidelines || []).map((g) =>
      op('POST', `/api/v1/projects/${seg(project.id)}/guidelines`, {
        id: g.id,
        title: g.title,
        ...('body' in g ? { body: g.body } : {}),
        ...('pinned' in g ? { pinned: g.pinned } : {}),
      }),
    ),
    ...(body['deleted-documents'] || []).map((id) => op('DELETE', `/api/v1/documents/${seg(id)}`)),
    ...(body.documents || []).flatMap((d) => documentOps(project.id, d, partitioning)),
  ];
}
