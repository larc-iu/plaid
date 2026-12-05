/**
 * The tabs a row keeps under More, for both tab strips (ProjectTabStrip,
 * DocumentTabStrip). A tab carrying `more: true` is one a reader opens now and
 * then, so it waits in a menu at the end of the row and the row stays short.
 *
 * The rule is fixed and measures nothing: the row draws every tab without
 * `more`, then the active tab if it is a `more` one, so the reader still sees
 * where they are, and the menu lists the other `more` tabs. A menu that would
 * list nothing is not drawn.
 */
export const splitMoreTabs = (tabs, active) => ({
  row: [
    ...tabs.filter((tab) => !tab.more),
    ...tabs.filter((tab) => tab.more && tab.value === active),
  ],
  menu: tabs.filter((tab) => tab.more && tab.value !== active),
});
