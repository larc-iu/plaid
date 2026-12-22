// The few lines of the ELAN screen (ElanScreen.jsx) that name what its
// host does with the files: the app imports them into a project, the
// converter's page converts them to a file. Each host passes its set, and
// every other line of the screen is the same in both. Each is a message:
// the place that shows it calls t().

import { createContext, useContext } from 'react';
import { msg } from '@ui/lib/i18n.js';

/** The app's words: the files are imported into the project. */
export const IMPORT_WORDS = Object.freeze({
  marker: msg('{n, plural, one {# not imported} other {# not imported}}'),
  lost: {
    at: msg('Value {i, number} of {n, number} not imported'),
    previous: msg('Show previous value not imported'),
    next: msg('Show next value not imported'),
  },
  totals: msg(
    '{n, plural, one {# imported} other {# imported}}, {m, plural, one {# not imported} other {# not imported}}',
  ),
  allIn: msg('{n, plural, one {# imported} other {# imported}}'),
  why: msg('Not imported: {why}.'),
  blank: msg('Blank. Not imported.'),
  blankUnit: {
    sentence: msg('Not imported: the sentence here is blank ({tier}).'),
    word: msg('Not imported: the word here is blank ({tier}).'),
    morpheme: msg('Not imported: the morpheme here is blank ({tier}).'),
  },
  parentOff: {
    leftOut: msg('Not imported: {tier} is left out.'),
    notChosen: msg('Not imported: {tier} is unassigned.'),
  },
  grayHelp: msg('Gray values are not imported.'),
  changes: msg('Changes on import ({n})'),
  sentenceOut: msg('This sentence will not be imported.'),
  noSentences: msg('This document will be imported without sentences.'),
  previewHelp: msg(
    'This sentence in Plaid, with the tiers as assigned. Nothing is imported before Import.',
  ),
  leaveOutHelp: msg('Not imported.'),
  intro: msg(
    'Files have been grouped by tier pattern. Review each tier pattern and assign every tier to a destination in Plaid.',
  ),
  introOne: msg('Assign every tier to a destination in Plaid.'),
  preview: msg('In Plaid'),
  doubled: msg(
    '{tier} is under {over}, and both are assigned to Sentences. Each sentence will be imported twice.',
  ),
  repeated: msg(
    '{tier} is under {over}, and all {n} are assigned to Sentences. Each sentence will be imported {n} times.',
  ),
});

/** The converter page's words: the files are converted to another format. */
export const CONVERT_WORDS = Object.freeze({
  marker: msg('{n, plural, one {# not converted} other {# not converted}}'),
  lost: {
    at: msg('Value {i, number} of {n, number} not converted'),
    previous: msg('Show previous value not converted'),
    next: msg('Show next value not converted'),
  },
  totals: msg(
    '{n, plural, one {# converted} other {# converted}}, {m, plural, one {# not converted} other {# not converted}}',
  ),
  allIn: msg('{n, plural, one {# converted} other {# converted}}'),
  why: msg('Not converted: {why}.'),
  blank: msg('Blank. Not converted.'),
  blankUnit: {
    sentence: msg('Not converted: the sentence here is blank ({tier}).'),
    word: msg('Not converted: the word here is blank ({tier}).'),
    morpheme: msg('Not converted: the morpheme here is blank ({tier}).'),
  },
  parentOff: {
    leftOut: msg('Not converted: {tier} is left out.'),
    notChosen: msg('Not converted: {tier} is unassigned.'),
  },
  grayHelp: msg('Gray values are not converted.'),
  changes: msg('Changes on conversion ({n})'),
  sentenceOut: msg('This sentence will not be converted.'),
  noSentences: msg('This file will be converted without sentences.'),
  previewHelp: msg(
    'This sentence with the tiers as assigned. Nothing is converted before Convert.',
  ),
  leaveOutHelp: msg('Not converted.'),
  intro: msg(
    'Files have been grouped by tier pattern. Review each tier pattern and assign every tier to a destination.',
  ),
  introOne: msg('Assign every tier to a destination.'),
  preview: msg('Preview'),
  doubled: msg(
    '{tier} is under {over}, and both are assigned to Sentences. Each sentence will be converted twice.',
  ),
  repeated: msg(
    '{tier} is under {over}, and all {n} are assigned to Sentences. Each sentence will be converted {n} times.',
  ),
});

export const HostWords = createContext(IMPORT_WORDS);

/** The host's words, IMPORT_WORDS outside a screen. */
export const useHostWords = () => useContext(HostWords);
