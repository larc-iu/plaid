import { describe, it, expect } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';
import { SubtitleOptions } from './SubtitleOptions.jsx';

const LAYERS = { sentFields: ['Translation'] };

// The Speaker switch, the first of the two.
const speakerOn = async (format, options) => {
  const view = await renderComponent(
    <SubtitleOptions format={format} options={options} layers={LAYERS} onChange={() => {}} />,
  );
  return all(view.container, '[role="switch"]')[0].getAttribute('aria-checked') === 'true';
};

describe('SubtitleOptions', () => {
  it('shows the format default where the speaker is unset: off for SubRip, on for WebVTT', async () => {
    expect(await speakerOn('srt', {})).toBe(false);
    expect(await speakerOn('vtt', {})).toBe(true);
  });

  it('shows the speaker a preset stores', async () => {
    expect(await speakerOn('srt', { speaker: true })).toBe(true);
    expect(await speakerOn('vtt', { speaker: false })).toBe(false);
  });
});
