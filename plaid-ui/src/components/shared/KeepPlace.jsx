import { Component } from 'react';

/**
 * Tells `keeper` (lib/placeKeeper.js) when the page under it changes what it
 * shows. `showing` names what is shown, a new value for each version of the
 * document and each view, `screen` the screen it is shown on (a tab, or the
 * view of changes) and `view` its kind. A change of screen alone is the reader
 * going to another tab, which opens where that tab opens.
 *
 * A class for getSnapshotBeforeUpdate: the one moment React offers after the
 * next page is known and before the last one is taken away.
 */
export class KeepPlace extends Component {
  getSnapshotBeforeUpdate(prev) {
    const { keeper, showing, screen } = this.props;
    if (prev.showing !== showing) {
      keeper.leave(prev.screen, prev.view);
      return true;
    }
    if (prev.screen !== screen) keeper.drop();
    return false;
  }

  componentDidUpdate(prev, state, changed) {
    if (changed && prev.screen !== this.props.screen) this.props.keeper.arrive(this.props.screen);
  }

  render() {
    return this.props.children;
  }
}
