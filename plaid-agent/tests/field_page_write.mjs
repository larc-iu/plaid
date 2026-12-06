// igt's own write of an approved plan of new fields (plaid-igt
// domain/fieldPlan.js `writeFieldPlan`), run against a live core with the
// approver's token, the way the assistant adapter's `writeFirst` runs it:
// the fields made, then every field's rules put in force. The tests of
// approval use it so they test the write users run (page_write.py).
//
// Reads {url, token, projectId, ops, operation} as JSON on stdin and writes
// {wrote} or {error, status} to stdout.
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
// plaid-igt's domain imports through the app's `@ui` alias, as vite maps it.
const UI = resolve(HERE, '../../plaid-ui/src');
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@ui/')) {
      return next(pathToFileURL(resolve(UI, specifier.slice(4))).href, context);
    }
    return next(specifier, context);
  },
});

const DOMAIN = resolve(HERE, '../../plaid-igt/src/domain');
const { writeFieldPlan } = await import(`${DOMAIN}/fieldPlan.js`);
const { declareIgtRules } = await import(`${DOMAIN}/igtConstraints.js`);
const { PlaidClient } = await import(resolve(HERE, '../../plaid-client-js/src/index.js'));
const { transformResponse } = await import(resolve(HERE, '../../plaid-client-js/src/transforms.js'));

let input = '';
for await (const chunk of process.stdin) input += chunk;
const { url, token, projectId, ops: sent, operation } = JSON.parse(input);
// The plan's ops as the page reads them off the record: camelCased.
const ops = transformResponse(sent);
const client = new PlaidClient(url, token);

let out;
try {
  const wrote = await writeFieldPlan(client, projectId, { ops }, operation ?? null);
  // putRulesInForce (plaid-igt settings/putRulesInForce.js) without its
  // notice: the fields have landed whatever it answers.
  if (wrote) {
    await declareIgtRules(client, projectId, { fieldsOnly: true, repair: false }).catch((error) =>
      console.error('Could not put the field rules in force:', error.message),
    );
  }
  out = { wrote };
} catch (error) {
  out = { error: error.message, status: error.cause?.status ?? error.status ?? null };
}
process.stdout.write(JSON.stringify(out));
