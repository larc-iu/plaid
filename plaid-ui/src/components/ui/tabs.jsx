// Modified from shadcn: a trigger given `to` renders a real anchor, the root
// drops Radix's duplicate onValueChange, and a list comes in two looks.
import * as React from 'react';
import { useHref } from 'react-router-dom';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '../../lib/utils.js';
import { NO_EDGES, hiddenEdges, sameEdges, fadeStyle } from '../../lib/scrollEdges.js';
import { ScrollEdgeCue } from '../shared/ScrollEdgeCue.jsx';

// The router draws a new tab a moment after the click, and a press on the tab
// still showing, made in that moment, means going back to it. Radix drops a
// press on the value it was given, so the triggers hand theirs over themselves
// (`PressContext`), and it is measured against what was last forwarded. The
// guard is not asked: nothing has been left yet.
//
// `usePressTab` gives that same press to a control inside the group that is no
// trigger (the More menu), so a pick there and a press on a tab are measured
// against each other, and the guard is asked once for each.
const PressContext = React.createContext(null);
const usePressTab = () => React.useContext(PressContext);

// Radix fires `onValueChange` twice for a single trigger click (once when the
// trigger takes focus, once for the click). That was harmless while handlers
// only set React state, but every tab group here now writes the URL, and the
// duplicate would push a second identical history entry and cost the user an
// extra Back press. Both calls can land before React re-renders, so comparing
// against `value` alone is not enough: what was forwarded is remembered until
// the controlled value catches up.
// `guard`, where a group has one, is asked before the group leaves the tab it
// is on: it resolves to false to stay. The value is the caller's, so a change
// it never forwards is a change that never happens, and the anchor under a
// trigger has its click prevented either way, so nothing navigates behind the
// question. Both the mouse (Radix acts on mousedown) and the keyboard come
// through here.
// `heading`, where a group has one, is a ref to a value the page set for
// itself and the router has not drawn yet. A press in that moment is measured
// against it, so one on the tab still showing goes back to that tab.
const Tabs = React.forwardRef(({ value, onValueChange, guard, heading, ...props }, ref) => {
  const sentRef = React.useRef(null);
  // Counts the presses, so a guard's answer knows whether its own is the last.
  const pressRef = React.useRef(0);
  React.useEffect(() => {
    sentRef.current = null;
  }, [value]);

  const handleValueChange = React.useCallback(
    (next) => {
      if (!onValueChange || next === (sentRef.current ?? heading?.current ?? value)) return;
      sentRef.current = next;
      const press = ++pressRef.current;
      if (!guard || next === value) {
        onValueChange(next);
        return;
      }
      Promise.resolve(guard(next, value)).then((ok) => {
        // Asked and refused: the group stays where it is, and the next click
        // on the same tab asks again. Another tab pressed before the answer
        // is the one that counts.
        if (press !== pressRef.current) return;
        if (ok) onValueChange(next);
        else if (sentRef.current === next) sentRef.current = null;
      });
    },
    [guard, heading, onValueChange, value],
  );

  return (
    <PressContext.Provider value={handleValueChange}>
      <TabsPrimitive.Root
        ref={ref}
        value={value}
        onValueChange={onValueChange && handleValueChange}
        {...props}
      />
    </PressContext.Provider>
  );
});
Tabs.displayName = TabsPrimitive.Root.displayName;

// The width of the edge fade and the chevron under it (scrollEdges.js, 2rem
// and 1.5rem) in pixels, for scrolling a tab clear of both.
const fadePx = () => 3.5 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);

// A tab strip that does not fit SCROLLS, and keeps the tab you are on in
// sight. It used to be an inline-flex row of nowrap triggers with nowhere to
// go: below about 950px the eight project tabs were simply clipped, and the
// one you were standing on could be off the right-hand edge, so the screen
// gave no clue which of them you were looking at.
//
// Two looks, set on the list and read by its triggers. `line`, the default,
// is text over an underline, the project's tabs and every tab group inside a
// page. `segmented` is a muted track with the tab you are on lifted out of
// it, the document's tabs: the two rows used to look the same, and readers
// took the one screen for the other.
const VariantContext = React.createContext('line');

