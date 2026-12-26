import PlaidClient, { ROLES, cpSlice } from '@larc-iu/plaid-client';
import { expect, readToken, CORE } from './fixtures.js';
import { createScratchProject, roleOf } from './fixtureProject.js';
import { wavBytes } from './bugbash/harness.mjs';
import { mediaFingerprint } from '../src/domain/media/mediaFingerprint.js';

// A throwaway project with one document: `body` as its baseline, `segments`
// (`{ text, b, e, speaker? }`, each text found in the body in turn) as its
// timed segments, a silent WAV of `seconds`, and `proposals` (`{ b, e,
// speaker?, channel? }`) kept as speech detection's. `wav`, the bytes of a
// recording, stands in for the silent one, or `recording`, a File of any kind. Answers the ids and a client.
// Delete with `client.projects.delete(projectId)`.
export async function mediaProject({
  name,
  body = '',
  segments = [],
  seconds = 30,
  proposals = null,
  wav = null,
  recording = null,
}) {
  const client = new PlaidClient(CORE, readToken().token);
  const { projectId, documentId } = await createScratchProject({
    name: `${name} ${Date.now()}`,
    docName: name,
    body,
  });
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const align = tl.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT);
  let from = 0;
  for (const s of segments) {
    const at = body.indexOf(s.text, from);
    if (at < 0) throw new Error(`no "${s.text}" in the body`);
    from = at + s.text.length;
    await client.tokens.create(align.id, tl.text.id, at, at + s.text.length, undefined, {
      timeBegin: s.b,
      timeEnd: s.e,
      ...(s.speaker ? { speaker: s.speaker } : {}),
    });
  }
  await client.documents.uploadMedia(
    documentId,
    recording ?? new File([wav ?? wavBytes(seconds)], `${name}.wav`, { type: 'audio/wav' }),
  );
  if (proposals) {
    const media = await fetch(`${CORE}/api/v1/documents/${documentId}/media`, {
      headers: { Authorization: `Bearer ${readToken().token}` },
    });
    expect(media.ok).toBe(true);
    const before = (await client.documents.get(documentId)).metadata || {};
    const speakers = proposals.map((p) => p.speaker ?? null);
    const channels = proposals.map((p) => (Number.isInteger(p.channel) ? p.channel : null));
    await client.documents.setMetadata(documentId, {
      ...before,
      speechDetection: {
        media: await mediaFingerprint(await media.blob()),
        method: 'builtin:silero',
        regions: proposals.flatMap((p) => [p.b, p.e]),
        ...(speakers.some((s) => s) ? { speakers } : {}),
        ...(channels.some((c) => c !== null) ? { channels } : {}),
        dismissed: [],
      },
    });
  }
  return { client, projectId, documentId };
}

// The segments as the server has them, `[text, timeBegin, timeEnd, speaker]`,
// by time then speaker.
export async function storedSegments(client, documentId) {
  const raw = await client.documents.get(documentId, true);
  const tl = raw.textLayers.find((l) => roleOf(l) === ROLES.BASELINE);
  const layer = tl.tokenLayers.find((l) => roleOf(l) === ROLES.TIME_ALIGNMENT);
  return (layer?.tokens || [])
    .map((tok) => [
      cpSlice(tl.text.body, tok.begin, tok.end),
      // Read mid-way through a clear, a token may have no times yet.
      tok.metadata?.timeBegin ?? null,
      tok.metadata?.timeEnd ?? null,
      tok.metadata?.speaker ?? null,
    ])
    .sort((a, b) => a[1] - b[1] || a[2] - b[2] || String(a[3]).localeCompare(String(b[3])));
}

// The timeline's x of a time and a y inside its track (`lane` of `lanes`).
export async function timelineAt(page) {
  const track = page.locator('[data-timeline="track"]');
  const box = await track.boundingBox();
  const pps = Number(
    (
      await page
        .getByText(/\d+px\/s/)
        .first()
        .textContent()
    ).match(/\d+/)[0],
  );
  const scroll = await page.evaluate(
    () => document.querySelector('[data-timeline="track"]').parentElement.scrollLeft,
  );
  return {
    pps,
    box,
    xAt: (s) => box.x + s * pps - scroll,
    yIn: (lane = 0, lanes = 1) => box.y + ((lane + 0.5) * box.height) / lanes,
  };
}

export const openMedia = async (page, projectId, documentId) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=media`);
  await expect(page.locator('[data-timeline="track"]')).toBeVisible({ timeout: 20000 });
};
