import { describe, expect, it } from 'vitest';
import { memCore, StandInGap } from './memCore.js';
import { SCENARIOS } from '../../test/scenarios.js';

// What core enforces, as the scenarios say core does it (the parity run
// checks each expectation against a private core every night).
describe('the stand-in enforces what core enforces', () => {
  for (const scenario of SCENARIOS) {
    it(scenario.name, async () => {
      const core = memCore();
      expect(await scenario.run(core.client)).toEqual(scenario.expect);
      expect(core.gaps).toEqual([]);
    });
  }
});

describe('the stand-in answers nothing it does not model', () => {
  it('throws on a route it has no handler for, and records it', async () => {
    const core = memCore();
    const { id } = await core.client.projects.create('P');
    await expect(core.client.projects.deletion(id)).rejects.toThrow(StandInGap);
    expect(core.gaps).toEqual([expect.stringMatching(/no route for GET .*\/deletion/)]);
  });

  it('throws on a body key it does not read', async () => {
    const core = memCore();
    const { id } = await core.client.projects.create('P');
    const { id: text } = await core.client.textLayers.create(id, 'Text');
    // `tokenizeLayer` is a texts.create option the stand-in does not model.
    const doc = (await core.client.documents.create(id, 'D')).id;
    await expect(
      core.client.texts.create(text, doc, 'ab', undefined, undefined, { tokenizeLayer: text }),
    ).rejects.toThrow(/body keys not modelled: tokenize-layer/);
  });

  it('throws on a query parameter it does not read', async () => {
    const core = memCore();
    const { id } = await core.client.projects.create('P');
    const doc = (await core.client.documents.create(id, 'D')).id;
    await expect(core.client.documents.get(doc, true, '2026-01-01T00:00:00Z')).rejects.toThrow(
      /query parameters not modelled: as-of/,
    );
  });

  it('records a gap the app code caught and went on past', async () => {
    const core = memCore();
    const { id } = await core.client.projects.create('P');
    await core.client.projects.deletion(id).catch(() => {});
    expect(core.gaps).toHaveLength(1);
  });

  it('refuses a recording whose type it cannot tell from its bytes', async () => {
    const core = memCore();
    const { id } = await core.client.projects.create('P');
    const doc = (await core.client.documents.create(id, 'D')).id;
    await expect(
      core.client.documents.uploadMedia(doc, new File([new Uint8Array(64)], 'talk.xyz')),
    ).rejects.toThrow(/media type of talk.xyz is not modelled/);
  });
});

describe('a refused write leaves nothing behind', () => {
  it('rolls back every operation of a refused batch', async () => {
    const core = memCore();
    const { id } = await core.client.projects.create('P');
    await expect(
      core.client.batched((b) => {
        b.documents.create(id, 'kept?');
        b.documents.create(id, 'KEPT?');
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect(await core.client.projects.listDocuments(id)).toEqual([]);
  });

  it('rolls back a single request refused part way', async () => {
    const core = memCore();
    const { id } = await core.client.projects.create('P');
    const v = (await core.client.vocabLayers.create(id, 'V')).id;
    await expect(
      core.client.vocabItems.bulkCreate([
        { vocabLayerId: v, form: 'a' },
        { vocabLayerId: '01a00000-0000-7000-8000-000000000000', form: 'b' },
      ]),
    ).rejects.toMatchObject({ status: 400 });
    expect((await core.client.vocabLayers.get(v, true)).items).toEqual([]);
  });
});

describe('recordings', () => {
  const wavHeader = (coding) => {
    const b = new Uint8Array(64);
    b.set(
      [...'RIFF'].map((c) => c.charCodeAt(0)),
      0,
    );
    b.set(
      [...'WAVEfmt '].map((c) => c.charCodeAt(0)),
      8,
    );
    b[20] = coding;
    b[34] = 16;
    return b;
  };

  it('serves a recording back with the type core gives it', async () => {
    const core = memCore();
    const { id } = await core.client.projects.create('P');
    const doc = (await core.client.documents.create(id, 'D')).id;
    await core.client.documents.uploadMedia(doc, new File([wavHeader(1)], 'talk.bin'));
    const blob = await core.client.documents.getMedia(doc);
    expect(blob.type).toBe('audio/wav');
    expect((await core.client.documents.get(doc)).mediaUrl).toMatch(/\/media\?v=/);
  });

  it('refuses a WAV no browser plays, as core does', async () => {
    const core = memCore();
    const { id } = await core.client.projects.create('P');
    const doc = (await core.client.documents.create(id, 'D')).id;
    await expect(
      core.client.documents.uploadMedia(doc, new File([wavHeader(0x11)], 'adpcm.wav')),
    ).rejects.toMatchObject({ status: 415 });
  });
});
