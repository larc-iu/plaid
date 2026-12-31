import { useCallback, useContext, useRef } from 'react';
import { UNSAFE_NavigationContext, useLocation, useSearchParams } from 'react-router-dom';

/**
 * `useSearchParams` whose setter changes the address as it is now. The router
 * draws a new address in a transition, some moments after it is set, and its
 * own setter hands `prev` as last drawn: a second change made in those moments
 * (a tab clicked, then a History entry) put the first one back.
 *
 * The setter takes `fn(prev)`, `prev` a copy, and the router's options. Where
 * the person has left for another page that is not drawn yet, it does nothing,
 * since it would bring them back.
 *
 * The third value reads the parameters of the address as it is now, for a
 * caller that must not act on one the router has not drawn yet.
 */
export const useAddressParams = () => {
  const [params, setParams] = useSearchParams();
  // The router's own history, whose location is never behind.
  const { navigator } = useContext(UNSAFE_NavigationContext);
  const shown = useRef(null);
  shown.current = useLocation().pathname;
  const set = useCallback(
    (fn, options) => {
      const now = navigator.location;
      if (now.pathname !== shown.current) return;
      setParams(fn(new URLSearchParams(now.search)), options);
    },
    [navigator, setParams],
  );
  const now = useCallback(() => new URLSearchParams(navigator.location.search), [navigator]);
  return [params, set, now];
};
