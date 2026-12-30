// The names of this app's built-in implementations, the `<name>` half of a
// `builtin:<name>` selection.
//
// Everything else about service defaults is shared with the other apps and
// lives in `@ui/domain/serviceDefaults`: the encoding, the project-config
// reads, and the resolution order a spot starts from.

export const BUILTIN_TOKENIZE_RULE_BASED = 'rule-based-punctuation';
export const BUILTIN_DETECT_SPEECH_SILERO = 'silero';

// The operation a built-in's writes are, for the audit log: a service run
// naming it.
export const builtinRun = (name) => ({ kind: 'service-run', ref: `builtin:${name}` });
