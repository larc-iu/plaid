// A project's document fields: what its maintainers declared under
// Settings > Annotation > Document metadata (config.igt.documentMetadata).
import { isReservedMetadataKey } from '@larc-iu/plaid-client';
import { readDocumentMetadata } from './igtConfig.js';

/** The declared fields, `[{name, tagset?, inList?}]`, in their order. */
export const documentFields = (config) =>
  // `plaid` and the provenance keys are Plaid's own, never a field's value.
  (readDocumentMetadata(config) || []).filter((field) => !isReservedMetadataKey(field.name));

/** The names of the fields the project shows as columns of its document list. */
export const listedDocumentFields = (config) =>
  documentFields(config)
    .filter((field) => field.inList === true)
    .map((field) => field.name);
