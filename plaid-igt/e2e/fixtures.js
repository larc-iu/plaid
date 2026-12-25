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
// with plaid-ud, and what stays here is what this app supplies: Playwright
// itself, the dev server it is pointed at, and the path to its own token.

const TOKEN_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.token');

// The non-expiring API token for a@b.com.
export const { readToken, seedAuth } = tokenFixtures(TOKEN_PATH);

// The core the specs talk to (PLAID_CORE_URL under `bb e2e`, else the dev core).
export const CORE = coreUrl();

// A signed-in session for the admin (see plaid-ui/e2e/appFixtures.js).
export const signInAdmin = (core) => signInAdminWith(PlaidClient, core);

export { collectClientErrors, reportDiagnostics };

// What a spec asserts on (see plaid-ui/e2e/appFixtures.js).
export const cleanDiagnostics = (diag) => cleanAppDiagnostics('igt', diag);
// PLAID_E2E_WRITE_DELAY_MS holds the page's writes (see plaid-ui/e2e/writeDelay.js).
export const test = base.extend(writeDelayFixtures);
export { expect };

/**
 * The document's Analyze tab, loaded afresh and at rest: its first word drawn
 * and the network quiet. The caller signs in first (`seedAuth`). It goes to the
 * tab by its address: a click made as the document lands raced its landing tab
 * (FLK3-6).
 */
export async function openAnalyzeTab(page, projectId, documentId) {
  // A goto to an address that differs only after the hash loads nothing, and
  // the document already open stays in memory, so the page is left first.
  if (page.url() !== 'about:blank') await page.goto('about:blank');
  await page.goto(`/#/projects/${projectId}/documents/${documentId}?tab=analyze`);
  await page.locator('.igt-island .igt-token-col').first().waitFor({ state: 'visible' });
  await page.waitForLoadState('networkidle');
}
