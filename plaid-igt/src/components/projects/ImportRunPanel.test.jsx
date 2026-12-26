import { describe, it, expect, vi } from 'vitest';
import { renderComponent, byText, texts } from '@ui/test/renderComponent.jsx';
import { ImportRunPanel, ProjectNameField } from './ImportPanels.jsx';

// The four project-import wizards read four different files and share this.
// Each used to draw its own, and they drifted: one clamped the progress bar
// and three did not, so a run whose phase reported past its share of the bar
// drew a fill wider than the track.

const bar = (container) => container.querySelector('[role="progressbar"]');
const width = (container) => bar(container).firstElementChild.style.width;

describe('ImportRunPanel', () => {
  it('draws the bar and the step while a run goes', async () => {
    const { container, unmount } = await renderComponent(
      <ImportRunPanel stage="running" progress={{ label: 'Creating words', pct: 42.6 }} />,
    );
    expect(width(container)).toBe('42.6%');
    expect(byText(container, 'p', 'Creating words')).not.toBeNull();
    await unmount();
  });

  it('never draws a fill wider than the track, or narrower than nothing', async () => {
    for (const [pct, expected] of [
      [140, '100%'],
      [-5, '0%'],
    ]) {
      const { container, unmount } = await renderComponent(
        <ImportRunPanel stage="running" progress={{ label: 'x', pct }} />,
      );
      expect(width(container)).toBe(expected);
      await unmount();
    }
  });

  it('says a run is starting before a phase has reported, its bar pulsing', async () => {
    const { container, unmount } = await renderComponent(
      <ImportRunPanel stage="running" progress={null} />,
    );
    expect(byText(container, 'p', 'Starting…')).not.toBeNull();
    expect(bar(container).hasAttribute('aria-valuenow')).toBe(false);
    expect(bar(container).firstElementChild.className).toContain('animate-pulse');
    await unmount();
  });

  it('pulses where it stands during a wait that tells nothing, and not while bytes go up', async () => {
    const show = async (progress) => {
      const view = await renderComponent(<ImportRunPanel stage="running" progress={progress} />);
      const seen = [width(view.container), bar(view.container).className.includes('animate-pulse')];
      const { textContent } = view.container;
      await view.unmount();
      return [...seen, textContent];
    };
    expect(await show({ label: 'Saving', pct: 50, busy: true })).toEqual([
      '50%',
      true,
      'Saving0:00',
    ]);
    expect(
      await show({ label: 'Uploading', detail: '5.0 MB of 20 MB', pct: 25, busy: false }),
    ).toEqual(['25%', false, 'Uploading5.0 MB of 20 MB0:00']);
  });

  it('ticks while the run says nothing', async () => {
    vi.useFakeTimers();
    const { container, step, unmount } = await renderComponent(
      <ImportRunPanel stage="running" progress={{ label: 'Saving', pct: null, busy: true }} />,
    );
    await step(async () => vi.advanceTimersByTime(65_000));
    expect(container.textContent).toContain('1:05');
    await unmount();
    vi.useRealTimers();
  });

  it('says Stopping… once Stop is pressed, and takes no second press', async () => {
    const { container, unmount } = await renderComponent(
      <ImportRunPanel
        stage="running"
        progress={{ label: 'x', pct: 1 }}
        onStop={() => {}}
        stopping
      />,
    );
    expect(byText(container, 'button', 'Stopping…').disabled).toBe(true);
    await unmount();
  });

  it('offers Stop only while the run goes', async () => {
    const onStop = vi.fn();
    const { container, step, unmount } = await renderComponent(
      <ImportRunPanel stage="running" progress={{ label: 'x', pct: 1 }} onStop={onStop} />,
    );
    await step(() => byText(container, 'button', 'Stop').click());
    expect(onStop).toHaveBeenCalled();
    await unmount();

    const done = await renderComponent(<ImportRunPanel stage="review" onStop={onStop} />);
    expect(byText(done.container, 'button', 'Stop')).toBeNull();
    await done.unmount();
  });

  it('reports a failure with what failed, and a stop as a stop', async () => {
    const failed = await renderComponent(
      <ImportRunPanel stage="review" runError="The server said 500" />,
    );
    expect(byText(failed.container, 'p', 'Failed to import')).not.toBeNull();
    expect(texts(failed.container, 'p')).toContain('The server said 500');
    expect(failed.container.textContent).not.toContain('Retry');
    await failed.unmount();

    const stopped = await renderComponent(
      <ImportRunPanel stage="review" runError="Import cancelled" stopped />,
    );
    expect(byText(stopped.container, 'p', 'Import stopped')).not.toBeNull();
    expect(texts(stopped.container, 'p')).not.toContain('Import cancelled');
    await stopped.unmount();
  });

  // Which of the two it was is the run's to say. Deciding it from the error's
  // wording titled a failure whose message happened to carry the word
  // "cancel" -- a server's, or a future client's -- as something the person
  // had asked for, and suppressed the only account of it.
  it('reports a failure that says "cancelled" as a failure, and says what it was', async () => {
    const { container, unmount } = await renderComponent(
      <ImportRunPanel
        stage="review"
        runError="The server could not cancel the pending write: 503"
        stopped={false}
      />,
    );
    expect(byText(container, 'p', 'Failed to import')).not.toBeNull();
    expect(texts(container, 'p')).toContain('The server could not cancel the pending write: 503');
    await unmount();
  });

  it('keeps the error off the screen while the run is going again', async () => {
    const { container, unmount } = await renderComponent(
      <ImportRunPanel stage="running" runError="The server said 500" progress={{ pct: 3 }} />,
    );
    expect(byText(container, 'p', 'Failed to import')).toBeNull();
    await unmount();
  });
});

describe('ProjectNameField', () => {
  it('names the box so the label reaches it', async () => {
    const { container, unmount } = await renderComponent(
      <ProjectNameField id="x-project-name" value="Qusar" onChange={() => {}} />,
    );
    const label = byText(container, 'label', 'Project name');
    expect(label.getAttribute('for')).toBe('x-project-name');
    expect(container.querySelector('#x-project-name').value).toBe('Qusar');
    await unmount();
  });
});
