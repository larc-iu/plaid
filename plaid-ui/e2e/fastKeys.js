// Keys and clicks as a fast hand makes them on a busy page: all of them are
// waiting before the page gets to the first, so none is met by a frame drawn or
// a timer run after the one before it. `page.keyboard` waits for each key to be
// handled, which gives the page the time a person would not.
const NAMED = {
  Enter: { code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { code: 'Escape', windowsVirtualKeyCode: 27 },
  ArrowDown: { code: 'ArrowDown', windowsVirtualKeyCode: 40 },
};

const keyEvents = (key) => {
  const named = NAMED[key];
  const event = named
    ? { key, ...named }
    : {
        key,
        code: `Key${key.toUpperCase()}`,
        windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0),
        text: key,
      };
  const { text: _text, ...up } = event;
  return [
    { type: event.text ? 'keyDown' : 'rawKeyDown', ...event },
    { type: 'keyUp', ...up },
  ];
};

// The page's main thread held for `ms`, begun by the time this resolves.
const hold = (page, ms) =>
  page.evaluate((held) => {
    setTimeout(() => {
      const until = performance.now() + held;
      while (performance.now() < until);
    }, 0);
  }, ms);

/**
 * `actions` handed to the page at once: a key's name or letter, or
 * `{ x, y }` for a click there.
 */
export async function rush(page, actions) {
  const cdp = await page.context().newCDPSession(page);
  await hold(page, 200);
  const sent = [];
  for (const action of actions) {
    if (typeof action === 'string') {
      for (const event of keyEvents(action)) {
        sent.push(cdp.send('Input.dispatchKeyEvent', event));
      }
    } else {
      for (const type of ['mousePressed', 'mouseReleased']) {
        sent.push(
          cdp.send('Input.dispatchMouseEvent', { type, ...action, button: 'left', clickCount: 1 }),
        );
      }
    }
  }
  await Promise.all(sent);
  await cdp.detach();
}

/** The middle of what `locator` shows, for a click by `rush`. */
export async function middleOf(locator) {
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
