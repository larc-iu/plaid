import { beforeEach, describe, it, expect, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { renderComponent } from '../test/renderComponent.jsx';
import { documentViewSearch, historyChangesHref, useHistoryParam } from './useHistoryParam.js';

// The view of a History entry (`?historyView=changes`) is set from a click on
// the entry on screen. The router commits a pick's address in a transition, so
// that click can come while the address still names the entry before, or none
// (FLK2-1): the view written then must name the entry on screen.

const seen = {};

const Probe = ({ selectedId }) => {
  const param = useHistoryParam({ selectedId, ready: true, open: vi.fn() });
  seen.setView = param.setView;
  seen.select = param.select;
  seen.search = useLocation().search;
  return null;
};

const mount = (at, selectedId) =>
  renderComponent(
    <MemoryRouter initialEntries={[at]}>
      <Probe selectedId={selectedId} />
    </MemoryRouter>,
  );

beforeEach(() => localStorage.clear());

describe('useHistoryParam select', () => {
  it('names the view last chosen, and only that', async () => {
    const m = await mount('/d?history=e1&historyView=changes', 'e1');
    await m.step(() => seen.select('e2'));
    expect(seen.search).toBe('?history=e2');
    await m.step(() => seen.setView('changes'));
    await m.step(() => seen.select('e3'));
    expect(seen.search).toBe('?history=e3&historyView=changes');
    await m.step(() => seen.select(null));
    expect(seen.search).toBe('');
    await m.unmount();
  });
});

describe('useHistoryParam setView', () => {
  it('names the entry on screen when the address still names the one before', async () => {
    const m = await mount('/d?tab=analyze&history=e1', 'e2');
    await m.step(() => seen.setView('changes'));
    expect(seen.search).toBe('?tab=analyze&history=e2&historyView=changes');
    await m.unmount();
  });

  it('names the entry on screen when the address names none yet', async () => {
    const m = await mount('/d?tab=analyze', 'e2');
    await m.step(() => seen.setView('changes'));
    expect(seen.search).toBe('?tab=analyze&history=e2&historyView=changes');
    await m.unmount();
  });

  it('back to the document as of it keeps the entry and drops the view', async () => {
    const m = await mount('/d?tab=analyze&history=e2&historyView=changes', 'e2');
    await m.step(() => seen.setView('document'));
    expect(seen.search).toBe('?tab=analyze&history=e2');
    await m.unmount();
  });
});

describe('links into History', () => {
  it('opens an entry on what it changed', () => {
    expect(historyChangesHref('/projects/p/documents/d', 'g 1')).toBe(
      '/projects/p/documents/d?history=g+1&historyView=changes',
    );
  });

  it('shows the document as of an entry by naming no view', () => {
    expect(documentViewSearch('?tab=analyze&history=e2&historyView=changes')).toBe(
      '?tab=analyze&history=e2',
    );
  });
});