const listClasses = {
  line: 'min-h-9 gap-1 border-b',
  segmented: 'min-h-9 gap-0.5 rounded-md bg-muted p-0.5',
};

const TabsList = React.forwardRef(
  ({ className, style, onScroll, variant = 'line', ...props }, ref) => {
    const inner = React.useRef(null);
    React.useImperativeHandle(ref, () => inner.current);
    // Which edges have tabs past them. Those edges fade out and carry a
    // chevron, the only sign of more tabs where the scrollbar is an overlay that
    // shows only while scrolling (macOS, most trackpads).
    const [edges, setEdges] = React.useState(NO_EDGES);
    const measure = React.useCallback(() => {
      const list = inner.current;
      if (!list) return;
      const next = hiddenEdges(list);
      setEdges((prev) => (sameEdges(prev, next) ? prev : next));
    }, []);

    // Radix flips `data-state` on the triggers rather than re-rendering this, so
    // watch the attribute instead of reacting to a prop.
    React.useEffect(() => {
      const list = inner.current;
      if (!list) return undefined;
      const reveal = () => {
        const active = list.querySelector('[data-state="active"]');
        if (active) {
          // Clear of the fade as well as inside the box: a tab brought just to
          // the edge sat under the fade, cut and pale, when more tabs lay past
          // it. Instant, not smooth: landing on a screen should not animate its
          // tab strip sideways. Only the strip scrolls, never the page.
          const room = fadePx();
          const box = list.getBoundingClientRect();
          const tab = active.getBoundingClientRect();
          const slack = tab.left - box.left - room;
          if (slack < 0) list.scrollLeft += slack;
          else if (tab.right > box.right - room) {
            list.scrollLeft += Math.min(tab.right - (box.right - room), slack);
          }
        }
        measure();
      };
      // After a frame as well as now: on the first mount the triggers are often
      // not in the DOM yet, and the tab that is already active is BORN with
      // data-state="active" rather than mutating into it, so waiting for a
      // mutation alone leaves the first paint scrolled to the left.
      const frame = requestAnimationFrame(reveal);
      reveal();
      // A tab added or taken away is measured only, so a strip the reader
      // scrolled stays where they left it. Only a change of the current tab
      // brings it into sight.
      let shown = list.querySelector('[data-state="active"]');
      const changed = new MutationObserver(() => {
        const active = list.querySelector('[data-state="active"]');
        if (active === shown) return measure();
        shown = active;
        reveal();
      });
      changed.observe(list, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['data-state'],
      });

      // A strip that gets narrower (the window, or the page's own scrollbar
      // arriving once the content loads) brings the current tab back into
      // sight. Any other change in size is measured only, so a strip the
      // reader scrolled stays where they left it. The tabs are watched too:
      // once the strip is as wide as its box, a label that grows (a count going
      // from 9 to 10) changes what overflows without changing the strip.
      let width = list.clientWidth;
      const resized =
        typeof ResizeObserver === 'undefined'
          ? null
          : new ResizeObserver(() => {
              if (list.clientWidth !== width) {
                width = list.clientWidth;
                reveal();
              } else measure();
            });
      const watch = () => {
        if (!resized) return;
        resized.observe(list);
        for (const tab of list.children) resized.observe(tab);
      };
      watch();
      const added = new MutationObserver(watch);
      added.observe(list, { childList: true });
      return () => {
        cancelAnimationFrame(frame);
        changed.disconnect();
        added.disconnect();
        resized?.disconnect();
      };
    }, [measure]);

    // Start-aligned, never centred: a centred row that overflows spills past its
    // START edge too, where no scroll position reaches, and the first tab was
    // cut to "cuments". The height is a minimum, in both looks, so that a
    // classic scrollbar (Windows, Linux) sits under the tabs instead of over
    // their underline or their bottom edge.
    // The strip sits in a box of its own so the chevrons (ScrollEdgeCue) can
    // sit on its faded edges.
    return (
      <VariantContext.Provider value={variant}>
        <div className="relative inline-flex max-w-full align-top">
          <TabsPrimitive.List
            ref={inner}
            data-variant={variant}
            className={cn(
              'inline-flex max-w-full items-center justify-start overflow-x-auto overflow-y-hidden text-muted-foreground [scrollbar-width:thin]',
              listClasses[variant],
              className,
            )}
            style={fadeStyle(edges, style)}
            onScroll={(e) => {
              measure();
              onScroll?.(e);
            }}
            {...props}
          />
          <ScrollEdgeCue edges={edges} box={inner} />
        </div>
      </VariantContext.Provider>
    );
  },
);
TabsList.displayName = TabsPrimitive.List.displayName;

