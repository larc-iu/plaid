import { useEffect, useMemo, useState } from 'react';
import { t } from '@ui/lib/i18n.js';
import { useParams } from 'react-router-dom';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { useManagedProject } from '@ui/hooks/useManagedProject.js';
import { expectStored, isConfigConflict } from '@ui/domain/configCells.js';
import { getUmrLayerInfo, readIlgConfig, UMR_NAMESPACE } from '../../utils/umrLayerUtils.js';
import {
  HEADERS,
  layerGone,
  proposeIlg,
  resolveIlg,
  sameScope,
  sortIlg,
} from '../../domain/ilg.js';
import { notifySuccess, notifyError } from '../../utils/feedback.jsx';
import { Button } from '@ui/components/ui/button';
import { Input } from '@ui/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@ui/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ui/components/ui/select';

const STORED = 'stored';

// The UMR settings section: which of the project's layers feed which gloss
// line under the words and in an exported file, in what order. A line's
// source is the morpheme layer, one of the substrate's annotation layers
// (IGT's fields), or the lines an import stored that nothing else covers.
export const UmrSettings = () => {
  const { projectId } = useParams();
  const { getClient } = useAuth();
  const { project, fetchProject } = useManagedProject(projectId);
  const layerInfo = useMemo(() => getUmrLayerInfo(project), [project]);
  const [rows, setRows] = useState([]);
  // The rows as last read, so Save is offered only for a change.
  const [seeded, setSeeded] = useState([]);
  const [saving, setSaving] = useState(false);

  // Seed from the lines the canvas and the export draw, the stored mapping,
  // and re-seed on reload. A project with none shows no rows: Propose lines
  // offers a start.
  useEffect(() => {
    if (!project) return;
    const resolved = resolveIlg(readIlgConfig(project));
    setRows(resolved);
    setSeeded(resolved);
  }, [project]);

  const sources = useMemo(() => {
    const out = [];
    if (layerInfo.morphemeTokenLayer) {
      out.push({ value: 'morphemes', label: layerInfo.morphemeTokenLayer.name });
    }
    layerInfo.glossLayers.forEach((g) => {
      out.push({
        value: `layer:${g.layer.id}`,
        label: t('{name} · {scope}', { name: g.layer.name, scope: g.scope }),
      });
    });
    out.push({ value: STORED, label: t('Lines an import stored') });
    // A line whose layer is gone (an archive import or a restore made the
    // layers afresh) draws nothing until it is given a layer here.
    // Numbered when there are several, so they read apart in the select.
    const gone = [
      ...new Set(rows.filter((r) => layerGone(r, layerInfo)).map((r) => r.source)),
    ].filter((source) => !out.some((s) => s.value === source));
    gone.forEach((source, i) => {
      out.push({
        value: source,
        label:
          gone.length > 1
            ? t('Layer no longer in the project ({n})', { n: i + 1 })
            : t('Layer no longer in the project'),
      });
    });
    return out;
  }, [layerInfo, rows]);

  // A row's source sets the scope of its header: without a header, or given
  // a source of another scope, it takes the first header of that scope as a
  // start.
  const scopeOf = (source) =>
    source === 'morphemes'
      ? 'morpheme'
      : layerInfo.glossLayers.find((g) => `layer:${g.layer.id}` === source)?.scope;
  const headed = (row, sourceChanged) => {
    if (row.source === STORED) return row;
    const scope = scopeOf(row.source);
    const header = HEADERS.find((h) => h.key === row.header);
    if (header && (!sourceChanged || !scope || header.scope === scope)) return row;
    return { ...row, header: (HEADERS.find((h) => h.scope === scope) || HEADERS[3]).key };
  };
  // The rows stay in order of scope, as every
  // reader keeps them (ilg.js), so a row given a header of another scope
  // moves to its lines (H19-2).
  const update = (i, patch) =>
    setRows((r) =>
      sortIlg(r.map((row, k) => (k === i ? headed({ ...row, ...patch }, 'source' in patch) : row))),
    );
  const incomplete = rows.some((r) => r.source !== STORED && !r.header);
  const changed = JSON.stringify(rows) !== JSON.stringify(seeded);
  // Only among the lines of one scope: past another, Save would put it back.
  const canMove = (i, d) => i + d >= 0 && i + d < rows.length && sameScope(rows[i], rows[i + d]);
  const move = (i, d) =>
    setRows((r) => {
      const j = i + d;
      if (j < 0 || j >= r.length || !sameScope(r[i], r[j])) return r;
      const next = [...r];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  const remove = (i) => setRows((r) => r.filter((_, k) => k !== i));
  const add = () =>
    setRows((r) =>
      sortIlg([
        ...r,
        headed({ header: null, lang: 'und', source: sources[0]?.value || STORED }, true),
      ]),
    );

  const save = async () => {
    setSaving(true);
    try {
      const clean = rows
        .filter((r) => r.source)
        .map((r) =>
          r.source === STORED
            ? { header: null, lang: null, source: STORED }
            : {
                header: r.header,
                lang: HEADERS.find((h) => h.key === r.header)?.lang ? r.lang || 'und' : null,
                source: r.source,
              },
        );
      await getClient().projects.setConfig(
        projectId,
        UMR_NAMESPACE,
        'ilg',
        clean,
        undefined,
        expectStored(project, UMR_NAMESPACE, 'ilg'),
      );
      await fetchProject();
      notifySuccess(t('Gloss lines saved'));
    } catch (err) {
      console.error('Failed to save the gloss lines:', err);
      notifyError(err, t('Failed to save the gloss lines'));
      // Someone else saved since: show what is stored now.
      if (isConfigConflict(err)) fetchProject();
    } finally {
      setSaving(false);
    }
  };

  const propose = () => setRows(proposeIlg(layerInfo));

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('Gloss lines')}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          {t(
            'The lines under each sentence and in an exported .umr file, in this order. Index and Words are always written.',
          )}
        </p>
        <div className="flex flex-col gap-2">
          {rows.map((row, i) => {
            const header = HEADERS.find((h) => h.key === row.header);
            const stored = row.source === STORED;
            return (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <Select
                  value={row.source}
                  onValueChange={(v) => update(i, { source: v })}
                  disabled={saving}
                >
                  <SelectTrigger className="w-[260px]" aria-label={t('Source')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {sources.map((s) => (
                      <SelectItem key={s.value} value={s.value}>
                        {s.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {stored ? (
                  // As wide as a header and a language, so the row's buttons
                  // line up with the other rows'.
                  <span className="w-[288px] whitespace-nowrap text-sm text-muted-foreground">
                    {t('Written as stored')}
                  </span>
                ) : (
                  <>
                    <Select
                      value={row.header || ''}
                      onValueChange={(v) => update(i, { header: v })}
                      disabled={saving}
                    >
                      <SelectTrigger className="w-[200px]" aria-label={t('Header')}>
                        <SelectValue placeholder={t('Header')} />
                      </SelectTrigger>
                      <SelectContent>
                        {HEADERS.map((h) => (
                          <SelectItem key={h.key} value={h.key}>
                            {h.header}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input
                      value={header?.lang ? row.lang || '' : ''}
                      onChange={(e) => update(i, { lang: e.target.value.trim() })}
                      placeholder="lang" // i18n-ignore: a language code, as typed
                      aria-label={t('Language code')}
                      className="w-20"
                      disabled={saving || !header?.lang}
                    />
                  </>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t('Move up')}
                  onClick={() => move(i, -1)}
                  disabled={!canMove(i, -1)}
                >
                  <ArrowUp className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t('Move down')}
                  onClick={() => move(i, 1)}
                  disabled={!canMove(i, 1)}
                >
                  <ArrowDown className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t('Remove')}
                  onClick={() => remove(i)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={add} disabled={saving}>
            <Plus className="h-4 w-4" /> {t('Add line')}
          </Button>
          <Button type="button" variant="outline" onClick={propose} disabled={saving}>
            {t('Propose lines')}
          </Button>
          <Button type="button" onClick={save} disabled={saving || incomplete || !changed}>
            {saving ? t('Saving…') : t('Save')}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
};
