// For the tests of the ELAN screen's stepper, its list of values and its
// highlighting: the screen as the converter's page mounts it, with no server.

import { act } from 'react';
import { mountScreen } from '../../../convertPage/screen.jsx';

/**
 * An .eaf of `tiers`, each `{id, parent, type, anns}`: `anns` are
 * `[id, begin, end, value]` with times, or `[id, ref, value]` under a parent.
 */
export const eafOf = (tiers) => {
  const times = [
    ...new Set(tiers.flatMap((x) => x.anns.flatMap((a) => (a.length === 4 ? [a[1], a[2]] : [])))),
  ].sort((a, b) => a - b);
  const slot = (ms) => `s${times.indexOf(ms)}`;
  const ann = (a, prev) =>
    a.length === 4
      ? `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${a[0]}" TIME_SLOT_REF1="${slot(a[1])}" TIME_SLOT_REF2="${slot(a[2])}"><ANNOTATION_VALUE>${a[3]}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`
      : `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${a[0]}" ANNOTATION_REF="${a[1]}"${prev?.[1] === a[1] ? ` PREVIOUS_ANNOTATION="${prev[0]}"` : ''}><ANNOTATION_VALUE>${a[2]}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${times.map((ms, i) => `<TIME_SLOT TIME_SLOT_ID="s${i}" TIME_VALUE="${ms}"/>`).join('')}</TIME_ORDER>
${tiers
  .map(
    (x) =>
      `<TIER TIER_ID="${x.id}" LINGUISTIC_TYPE_REF="${x.type ?? (x.parent ? 'sub' : 'utt')}"${x.parent ? ` PARENT_REF="${x.parent}"` : ''}>${x.anns.map((a, i) => ann(a, x.anns[i - 1])).join('')}</TIER>`,
  )
  .join('\n')}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** The screen on `files`, `[[name, text]]`, with what a test does to it. */
export const screenOf = async (files) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  const home = document.createElement('section');
  const slot = document.createElement('div');
  document.body.append(host, home);
  const step = (fn = () => {}) =>
    act(async () => {
      await fn();
      await settle();
    });
  let unmount;
  await act(async () => {
    unmount = mountScreen(host, {
      files: files.map(([name, text]) => new File([text], name)),
      title: 'Convert',
      slot,
      home,
      onState: () => {},
    });
  });
  for (let i = 0; i < 60 && !host.querySelector('select[data-becomes]'); i += 1) await step();
  const menu = (name) => host.querySelector(`[data-row-name="${name}"] select[data-becomes]`);
  return {
    host,
    step,
    assign: async (settings) => {
      for (const [name, value] of Object.entries(settings)) {
        await step(() => {
          const el = menu(name);
          el.value = value;
          el.dispatchEvent(new Event('change', { bubbles: true }));
        });
      }
    },
    button: (label) =>
      [...host.querySelectorAll('button')].find(
        (b) => (b.getAttribute('aria-label') ?? b.textContent.trim()) === label,
      ),
    close: async () => {
      await act(async () => unmount());
      host.remove();
      home.remove();
    },
  };
};