const triggerLook = {
  line: 'border-b-2 border-transparent py-1.5 data-[state=active]:border-primary',
  segmented: 'h-8 rounded-sm data-[state=active]:bg-background data-[state=active]:shadow-sm',
};

const triggerClasses = (variant, className) =>
  cn(
    'inline-flex items-center gap-2 whitespace-nowrap px-3 text-sm font-medium transition-colors',
    'hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50',
    'data-[state=active]:text-foreground',
    triggerLook[variant],
    'no-underline',
    className,
  );

// Every tab group here addresses a URL, so a trigger given `to` renders as a
// real anchor and behaves like any other link: middle-click and cmd-click open
// it in a new tab, and the right-click menu offers the same. Radix keeps
// ownership of ordinary activation (it acts on mousedown), so a plain click is
// cancelled here and a modified one is handed to the browser untouched.
const isModified = (e) => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;

const TabsTrigger = React.forwardRef(({ className, to, children, ...props }, ref) => {
  // `useHref` spells the link the way the router does (a `#/...` fragment under
  // HashRouter). Called unconditionally, so a placeholder stands in when a
  // trigger has no destination.
  const href = useHref(to || '.');
  const variant = React.useContext(VariantContext);
  const press = React.useContext(PressContext);
  // An arrow key moves the focus, and the focus is the press.
  const onFocus = () => press?.(props.value);
  if (!to) {
    return (
      <TabsPrimitive.Trigger
        ref={ref}
        className={triggerClasses(variant, className)}
        onMouseDown={(e) => {
          if (!isModified(e)) press?.(props.value);
        }}
        onFocus={onFocus}
        {...props}
      >
        {children}
      </TabsPrimitive.Trigger>
    );
  }
  return (
    <TabsPrimitive.Trigger
      ref={ref}
      asChild
      // Radix composes this ahead of its own mousedown handler and skips that
      // handler once the event is defaulted-prevented, which is how a modified
      // click avoids switching the tab in THIS window as well as opening a new
      // one.
      onMouseDown={(e) => {
        if (isModified(e)) e.preventDefault();
        else press?.(props.value);
      }}
      onFocus={onFocus}
      {...props}
    >
      <a
        href={href}
        className={triggerClasses(variant, className)}
        onClick={(e) => {
          // Radix already switched the tab on mousedown, so the anchor must not
          // navigate again. Modified clicks were never Radix's to handle.
          if (!isModified(e)) e.preventDefault();
        }}
      >
        {children}
      </a>
    </TabsPrimitive.Trigger>
  );
});
TabsTrigger.displayName = TabsPrimitive.Trigger.displayName;

const TabsContent = React.forwardRef(({ className, ...props }, ref) => (
  <TabsPrimitive.Content
    ref={ref}
    className={cn(
      'mt-4 rounded-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
      className,
    )}
    {...props}
  />
));
TabsContent.displayName = TabsPrimitive.Content.displayName;

export { Tabs, TabsList, TabsTrigger, TabsContent, isModified, usePressTab };
