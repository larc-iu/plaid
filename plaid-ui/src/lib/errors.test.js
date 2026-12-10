import { describe, it, expect } from 'vitest';
import { humanizeError } from './errors.js';

const lockedBy = (id) =>
  Object.assign(new Error('Document is locked'), {
    status: 423,
    responseData: { error: 'Document is locked', 'user-id': id },
  });

describe('humanizeError', () => {
  it('words a lock the signed-in account holds as its own other tab', () => {
    localStorage.setItem('userId', 'a@b.com');
    try {
      expect(humanizeError(lockedBy('a@b.com'))).toBe(
        'This document is being edited in another tab of yours. Try again in a moment.',
      );
      expect(humanizeError(lockedBy('b@x.com'))).toMatch(/by b@x\.com/);
    } finally {
      localStorage.removeItem('userId');
    }
    expect(humanizeError(lockedBy('a@b.com'))).toMatch(/by a@b\.com/);
  });
});
