// The Files step: what was chosen, and what each file becomes.
//
// One row per annotation file, each a new document, with its recording
// nested under it. A recording no file names comes last, since it goes
// nowhere.

import { useState } from 'react';
import { AudioLines, FileText, Film, Plus, X } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Progress } from '@ui/components/ui/progress';
import { formatBytes } from '@/utils/formatBytes';
import { listOf, t } from '@ui/lib/i18n.js';
import { conversionNeed, conversionNote, estimateMp3Bytes } from '@/domain/media/transcodeToMp3';
import { FALLBACK_RATE, SMALL_RATE, mixBytes, mixRate } from '@/domain/media/mixdown';
import { headerPropertiesOf, mixesTracks } from '@/import/elan/buildDocuments';
import { ElanSection } from './ElanSection.jsx';

// A corpus is hundreds of files, and the first screenful says what the rest say.
const LIST_LIMIT = 12;

/** Seconds as the review shows an offset: up to milliseconds, no trailing zeros. */
const seconds = (s) => s.toFixed(3).replace(/\.?0+$/, '');

/** What a recording will become, once its duration is known. */
const convertedBytes = (seconds) =>
  Number.isFinite(seconds) && seconds > 0 ? estimateMp3Bytes(seconds) : null;

const TONES = {
  warn: 'text-warning-foreground',
  error: 'text-destructive',
  muted: 'text-muted-foreground',
};

// `icon` is a component; the alias is a statement rather than a destructuring
// rename because ESLint 9 misses a renamed parameter used only in JSX.
const Row = ({ icon, name, children, nested = false, onRemove }) => {
  const Icon = icon;
  return (
    <li className={`flex items-baseline gap-2 py-1 ${nested ? 'ps-6' : ''}`}>
      <Icon className="h-3.5 w-3.5 shrink-0 self-center text-muted-foreground" />
      <span className="min-w-0 shrink truncate text-sm">{name}</span>
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-end gap-x-3 text-xs">
        {children}
      </span>
      {onRemove ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-5 w-5 shrink-0 self-center"
          aria-label={t('Remove {name}', { name })}
          onClick={onRemove}
        >
          <X className="h-3 w-3" />
        </Button>
      ) : (
        <span className="h-5 w-5 shrink-0" />
      )}
    </li>
  );
};

/**
 * @param files       parsed .eaf objects (readEaf output)
 * @param mediaFiles  the recordings picked alongside them
 * @param media       matchMediaFiles output for the two
 * @param durations   Map<File, seconds|null>
 * @param maxBytes    the server's media limit, or null when it has not said
 * @param documents   what the mapping builds, one per .eaf, or null until it can
 * @param recordMediaName  whether each recording's file name goes in a Media
 *                    file metadata field, and onRecordMediaName to change it
 * @param keepProperties  whether the files' HEADER properties become document
 *                    fields, and onKeepProperties to change it
 * @param sampleRates Map<File, Hz|null>, for the size a mix comes to
 * @param mixQuality  'full' or 'small', the quality of a mix of several
 *                    recordings on one document, and onMixQuality to change it
 * @param plain       no numbered heading: the files and Add files only (the
 *                    ELAN wizard's step, which has its own title)
 */
