// The French catalog: every file in ./fr, each an object of English message to
// its translation. Split by area only so that two people can work at once.
// Loaded on demand, so an English session never downloads it.
//
// The loss report's sentences (fr/losses.json) are left out: no screen of the
// app shows the report yet, and the converter loads them itself
// (its language.js). A screen of the app that shows the report adds them.
const files = import.meta.glob(['./fr/*.json', '!./fr/losses.json'], {
  eager: true,
  import: 'default',
});
export default Object.assign({}, ...Object.values(files));
