import { describe, it, expect } from 'vitest';
import { resolveInitialSelection } from './serviceDefaults.js';

// The order a picker starts in: the person's own choice, the project's
// default, a service that asks to be chosen where neither is set, the app's
// built-in, then the first online service.

const svc = (serviceId, extras = {}, online = true) => ({ serviceId, online, extras });
const PREFERRED = svc('trained', { preferWhenNoDefault: true });
const PLAIN = svc('alpha');

describe('resolveInitialSelection', () => {
  it('starts on a service that prefers to be chosen, over the first online one', () => {
    expect(resolveInitialSelection({ services: [PLAIN, PREFERRED] })).toBe('service:trained');
  });

  it('starts on it over the built-in', () => {
    expect(resolveInitialSelection({ services: [PLAIN, PREFERRED], builtins: ['rules'] })).toBe(
      'service:trained',
    );
  });

  it('with builtinsLast, starts on the first online service over the built-in', () => {
    const built = { builtins: ['rules'], builtinsLast: true };
    expect(resolveInitialSelection({ services: [PLAIN], ...built })).toBe('service:alpha');
    expect(resolveInitialSelection({ services: [svc('gone', {}, false)], ...built })).toBe(
      'builtin:rules',
    );
    expect(resolveInitialSelection({ services: [PLAIN], cached: 'builtin:rules', ...built })).toBe(
      'builtin:rules',
    );
  });

  it('keeps the project default over it', () => {
    expect(
      resolveInitialSelection({
        services: [PLAIN, PREFERRED],
        projectDefault: { service: { serviceId: 'alpha' } },
      }),
    ).toBe('service:alpha');
    expect(
      resolveInitialSelection({
        services: [PREFERRED],
        builtins: ['rules'],
        projectDefault: { service: { builtin: 'rules' } },
      }),
    ).toBe('builtin:rules');
  });

  it('keeps the remembered choice over it', () => {
    expect(resolveInitialSelection({ services: [PLAIN, PREFERRED], cached: 'service:alpha' })).toBe(
      'service:alpha',
    );
  });

  it('passes over it when it is offline, and when the project default is offline takes it', () => {
    const offline = svc('trained', { preferWhenNoDefault: true }, false);
    expect(resolveInitialSelection({ services: [PLAIN, offline], builtins: ['rules'] })).toBe(
      'builtin:rules',
    );
    expect(
      resolveInitialSelection({
        services: [svc('gone', {}, false), PLAIN, PREFERRED],
        projectDefault: { service: { serviceId: 'gone' } },
      }),
    ).toBe('service:trained');
  });

  it('reads only a declared true, and takes the first of two', () => {
    expect(
      resolveInitialSelection({ services: [PLAIN, svc('b', { preferWhenNoDefault: 'yes' })] }),
    ).toBe('service:alpha');
    expect(
      resolveInitialSelection({
        services: [PLAIN, svc('b', { preferWhenNoDefault: true }), PREFERRED],
      }),
    ).toBe('service:b');
  });

  it('is unchanged where no service asks', () => {
    expect(resolveInitialSelection({ services: [PLAIN], builtins: ['rules'] })).toBe(
      'builtin:rules',
    );
    expect(resolveInitialSelection({ services: [PLAIN] })).toBe('service:alpha');
    expect(resolveInitialSelection({})).toBe(null);
  });
});
