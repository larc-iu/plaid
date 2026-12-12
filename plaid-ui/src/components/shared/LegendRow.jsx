import { LEGEND_CLAUSES, LEGEND_LINE, LEGEND_ROW, LEGEND_TITLE } from './legend.js';

// One row of an editor's legend: its topic, then its clauses, each a message
// of its own and a bullet of its own. Without `clauses`, `children` is the
// row's one line, such as a row of marks.
export const LegendRow = ({ title, clauses, children }) => (
  <div className={LEGEND_ROW}>
    <strong className={LEGEND_TITLE}>{title}</strong>
    {clauses ? (
      <ul className={LEGEND_CLAUSES}>
        {clauses.map((clause, i) => (
          <li key={i}>{clause}</li>
        ))}
      </ul>
    ) : (
      <span className={LEGEND_LINE}>{children}</span>
    )}
  </div>
);
