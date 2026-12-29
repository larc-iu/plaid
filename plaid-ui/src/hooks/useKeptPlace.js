import { useLayoutEffect } from 'react';
import { placeEl } from '../lib/placeKeeper.js';

/**
 * Land on the place `keeper` (lib/placeKeeper.js) holds, once this screen has
 * drawn. `items` are its sentences in order (`[{id, at}]`), each drawn as
 * `[data-place]`, `view` the kind of view it is, and `ready` false while it has
 * nothing drawn yet. A paged screen gives `page` (`{page, pageSize, setPage}`,
 * usePagedList's): the page of the sentence is turned to first, in place, and
 * the draw that brings it lands.
 *
 * Asked again on every draw, which is one comparison when nothing waits.
 */
export function useKeptPlace(keeper, { items, view = 'document', ready = true, page = null }) {
  useLayoutEffect(() => {
    if (!keeper || !ready) return;
    const target = keeper.target(items);
    if (!target) return;
    if (page) {
      const wanted = Math.floor(items.indexOf(target) / page.pageSize);
      if (wanted !== page.page) {
        page.setPage(wanted, { replace: true });
        return;
      }
    }
    const el = placeEl(target.id);
    if (el) keeper.land(el, view);
  });
}
