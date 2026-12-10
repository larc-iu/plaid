// The converter's public surface. See README.md.
//
// The package's code says what it says as data (src/messages.js). Here, at
// the tool's edge, every warning, note, problem, loss report sentence and
// refusal comes out in the language chosen (language.js), English unless
// one is.

import * as library from '../src/convert.js';
import * as server from './server.js';
import { shown, shownError } from './language.js';

// A call whose answer, and whose refusal, are shown in the language chosen.
const said =
  (call) =>
  async (...args) => {
    try {
      return shown(await call(...args));
    } catch (e) {
      throw shownError(e);
    }
  };

export const convert = async (...args) => {
  try {
    const out = await library.convert(...args);
    return {
      ...out,
      warnings: shown(out.warnings),
      notes: shown(out.notes),
      losses: shown(out.losses),
    };
  } catch (e) {
    throw shownError(e);
  }
};
export const describe = said(library.describe);
export const losses = said(library.losses);
export const reportLosses = said(library.reportLosses);
export const exportReads = async (...args) => {
  try {
    const out = await library.exportReads(...args);
    return { ...out, warnings: shown(out.warnings) };
  } catch (e) {
    throw shownError(e);
  }
};
// Its `review` is the importer's own review, for the tests and the parity
// run, and stays data: the messages in it (the labels of its choices among
// them) are not shown. Read them with formatMessage (src/messages.js).
export const importWithoutServer = async (...args) => {
  try {
    const out = await library.importWithoutServer(...args);
    return {
      ...out,
      warnings: shown(out.warnings),
      notes: shown(out.notes),
      notRead: shown(out.notRead),
    };
  } catch (e) {
    throw shownError(e);
  }
};
export const exportProject = async (...args) => {
  try {
    const out = await server.exportProject(...args);
    return { ...out, warnings: shown(out.warnings) };
  } catch (e) {
    throw shownError(e);
  }
};
export const importFiles = said(server.importFiles);
export const { listFormats, EXPORTS } = library;
export { IMPORTS } from '../src/importers.js';
export { ChoiceError } from '../src/choices.js';
export { MESSAGE_LANGUAGES, messageLanguage, setMessageLanguage } from './language.js';
// The fidelity snapshot the loss report is made from, for a script (or a
// test) to read a project as the report does: from a server, or as it reads
// (an import's `reads`).
export { snapshotOfReads, snapshotProject } from '../../plaid-igt/src/fidelity/snapshot.js';
export { readPlan, readsOfPlan } from '../src/planReads.js';
export { PlanGap } from '../src/planGap.js';
export { sequentialIds } from '../src/ids.js';
