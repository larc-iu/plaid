/**
 * Tests for the service self-description helpers (serviceSchema.js): task
 * filtering (declared tasks), schema/summary accessors,
 * default building, value coercion, and the cross-language param-key casing
 * round-trip. Uses Node's built-in test runner — run with `npm test`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  TASKS,
  PRODUCTS,
  servesTask,
  serviceWrites,
  serviceNeeds,
  serviceAccepts,
  serviceField,
  prefersWhenNoDefault,
  filterServicesByTask,
  getParamSchema,
  getServiceSummary,
  buildDefaultValues,
  coerceParamValues,
} from '../src/serviceSchema.js';
import { transformRequest, transformResponse } from '../src/transforms.js';
import { createCancelScope, ServiceCancelled } from '../src/services.js';

const tokService = {
  serviceId: 'tok:nltk-punkt-tokenizer',
  serviceName: 'NLTK Punkt',
  description: 'short',
  extras: {
    schemaVersion: 1,
    tasks: ['tokenize'],
    summary: '## NLTK Punkt\nSentence + word segmentation.',
    parameters: [
      { key: 'language', label: 'Language', type: 'enum', required: true, default: 'english',
        options: [{ value: 'english', label: 'English' }, { value: 'german', label: 'German' }] },
    ],
  },
};

test('servesTask prefers the declared tasks array', () => {
  assert.equal(servesTask(tokService, TASKS.TOKENIZE), true);
  assert.equal(servesTask(tokService, TASKS.PARSE), false);
});

test('the product vocabulary', () => {
  assert.deepEqual(Object.values(PRODUCTS), [
    'segments',
    'speakers',
    'transcript',
    'tokens',
    'morphemes',
    'glosses',
    'field',
    'translation',
  ]);
});

test('serviceWrites, serviceNeeds and serviceAccepts read the declared lists', () => {
  const mms = { extras: { tasks: ['transcribe'], writes: ['transcript'], needs: ['segments'] } };
  assert.deepEqual(serviceWrites(mms), ['transcript']);
  assert.deepEqual(serviceNeeds(mms), ['segments']);
  assert.deepEqual(serviceAccepts(mms), []);
  const whisper = { extras: { writes: ['transcript'], accepts: ['segments'] } };
  assert.deepEqual(serviceAccepts(whisper), ['segments']);
  // Nothing declared, or not a list, is nothing.
  assert.deepEqual(serviceWrites({ extras: { tasks: ['transcribe'] } }), []);
  assert.deepEqual(serviceNeeds({ extras: { needs: 'segments' } }), []);
  assert.deepEqual(serviceWrites(null), []);
  // What a Python service declares comes through the recasing unchanged.
  assert.deepEqual(
    serviceWrites({ extras: transformResponse({ writes: ['segments', 'speakers'] }) }),
    ['segments', 'speakers'],
  );
});

test('serviceField reads the field a service that writes field names', () => {
  const tagger = { extras: { writes: ['field'], field: { scope: 'Word', name: 'POS' } } };
  assert.deepEqual(serviceField(tagger), { scope: 'Word', name: 'POS' });
  assert.deepEqual(
    serviceField({ extras: transformResponse({ writes: ['field'], field: { scope: 'Morpheme', name: 'Type' } }) }),
    { scope: 'Morpheme', name: 'Type' },
  );
  // Not written, not named, or not a scope a field has, is none.
  assert.equal(serviceField({ extras: { writes: ['glosses'], field: { scope: 'Word', name: 'POS' } } }), null);
  assert.equal(serviceField({ extras: { writes: ['field'] } }), null);
  assert.equal(serviceField({ extras: { writes: ['field'], field: { scope: 'word', name: 'POS' } } }), null);
  assert.equal(serviceField({ extras: { writes: ['field'], field: { scope: 'Word', name: ' ' } } }), null);
  assert.equal(serviceField(null), null);
  assert.deepEqual(
    serviceField({ extras: { writes: ['field'], field: { scope: 'Word', name: 'POS', id: 'sl1' } } }),
    { scope: 'Word', name: 'POS', id: 'sl1' },
  );
  assert.equal(serviceField({ extras: { writes: ['field'], field: { scope: 'Word', name: 'POS', id: '' } } }), null);
  assert.equal(TASKS.TAG, 'tag');
});

test('prefersWhenNoDefault reads only a declared preferWhenNoDefault: true', () => {
  assert.equal(prefersWhenNoDefault({ extras: { preferWhenNoDefault: true } }), true);
  assert.equal(prefersWhenNoDefault({ extras: { preferWhenNoDefault: 'yes' } }), false);
  assert.equal(prefersWhenNoDefault({ extras: {} }), false);
  assert.equal(prefersWhenNoDefault(null), false);
  // A Python service declares prefer_when_no_default, recased on the way in.
  assert.equal(
    prefersWhenNoDefault({ extras: transformResponse({ 'prefer-when-no-default': true }) }),
    true,
  );
});

test('servesTask reads only the declared tasks array', () => {
  // An id prefix says nothing: every service declares its tasks.
  const undeclared = { serviceId: 'asr:whisper-asr', extras: {} };
  assert.equal(servesTask(undeclared, TASKS.TRANSCRIBE), false);
  assert.equal(servesTask({ serviceId: 'tok:punkt' }, TASKS.TOKENIZE), false);
  assert.equal(servesTask({ serviceId: 'stanza-parser', extras: {} }, TASKS.PARSE), false);
});

test('filterServicesByTask selects matching services', () => {
  const services = [tokService, { serviceId: 'asr:whisper-asr', extras: { tasks: ['transcribe'] } }];
  assert.deepEqual(filterServicesByTask(services, TASKS.TOKENIZE).map((s) => s.serviceId),
    ['tok:nltk-punkt-tokenizer']);
});

test('getServiceSummary prefers extras.summary, then description', () => {
  assert.match(getServiceSummary(tokService), /NLTK Punkt/);
  assert.equal(getServiceSummary({ description: 'fallback' }), 'fallback');
  assert.equal(getServiceSummary({}), '');
});

test('buildDefaultValues honors declared defaults and type fallbacks', () => {
  const schema = [
    { key: 'language', type: 'enum', default: 'english', options: [{ value: 'english', label: 'E' }] },
    { key: 'modelSize', type: 'enum', options: [{ value: 'tiny', label: 'T' }, { value: 'base', label: 'B' }] },
    { key: 'beam', type: 'number', min: 1 },
    { key: 'lowercase', type: 'boolean' },
    { key: 'note', type: 'string' },
    { key: 'langs', type: 'multiselect', options: [{ value: 'en', label: 'en' }] },
  ];
  assert.deepEqual(buildDefaultValues(schema), {
    language: 'english', modelSize: 'tiny', beam: 1, lowercase: false, note: '', langs: [],
  });
});

test('coerceParamValues casts, clamps, and validates required', () => {
  const schema = getParamSchema(tokService).concat([
    { key: 'beam', label: 'Beam', type: 'number', min: 1, max: 10 },
    { key: 'lower', label: 'Lower', type: 'boolean' },
    { key: 'langs', label: 'Langs', type: 'multiselect', options: [{ value: 'en', label: 'en' }, { value: 'de', label: 'de' }] },
  ]);
  const { values, errors } = coerceParamValues(schema, {
    language: 'german', beam: '99', lower: 'true', langs: ['en', 'xx'], junk: 1,
  });
  assert.equal(values.language, 'german');
  assert.equal(values.beam, 10);          // clamped to max
  assert.equal(values.lower, true);       // string coerced
  assert.deepEqual(values.langs, ['en']); // invalid option dropped
  assert.ok(!('junk' in values));         // unknown key dropped
  assert.deepEqual(errors, {});           // language satisfied
});

test('coerceParamValues flags missing required and falls back invalid enum', () => {
  const schema = getParamSchema(tokService); // language enum, required, default english
  const { values, errors } = coerceParamValues(schema, { language: 'klingon' });
  assert.equal(values.language, 'english'); // invalid enum -> default
  assert.deepEqual(errors, {});             // default is non-empty, so required satisfied

  const reqStr = [{ key: 'name', label: 'Name', type: 'string', required: true }];
  const r2 = coerceParamValues(reqStr, {});
  assert.ok(r2.errors.name);
});

test('a field param is a string naming a field', () => {
  const schema = [
    { key: 'gloss_field', label: 'Gloss field', type: 'field', scope: 'Morpheme', default: 'Gloss', required: true },
  ];
  assert.deepEqual(buildDefaultValues(schema), { gloss_field: 'Gloss' });
  assert.deepEqual(coerceParamValues(schema, { gloss_field: 'Gloss (pmy)' }), {
    values: { gloss_field: 'Gloss (pmy)' },
    errors: {},
  });
  assert.ok(coerceParamValues(schema, { gloss_field: '' }).errors.gloss_field);
});

test('param-key string values survive the request-data recasing round-trip', () => {
  // A param `key` is a value, used verbatim as a request-data field name. A
  // snake_case key (a Python service's convention) is a fixed point of the JS
  // camel->kebab transform (no uppercase to recase), so it reaches the wire as
  // `model_size`; the Python client's kebab->snake transform is likewise a no-op
  // on it, so the service reads `model_size`. Here we only assert the JS half is
  // a no-op (the cross-language trace is verified in the manual / by review).
  const wire = transformRequest({ model_size: 'base', language: 'en' });
  assert.deepEqual(wire, { model_size: 'base', language: 'en' }); // snake untouched (no uppercase)
  assert.deepEqual(transformResponse(wire), { model_size: 'base', language: 'en' });

  // A JS service's camelCase key round-trips too (camel->kebab->camel).
  assert.deepEqual(transformResponse(transformRequest({ modelSize: 'base' })), { modelSize: 'base' });
});

test('coerce: blank/invalid number falls back to the declared default (JS/Py parity)', () => {
  const schema = [{ key: 'beam', label: 'Beam', type: 'number', default: 4, min: 1, max: 10 }];
  const v = (raw) => coerceParamValues(schema, raw).values.beam;
  assert.equal(v({ beam: '' }), 4);
  assert.equal(v({ beam: '   ' }), 4);
  assert.equal(v({ beam: null }), 4);
  assert.equal(v({ beam: 'abc' }), 4);
  assert.equal(v({ beam: '7' }), 7);     // valid value preserved
  assert.equal(v({ beam: '99' }), 10);   // clamped to max
});

test('coerce: a number is a finite number or a decimal string, nothing else (HUNT-recent 15)', () => {
  const schema = [{ key: 'n', label: 'N', type: 'number', default: 3 }];
  const v = (raw) => coerceParamValues(schema, { n: raw }).values.n;
  assert.deepEqual(['5', ' 12 ', '+3', '.5', '1e3', 5, 2.5].map(v), [5, 12, 3, 0.5, 1000, 5, 2.5]);
  assert.deepEqual(['Infinity', '1e999', '0x10', '0b11', '1_000', true, [7], {}, NaN].map(v),
    Array(9).fill(3));
});

test('enum: an out-of-range declared default never escapes', () => {
  const schema = [{ key: 'x', label: 'X', type: 'enum', default: 'klingon',
    options: [{ value: 'en', label: 'E' }, { value: 'de', label: 'D' }] }];
  assert.equal(buildDefaultValues(schema).x, 'en');                       // falls to first option
  assert.equal(coerceParamValues(schema, { x: 'klingon' }).values.x, 'en');
});

test('required: numeric 0 and boolean false satisfy; empty string / multiselect [] do not', () => {
  const schema = [
    { key: 'n', label: 'N', type: 'number', required: true, default: 0 },
    { key: 'b', label: 'B', type: 'boolean', required: true },
    { key: 'm', label: 'M', type: 'multiselect', required: true, options: [{ value: 'a', label: 'a' }] },
    { key: 't', label: 'T', type: 'string', required: true },
  ];
  const { errors } = coerceParamValues(schema, { n: 0, b: false, m: [], t: '' });
  assert.ok(!errors.n);  // 0 is not "empty"
  assert.ok(!errors.b);  // false is not "empty"
  assert.ok(errors.m);   // empty array is empty
  assert.ok(errors.t);   // empty string is empty
});

test("detect-speech is a task like any other, and a slider is a number", () => {
  const detector = {
    serviceId: "vad-service",
    serviceName: "My VAD",
    extras: {
      tasks: [TASKS.DETECT_SPEECH],
      parameters: [
        {
          key: "threshold",
          label: "Speech threshold",
          type: "number",
          slider: true,
          min: 0.1,
          max: 0.9,
          step: 0.05,
          default: 0.5,
        },
      ],
    },
  };
  assert.equal(servesTask(detector, TASKS.DETECT_SPEECH), true);
  assert.equal(servesTask(detector, TASKS.TRANSCRIBE), false);
  assert.deepEqual(filterServicesByTask([detector, tokService], TASKS.DETECT_SPEECH), [detector]);

  // `slider` is a rendering hint only: the value logic is a number's.
  const schema = getParamSchema(detector);
  assert.deepEqual(buildDefaultValues(schema), { threshold: 0.5 });
  const clamped = coerceParamValues(schema, { threshold: "5" });
  assert.deepEqual(clamped.values, { threshold: 0.9 });
  assert.deepEqual(clamped.errors, {});
});

// --- cooperative cancellation (parity with the Python client's CancelScope) ---
// Nothing interrupts a handler; the request ends at the next point the handler
// looks. `progress()` is that point, which is what makes an existing service
// cancellable for free.

test("a cancel scope is quiet until the requester stops the request", () => {
  const flag = { cancelled: false };
  const scope = createCancelScope(() => flag.cancelled);
  assert.equal(scope.cancelled, false);
  scope.raiseIfCancelled(); // no-op

  flag.cancelled = true;
  assert.equal(scope.cancelled, true);
  assert.throws(() => scope.raiseIfCancelled(), ServiceCancelled);
});

test("critical() holds cancellation off until the block ends, and unwinds on a throw", async () => {
  // A write under way must finish, or the document is left half-written.
  const flag = { cancelled: true };
  const scope = createCancelScope(() => flag.cancelled);

  await scope.critical(async () => {
    scope.raiseIfCancelled(); // suppressed
    assert.equal(scope.cancelled, true); // still visible to a handler that asks
  });
  assert.throws(() => scope.raiseIfCancelled(), ServiceCancelled);

  // Nesting, and an exception inside must not leave cancellation wedged off.
  await scope.critical(async () => {
    await scope.critical(async () => scope.raiseIfCancelled());
    scope.raiseIfCancelled();
  });
  await assert.rejects(
    scope.critical(async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.throws(() => scope.raiseIfCancelled(), ServiceCancelled);
});
