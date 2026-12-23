import { test as base, expect } from '@playwright/test';
import PlaidClient from '@larc-iu/plaid-client';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  coreUrl,
  tokenFixtures,
  collectClientErrors,
  cleanDiagnostics as cleanAppDiagnostics,
  reportDiagnostics,
  signInAdmin as signInAdminWith,
} from '../../plaid-ui/e2e/appFixtures.js';
import { writeDelayFixtures } from '../../plaid-ui/e2e/writeDelay.js';

// Playwright helpers. Everything app-agnostic lives in plaid-ui/e2e, shared
// with plaid-igt, and what stays here is what this app supplies: Playwright
// itself, the dev server it is pointed at, and the path to its own token.

// The dev server the suite is pointed at, matching playwright.config.js. A spec
// that builds absolute URLs (or trims them out of a log line) reads it here
// rather than writing the port again.
export const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5173';

const TOKEN_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.token');

// The non-expiring API token for a@b.com.
export const { readToken, seedAuth } = tokenFixtures(TOKEN_PATH);

// The core the specs talk to (PLAID_CORE_URL under `bb e2e`, else the dev core).
export const CORE = coreUrl();

// A signed-in session for the admin (see plaid-ui/e2e/appFixtures.js).
export const signInAdmin = (core) => signInAdminWith(PlaidClient, core);

export { collectClientErrors, reportDiagnostics };

// What a spec asserts on (see plaid-ui/e2e/appFixtures.js).
export const cleanDiagnostics = (diag) => cleanAppDiagnostics('ud', diag);
// PLAID_E2E_WRITE_DELAY_MS holds the page's writes (see plaid-ui/e2e/writeDelay.js).
export const test = base.extend(writeDelayFixtures);
export { expect };
