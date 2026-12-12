import { Fragment } from 'react';
import { Kbd } from './Kbd.jsx';

// A chord as key caps joined by "+", from a keymap's `keys.caps(id)`, so a
// legend shows the keys a person has bound.
export const KeyChord = ({ caps }) =>
  caps.map((cap, i) => (
    <Fragment key={i}>
      {i > 0 && '+'}
      <Kbd>{cap}</Kbd>
    </Fragment>
  ));
