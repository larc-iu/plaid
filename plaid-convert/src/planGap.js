/** A part of a plan the converter's reader (planReads.js) does not read. */
export class PlanGap extends Error {
  constructor(message) {
    super(`readsOfPlan: ${message}`);
    this.name = 'PlanGap';
  }
}
