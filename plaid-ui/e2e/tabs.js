// Going to a tab by its name, in every app's specs, whether the tab is drawn
// in the row or waits under More (plaid-ui's moreTabs.js says which).
//
// It imports nothing, like the other files here: this directory can resolve
// neither Playwright nor the client, and it needs only the page.

const more = (page) => page.getByRole('button', { name: 'More', exact: true });

// The tab named `name`, clicked in the row where it is drawn there, else
// picked from More. It waits for the row to be drawn first, so a spec can call
// it straight after a navigation.
export async function openTab(page, name, { timeout = 15000 } = {}) {
  const tab = page.getByRole('tab', { name, exact: true });
  await tab.or(more(page)).first().waitFor({ timeout });
  if (await tab.count()) {
    await tab.click();
    return;
  }
  await more(page).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

// The names under More, read by opening it and closed again with Escape. An
// empty list where there is no More.
export async function moreTabNames(page) {
  if (!(await more(page).count())) return [];
  await more(page).click();
  const items = page.getByRole('menuitem');
  await items.first().waitFor();
  const names = (await items.allTextContents()).map((s) => s.trim());
  await page.keyboard.press('Escape');
  return names;
}
