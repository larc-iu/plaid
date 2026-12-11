import { describe, it, expect, vi } from 'vitest';
import { createRunSlot } from './runSlot.js';

// A run that holds no write lock shows on the banner through the run slot:
// one run at a time, its progress as the lock's is, and Stop saying so at once.

describe('createRunSlot', () => {
  it('shows one run at a time, and nothing once it has ended', () => {
    const slot = createRunSlot();
    const heard = vi.fn();
    slot.subscribe(heard);
    const run = slot.show('Detect speech');
    expect(slot.get()).toMatchObject({
      label: 'Detect speech',
      steps: ['Detect speech'],
      stepIndex: 0,
      percent: null,
      message: '',
      cancel: null,
    });
    expect(slot.show('Detect speech')).toBe(null);
    run.end();
    expect(slot.get()).toBe(null);
    expect(heard).toHaveBeenCalledTimes(2);
    // Ended twice, or reported after the end: the slot stays empty.
    run.end();
    run.report({ percent: 50 });
    expect(slot.get()).toBe(null);
    expect(slot.show('Detect speech')).not.toBe(null);
  });

  it('takes progress as the lock does: unknown is null, and the last message stays', () => {
    const slot = createRunSlot();
    const run = slot.show('Detect speech', { steps: ['Ana', 'Ben'] });
    run.report({ message: 'Detecting speech…' });
    run.report({ percent: 40 });
    expect(slot.get()).toMatchObject({ percent: 40, message: 'Detecting speech…' });
    run.report({ percent: Number.NaN });
    expect(slot.get().percent).toBe(null);
    // A new step starts with its fraction unknown, under its own name.
    run.step(1);
    expect(slot.get()).toMatchObject({ stepIndex: 1, percent: null, message: '' });
    run.onProgress({ percent: 10, message: 'Ben' });
    expect(slot.get()).toMatchObject({ percent: 10, message: 'Ben' });
  });

  it('says Stopping… as soon as Stop is pressed, and asks the run to stop', () => {
    const slot = createRunSlot();
    const onCancel = vi.fn();
    slot.show('Detect speech', { onCancel });
    slot.get().cancel();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(slot.get()).toMatchObject({ percent: null, message: 'Stopping…' });
  });
});
