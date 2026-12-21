import { describe, it, expect } from 'vitest';
import { renderComponent } from '../../test/renderComponent.jsx';
import { ConfirmProvider, useConfirm } from './ConfirmProvider.jsx';

const got = {};
const Grab = () => {
  got.confirm = useConfirm();
  return null;
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('a confirm given a signal', () => {
  it('closes as a cancel when the signal aborts, such as when the screen that asked is gone', async () => {
    const view = await renderComponent(
      <ConfirmProvider>
        <Grab />
      </ConfirmProvider>,
    );
    const ctl = new AbortController();
    let answer;
    await view.step(async () => {
      got.confirm({ title: 'Leave?', signal: ctl.signal }).then((ok) => {
        answer = ok;
      });
      await settle();
    });
    expect(document.body.textContent).toContain('Leave?');
    await view.step(async () => {
      ctl.abort();
      await settle();
    });
    expect(answer).toBe(false);
    expect(document.body.textContent).not.toContain('Leave?');
    await view.unmount();
  });

  it('leaves a later question open when an earlier one’s signal aborts', async () => {
    const view = await renderComponent(
      <ConfirmProvider>
        <Grab />
      </ConfirmProvider>,
    );
    const ctl = new AbortController();
    await view.step(async () => {
      got.confirm({ title: 'First?', signal: ctl.signal });
      got.confirm({ title: 'Second?' });
      await settle();
    });
    await view.step(async () => {
      ctl.abort();
      await settle();
    });
    expect(document.body.textContent).toContain('Second?');
    await view.unmount();
  });
});
