/** A morpheme's display form: the user-editable metadata.form when the key
 * exists (it may legitimately be ''), else the raw baseline content. */
export const morphFormOf = (m) => {
  const meta = m?.metadata;
  if (meta && Object.prototype.hasOwnProperty.call(meta, 'form')) return meta.form ?? '';
  return m?.content ?? '';
};
