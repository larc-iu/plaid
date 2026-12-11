// The run dialog: its two close buttons, and a run that can fail to start.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useState } from 'react';
import { renderComponent } from '../../test/renderComponent.jsx';
import { ServiceRunDialog } from './ServiceRunDialog.jsx';

vi.mock('../../lib/notify.js', () => ({ notifyError: vi.fn() }));
const { notifyError } = await import('../../lib/notify.js');

const dialog = () => document.body.querySelector('[role="dialog"]');
const button = (label) =>
  [...(dialog()?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === label);

// A launch the test answers when it likes.
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

// The dialog with its open state, as a caller holds it.
const Host = ({ onLaunch, error = null }) => {
  const [open, setOpen] = useState(true);
  return (
    <ServiceRunDialog
      open={open}
      onOpenChange={setOpen}
      title="Speech detection"
      runLabel="Detect"
      onLaunch={onLaunch}
      error={error}
    />
  );
};

beforeEach(() => notifyError.mockReset());

describe('ServiceRunDialog', () => {
  it('names its two close buttons apart', async () => {
    const view = await renderComponent(
      <ServiceRunDialog
        open
        onOpenChange={() => {}}
        title="Tokenize"
        runLabel="Tokenize"
        onRun={() => {}}
      />,
    );
    const names = [...document.body.querySelectorAll('[role=dialog] button')]
      .map((b) => b.textContent.trim())
      .filter((t) => t.startsWith('Close'));
    expect(names.sort()).toEqual(['Close', 'Close Tokenize']);
    await view.unmount();
  });

  it('turns its verb while the run starts, and closes once it has', async () => {
    const launch = deferred();
    const view = await renderComponent(<Host onLaunch={() => launch.promise} />);
    await view.step(() => button('Detect').click());
    expect(dialog()).not.toBe(null);
    expect(button('Detect').disabled).toBe(true);
    expect(button('Detect').querySelector('svg.animate-spin')).not.toBe(null);
    await view.step(async () => {
      launch.resolve(null);
      await launch.promise;
    });
    expect(dialog()).toBe(null);
    expect(notifyError).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('stays open and says why when the run did not start, and starts again clean', async () => {
    let launch = deferred();
    const view = await renderComponent(<Host onLaunch={() => launch.promise} />);
    await view.step(() => button('Detect').click());
    await view.step(async () => {
      launch.resolve('Detector is not running on this project.');
      await launch.promise;
    });
    expect(dialog()).not.toBe(null);
    expect(dialog().querySelector('[role="alert"]').textContent).toBe(
      'Detector is not running on this project.',
    );
    expect(button('Detect').disabled).toBe(false);
    expect(notifyError).not.toHaveBeenCalled();

    // Pressed again: the reason goes while it tries.
    launch = deferred();
    await view.step(() => button('Detect').click());
    expect(dialog().querySelector('[role="alert"]')).toBe(null);
    await view.step(async () => {
      launch.resolve(null);
      await launch.promise;
    });
    expect(dialog()).toBe(null);
    await view.unmount();
  });

  it('says when it is closed while its launch waits, and not when it closes on a start', async () => {
    let launch = deferred();
    const onCloseWhileStarting = vi.fn();
    const Watching = () => {
      const [open, setOpen] = useState(true);
      return (
        <ServiceRunDialog
          open={open}
          onOpenChange={setOpen}
          title="Transcribe"
          runLabel="Transcribe"
          onLaunch={() => launch.promise}
          onCloseWhileStarting={onCloseWhileStarting}
        />
      );
    };
    const view = await renderComponent(<Watching />);
    await view.step(() => button('Transcribe').click());
    await view.step(() => button('Close').click());
    expect(onCloseWhileStarting).toHaveBeenCalledTimes(1);
    await view.unmount();

    launch = deferred();
    onCloseWhileStarting.mockClear();
    const again = await renderComponent(<Watching />);
    await again.step(() => button('Transcribe').click());
    await again.step(async () => {
      launch.resolve(null);
      await launch.promise;
    });
    expect(dialog()).toBe(null);
    expect(onCloseWhileStarting).not.toHaveBeenCalled();
    await again.unmount();
  });

  it('offers its secondary action only once the launch has answered', async () => {
    const launch = deferred();
    const discard = vi.fn();
    const Discarding = () => {
      const [open, setOpen] = useState(true);
      return (
        <ServiceRunDialog
          open={open}
          onOpenChange={setOpen}
          title="Speech detection"
          runLabel="Detect"
          onLaunch={() => launch.promise}
          secondary={{ label: 'Discard', onClick: discard }}
        />
      );
    };
    const view = await renderComponent(<Discarding />);
    expect(button('Discard').disabled).toBe(false);
    await view.step(() => button('Detect').click());
    expect(button('Discard').disabled).toBe(true);
    await view.step(async () => {
      launch.resolve('Detector is not running on this project.');
      await launch.promise;
    });
    expect(button('Discard').disabled).toBe(false);
    await view.unmount();
  });

  it('says why in a toast when it was closed before the run failed to start', async () => {
    const launch = deferred();
    const view = await renderComponent(<Host onLaunch={() => launch.promise} />);
    await view.step(() => button('Detect').click());
    await view.step(() => button('Close').click());
    expect(dialog()).toBe(null);
    await view.step(async () => {
      launch.resolve('The model did not load.');
      await launch.promise;
    });
    expect(notifyError).toHaveBeenCalledWith('The model did not load.', 'Speech detection');
    await view.unmount();
  });
});