export const ElanFiles = ({
  step = 1,
  files,
  mediaFiles,
  media,
  durations,
  maxBytes = null,
  editable = true,
  converting = null,
  documents = null,
  onAddFiles = null,
  onRemoveEaf = null,
  onRemoveMedia = null,
  onConvert = null,
  onStopConverting = null,
  recordMediaName = true,
  onRecordMediaName = null,
  keepProperties = true,
  onKeepProperties = null,
  sampleRates = null,
  mixQuality = 'full',
  onMixQuality = null,
  plain = false,
}) => {
  const [showAll, setShowAll] = useState(false);
  if (!files?.length && !mediaFiles?.length) return null;

  const docOf = new Map((documents || []).map((d) => [d.id, d]));
  // Every recording some file takes, alone or as one of several.
  const matched = new Set([
    ...media.byFile.values(),
    ...[...(media.tracks?.values() ?? [])].flatMap((ts) => ts.map((tr) => tr.file).filter(Boolean)),
  ]);
  const unmatched = (mediaFiles || []).filter((f) => !matched.has(f));
  // Chosen for a file whose recordings are not mixed, and not its recording.
  const chosenOf = (eaf) => (media.tracks?.get(eaf.fileName) ?? []).filter((tr) => tr.file);
  const notUsed = new Set(
    (files || []).flatMap((eaf) =>
      mixesTracks(chosenOf(eaf))
        ? []
        : chosenOf(eaf)
            .map((tr) => tr.file)
            .filter((f) => f !== media.byFile.get(eaf.fileName)),
    ),
  );

  // The documents whose several recordings are mixed into one, with the size
  // each mix comes to once every recording's length is known.
  const mixes = (documents || [])
    .filter((d) => d.mediaTracks?.length >= 2)
    .map((d) => {
      const tracks = d.mediaTracks.map((tr) => ({
        seconds: durations.get(tr.file),
        sampleRate: sampleRates?.get(tr.file) ?? FALLBACK_RATE,
        offset: tr.offset,
      }));
      const known = tracks.every((tr) => Number.isFinite(tr.seconds));
      return {
        doc: d,
        bytes: known ? { full: mixBytes(tracks, 'full'), small: mixBytes(tracks, 'small') } : null,
        rate: mixRate(tracks, 'full'),
      };
    });
  const mixTotal = (q) =>
    mixes.length && mixes.every((m) => m.bytes) ? mixes.reduce((n, m) => n + m.bytes[q], 0) : null;
  const overLimit = mixes.filter(
    (m) => maxBytes != null && m.bytes && m.bytes[mixQuality] > maxBytes,
  );

  // A recording that goes up as itself, for a file that mixes none: one only
  // mixed never goes up, the mix does.
  const alone = new Set(
    (files || [])
      .filter((eaf) => !mixesTracks(chosenOf(eaf)))
      .map((eaf) => media.byFile.get(eaf.fileName)),
  );
  const needOf = (file) => conversionNeed(file.size, maxBytes);
  const toConvert = (mediaFiles || []).filter((f) => alone.has(f) && needOf(f));
  const required = toConvert.filter((f) => needOf(f) === 'required');
  const anyVideo = toConvert.some((f) => f.type?.startsWith('video/'));
  // A total only means anything once every duration is known.
  const sizes = toConvert.map((f) => convertedBytes(durations.get(f)));
  const totalConverted =
    sizes.length && sizes.every(Boolean) ? sizes.reduce((a, b) => a + b, 0) : null;

  const eafs = files || [];
  const listed = showAll ? eafs : eafs.slice(0, LIST_LIMIT);
  // The header properties the files give values, each a document field.
  const properties = headerPropertiesOf(eafs);
  // The Media file field is a choice wherever a file names a recording, as
  // the field is written then, chosen with it or not.
  const namesRecording = eafs.some((f) => f.media?.length);

  // `at` tells apart two recordings of one name (from two folders).
  const recordingRow = (eaf, file, track = null, at = 0) => {
    const unused = notUsed.has(file);
    const need = !track && !unused && needOf(file);
    const smaller = convertedBytes(durations.get(file));
    return (
      <Row
        key={`media:${at}:${file.name}`}
        nested
        icon={need ? AudioLines : Film}
        name={file.name}
        onRemove={editable && onRemoveMedia ? () => onRemoveMedia(file) : null}
      >
        <span className={TONES.muted}>
          {formatBytes(file.size, { against: need === 'required' ? maxBytes : null })}
        </span>
        {track?.speaker && <span className={TONES.muted}>{track.speaker}</span>}
        {/* Found by the annotation file's own name, not a name it gives. */}
        {!track && media.byOwnName?.has(eaf.fileName) && (
          <span className={TONES.muted}>{t('matched by file name')}</span>
        )}
        {track && track.offset !== 0 && (
          <span className={TONES.muted}>
            {track.offset < 0
              ? t('first {s} s skipped', { s: seconds(-track.offset) })
              : t('from {s} s', { s: seconds(track.offset) })}
          </span>
        )}
        {unused && <span className={TONES.muted}>{t('not used')}</span>}
        {need && (
          <span className={need === 'required' ? TONES.error : TONES.muted}>
            {smaller
              ? t('becomes an MP3 of {size}', { size: formatBytes(smaller) })
              : t('becomes an MP3')}
          </span>
        )}
      </Row>
    );
  };

  // A recording the file names and nobody chose, said the same way whether
  // or not other recordings were chosen, so that it never looks attached.
  const missingRow = (eaf, name, at = 0) => (
    <Row key={`missing:${at}:${name}`} nested icon={Film} name={name}>
      <span className={TONES.muted}>{t('recording not added')}</span>
    </Row>
  );

  const Section = plain ? PlainSection : ElanSection;
  return (
    <Section
      step={step}
      title={t('Files')}
      note={
        mediaFiles?.length
          ? t(
              '{n, plural, one {# annotation file} other {# annotation files}}, {recordings, plural, one {# recording} other {# recordings}}. One document per annotation file.',
              { n: eafs.length, recordings: mediaFiles.length },
            )
          : t(
              '{n, plural, one {# annotation file} other {# annotation files}}. One document per annotation file.',
              { n: eafs.length },
            )
      }
      aside={
        editable &&
        onAddFiles && (
          <Button type="button" variant="outline" size="sm" onClick={onAddFiles}>
            <Plus className="h-4 w-4" /> {t('Add files')}
          </Button>
        )
      }
    >
      <ul className="flex flex-col divide-y rounded-md border px-3">
        {listed.map((eaf) => {
          const doc = docOf.get(eaf.fileName);
          const recording = media.byFile.get(eaf.fileName);
          const named = eaf.media?.[0]?.relativeUrl || eaf.media?.[0]?.url || '';
          // Several recordings named by one file: a row each, chosen or not.
          const tracks = media.tracks?.get(eaf.fileName) ?? [];
          const several = tracks.length >= 2 ? tracks : null;
          const mixing = mixesTracks(chosenOf(eaf));
          const mixed = doc?.mediaTracks ?? null;
          return (
            <li key={`eaf:${eaf.fileName}`} className="py-0.5">
              <ul className="flex flex-col">
                <Row
                  icon={FileText}
                  name={eaf.fileName}
                  onRemove={editable && onRemoveEaf ? () => onRemoveEaf(eaf.fileName) : null}
                >
                  {/* The file's own count, whatever becomes of it. */}
                  <span className={TONES.muted}>
                    {t('{n, plural, one {# tier} other {# tiers}}', { n: eaf.tiers.length })}
                  </span>
                  {!recording && named && !several && (
                    <span className={TONES.muted}>{t('recording not added')}</span>
                  )}
                  {mixed && (
                    <span className={TONES.muted}>
                      {t('{n, plural, one {# recording} other {# recordings, mixed into one}}', {
                        n: mixed.length,
                      })}
                    </span>
                  )}
                </Row>
                {several
                  ? several.map((tr, at) =>
                      !tr.file
                        ? missingRow(eaf, tr.name, at)
                        : mixing
                          ? recordingRow(
                              eaf,
                              tr.file,
                              mixed?.find((m) => m.file === tr.file) ?? { offset: 0, speaker: '' },
                              at,
                            )
                          : recordingRow(eaf, tr.file, null, at),
                    )
                  : recording && recordingRow(eaf, recording)}
              </ul>
            </li>
          );
        })}
        {unmatched.map((file, at) => (
          <li key={`media:${at}:${file.name}`} className="py-0.5">
            <ul className="flex flex-col">
              <Row
                icon={Film}
                name={file.name}
                onRemove={editable && onRemoveMedia ? () => onRemoveMedia(file) : null}
              >
                <span className={TONES.muted}>{formatBytes(file.size)}</span>
                <span className={TONES.warn}>{t('no annotation file names this recording')}</span>
              </Row>
            </ul>
          </li>
        ))}
      </ul>
      {eafs.length > LIST_LIMIT && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className="self-start text-xs text-muted-foreground hover:text-foreground hover:underline"
        >
          {showAll
            ? t('Show the first {n}', { n: LIST_LIMIT })
            : t('Show all {n}', { n: eafs.length })}
        </button>
      )}

      {mixes.length > 0 && (
        <div className="flex flex-col gap-2 text-xs">
          <div role="radiogroup" aria-label={t('Mix quality')} className="flex flex-col gap-1">
            {[
              [
                'full',
                t('Full quality ({khz} kHz)', {
                  khz: Math.round(Math.max(...mixes.map((m) => m.rate)) / 100) / 10,
                }),
              ],
              ['small', t('Smaller ({khz} kHz)', { khz: SMALL_RATE / 1000 })],
            ].map(([value, label]) => (
              <label key={value} className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="mix-quality"
                  value={value}
                  disabled={!editable}
                  checked={mixQuality === value}
                  onChange={() => onMixQuality?.(value)}
                />
                <span>{label}</span>
                {mixTotal(value) != null && (
                  <span className={TONES.muted}>
                    ·{' '}
                    {mixes.length > 1
                      ? t('{size} in all', {
                          size: formatBytes(mixTotal(value), { against: maxBytes }),
                        })
                      : formatBytes(mixTotal(value), { against: maxBytes })}
                  </span>
                )}
              </label>
            ))}
          </div>
          {overLimit.length > 0 && (
            <p className="font-medium text-destructive">
              {t('Largest file this server accepts: {size}.', { size: formatBytes(maxBytes) })}{' '}
              {overLimit.length === 1
                ? t('The mix for {name} is {size}.', {
                    name: overLimit[0].doc.name,
                    size: formatBytes(overLimit[0].bytes[mixQuality], { against: maxBytes }),
                  })
                : t('{n} mixes are larger.', { n: overLimit.length })}
            </p>
          )}
        </div>
      )}

      {namesRecording && onRecordMediaName && (
        <label className="flex cursor-pointer items-center gap-2 text-xs">
          <input
            type="checkbox"
            disabled={!editable}
            checked={recordMediaName}
            onChange={(e) => onRecordMediaName(e.target.checked)}
          />
          {t('Keep each recording’s file name in a Media file field')}
        </label>
      )}

      {properties.length > 0 && onKeepProperties && (
        <label className="flex cursor-pointer items-start gap-2 text-xs">
          <input
            type="checkbox"
            className="mt-0.5"
            disabled={!editable}
            checked={keepProperties}
            onChange={(e) => onKeepProperties(e.target.checked)}
          />
          {t('Keep the files’ header properties as document fields: {names}', {
            names: listOf(properties),
          })}
        </label>
      )}

      {converting ? (
        <div className="flex flex-col gap-1" aria-live="polite">
          <Progress value={converting.fraction * 100} label={t('Conversion progress')} />
          <div className="flex items-center gap-2">
            <p className="text-xs text-muted-foreground">
              {converting.stopping
                ? t('Stopping.')
                : converting.total > 1
                  ? t('Converting {name} ({i} of {total}).', {
                      name: converting.name,
                      i: converting.index + 1,
                      total: converting.total,
                    })
                  : t('Converting {name}.', { name: converting.name })}
            </p>
            {onStopConverting && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="ml-auto"
                onClick={onStopConverting}
                disabled={converting.stopping}
              >
                {t('Stop')}
              </Button>
            )}
          </div>
        </div>
      ) : (
        toConvert.length > 0 && (
          <div className="flex flex-col gap-2">
            <p className="text-xs">
              {required.length > 0 ? (
                <span className="font-medium text-destructive">
                  {t(
                    '{n, plural, one {# recording is over the upload limit of {size}.} other {# recordings are over the upload limit of {size}.}}',
                    {
                      size: formatBytes(maxBytes, {
                        against: Math.min(...required.map((f) => f.size)),
                      }),
                      n: required.length,
                    },
                  )}{' '}
                </span>
              ) : null}
              <span className="text-muted-foreground">
                {conversionNote({ bytes: totalConverted, video: anyVideo })}
              </span>
            </p>
            {editable && onConvert && (
              <div>
                <Button
                  type="button"
                  variant={required.length ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => onConvert(toConvert)}
                >
                  <AudioLines className="h-4 w-4" />{' '}
                  {toConvert.length === 1
                    ? totalConverted
                      ? t('Convert to MP3 ({size})', { size: formatBytes(totalConverted) })
                      : t('Convert to MP3')
                    : totalConverted
                      ? t('Convert {n} to MP3 (about {size})', {
                          n: toConvert.length,
                          size: formatBytes(totalConverted),
                        })
                      : t('Convert {n} to MP3', { n: toConvert.length })}
                </Button>
              </div>
            )}
          </div>
        )
      )}
    </Section>
  );
};

// The files with Add files under them, and nothing else of a heading.
const PlainSection = ({ aside, children }) => (
  <div className="flex flex-col gap-3">
    {children}
    {aside && <div>{aside}</div>}
  </div>
);
