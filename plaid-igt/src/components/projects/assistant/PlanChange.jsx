import { ExamplesChange } from './ExamplesChange.jsx';
import { NoteChange } from './NoteChange.jsx';

/** A plan row the app draws itself, by what its `detail` holds. */
export const PlanChange = (props) =>
  props.detail.examples ? (
    <ExamplesChange examples={props.detail.examples} rows={props.op?.rows} />
  ) : (
    <NoteChange {...props} />
  );
