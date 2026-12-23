import { describe, it, expect } from 'vitest';
import { inviteNumbers } from './invites.js';

describe('inviteNumbers', () => {
  // ui-shared-r3#5, core-users-services-r3#2: 1e2 uses made a link for 1, and
  // 400 days reached the server.
  it('reads each number whole, as typed', () => {
    expect(inviteNumbers('1e2', '14')).toEqual({ maxUses: 100, ttlDays: 14 });
    expect(inviteNumbers('250', '365')).toEqual({ maxUses: 250, ttlDays: 365 });
  });

  it.each([
    ['2.5', '14'],
    ['0', '14'],
    ['', '14'],
    ['x', '14'],
  ])('refuses %s uses', (uses, days) => {
    expect(inviteNumbers(uses, days).problem).toContain('Number of uses');
  });

  it.each(['0', '', '1.5', '366', '400'])('refuses an expiry of "%s" days', (days) => {
    expect(inviteNumbers('1', days).problem).toContain('Expiry');
  });
});
