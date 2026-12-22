import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { ConfirmProvider } from '@ui/components/shared/ConfirmProvider.jsx';

// A name typed into a step's Add box and not added went with the step, with
// nothing said until the last card of Confirmation (T1 M4). Leaving the step
// asks first.

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'me@x.org' },
    client: { vocabLayers: { list: async () => [] }, projects: { list: async () => [] } },
  }),
}));

const { ProjectSetup } = await import('./ProjectSetup.jsx');

const button = (root, text) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === text);

const typeInto = (el, value) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('a name typed and not added in the project setup', () => {
  it('is asked about before its step is left, in every step with an Add box', async () => {
    const view = await renderComponent(
      <MemoryRouter>
        <ConfirmProvider>
          <ProjectSetup />
        </ConfirmProvider>
      </MemoryRouter>,
    );
    const heading = () => view.container.querySelector('h2').textContent;
    const next = () => view.step(() => button(view.container, 'Next').click());
    const box = (holder) => view.container.querySelector(`input[placeholder="${holder}"]`);
    const dialog = () => document.querySelector('[role=alertdialog]');
    await view.step(() => typeInto(view.container.querySelector('input'), 'Suna'));
    await next();
    for (const [step, holder] of [
      ['Document metadata', 'Enter custom field name'],
      ['Orthographies', null],
      ['Fields', 'Enter field name'],
      ['Vocabulary', 'Enter vocabulary name'],
    ]) {
      await view.step(() => {});
      expect(heading()).toBe(step);
      const input = holder ? box(holder) : [...view.container.querySelectorAll('input')].at(-1);
      await view.step(() => typeInto(input, 'Suna words'));
      await next();
      expect(dialog()?.textContent, step).toContain('The name you have typed is not saved.');
      await view.step(() => button(dialog(), 'Cancel').click());
      expect(heading()).toBe(step);
      expect(input.value).toBe('Suna words');
      await next();
      await view.step(() => button(dialog(), 'Leave').click());
      await view.step(() => new Promise((r) => setTimeout(r, 20)));
    }
    expect(heading()).toBe('Confirmation');
    await view.unmount();
  });
});
