// The text of every file a built-in rule's version hashes, by its path in the
// repository (builtinSources.json names which files each rule's are), as the
// bundle holds it. A module of its own, loaded the first time a rule stamps,
// so the page does not carry this text until a rule runs.

import s0 from '../../../plaid-client-js/src/ids.js?raw';
import s1 from '../../../plaid-convert/src/client/entryForms.js?raw';
import s2 from '../../../plaid-convert/src/client/ids.js?raw';
import s3 from '../../../plaid-convert/src/client/provenance.js?raw';
import s4 from '../../../plaid-convert/src/client/roles.js?raw';
import s5 from '../../../plaid-convert/src/igt/domain/affixMarkers.js?raw';
import s6 from '../../../plaid-convert/src/igt/domain/fieldNames.js?raw';
import s7 from '../../../plaid-convert/src/igt/domain/igtConfig.js?raw';
import s8 from '../../../plaid-convert/src/igt/domain/mutations/equalsRule.js?raw';
import s9 from '../../../plaid-convert/src/igt/domain/mwe.js?raw';
import s10 from '../../../plaid-convert/src/igt/domain/tagsets.js?raw';
import s11 from '../../../plaid-convert/src/igt/domain/virtualMorpheme.js?raw';
import s12 from '../../../plaid-convert/src/igt/domain/vocabDictionary.js?raw';
import s13 from '../../../plaid-convert/src/igt/domain/vocabFields.js?raw';
import s14 from '../../../plaid-convert/src/igt/domain/vocabLookup.js?raw';
import s15 from '../../../plaid-convert/src/igt/domain/zeroMorph.js?raw';
import s16 from '../../../plaid-convert/src/igt/view/order.js?raw';
import s17 from '../../../plaid-convert/src/messages.js?raw';
import s18 from '../../../plaid-convert/src/ui/domain/collation.js?raw';
import s19 from '../../../plaid-convert/src/ui/domain/glossCase.js?raw';
import s20 from '../../../plaid-convert/src/ui/domain/igtWordBreaks.js?raw';
import s21 from '../../../plaid-convert/src/ui/domain/morphemes.js?raw';
import s22 from '../../../plaid-convert/src/ui/domain/punctuationClasses.js?raw';
import s23 from '../../../plaid-convert/src/ui/lib/unicodeRanges.js?raw';
import s24 from './affixMarkers.js?raw';
import s25 from './analysisMemory.js?raw';
import s26 from './analysisSuggest.js?raw';
import s27 from './autoLink.js?raw';
import s28 from './igtConfig.js?raw';
import s29 from './mutations/analysisCopy.js?raw';
import s30 from './mutations/equalsRule.js?raw';
import s31 from './mutations/spans.js?raw';
import s32 from './mutations/vocab.js?raw';
import s33 from './mwe.js?raw';
import s34 from './precedent.js?raw';
import s35 from './virtualMorpheme.js?raw';
import s36 from './vocabDictionary.js?raw';
import s37 from './vocabLookup.js?raw';
import s38 from './wordLink.js?raw';
import s40 from './zeroMorph.js?raw';
import s41 from '../../../plaid-ui/src/domain/collation.js?raw';
import s42 from '../../../plaid-ui/src/domain/morphemes.js?raw';
import s43 from '../../../plaid-ui/src/domain/pendingIds.js?raw';
import s44 from '../../../plaid-ui/src/domain/setupGuard.js?raw';
import s39 from '../../../plaid-ui/src/domain/writeLabel.js?raw';
import s45 from '../../../plaid-ui/src/lib/i18n.js?raw';
import s46 from '../../../plaid-ui/src/lib/i18nMarkup.js?raw';
import s47 from '../../../plaid-convert/src/igt/domain/iso639.js?raw';
import s48 from './blankValue.js?raw';
import s49 from './lowerForm.js?raw';
import s50 from '../../../plaid-convert/src/ui/domain/pieces.js?raw';
import s51 from './mutations/morphemeRows.js?raw';
import s52 from '../../../plaid-ui/src/domain/pieces.js?raw';
import s53 from '../../../plaid-convert/src/igt/domain/morphForm.js?raw';

export const SOURCE_TEXTS = {
  'plaid-client-js/src/ids.js': s0,
  'plaid-convert/src/client/entryForms.js': s1,
  'plaid-convert/src/client/ids.js': s2,
  'plaid-convert/src/client/provenance.js': s3,
  'plaid-convert/src/client/roles.js': s4,
  'plaid-convert/src/igt/domain/affixMarkers.js': s5,
  'plaid-convert/src/igt/domain/fieldNames.js': s6,
  'plaid-convert/src/igt/domain/iso639.js': s47,
  'plaid-convert/src/igt/domain/igtConfig.js': s7,
  'plaid-convert/src/igt/domain/morphForm.js': s53,
  'plaid-convert/src/igt/domain/mutations/equalsRule.js': s8,
  'plaid-convert/src/igt/domain/mwe.js': s9,
  'plaid-convert/src/igt/domain/tagsets.js': s10,
  'plaid-convert/src/igt/domain/virtualMorpheme.js': s11,
  'plaid-convert/src/igt/domain/vocabDictionary.js': s12,
  'plaid-convert/src/igt/domain/vocabFields.js': s13,
  'plaid-convert/src/igt/domain/vocabLookup.js': s14,
  'plaid-convert/src/igt/domain/zeroMorph.js': s15,
  'plaid-convert/src/igt/view/order.js': s16,
  'plaid-convert/src/messages.js': s17,
  'plaid-convert/src/ui/domain/collation.js': s18,
  'plaid-convert/src/ui/domain/glossCase.js': s19,
  'plaid-convert/src/ui/domain/igtWordBreaks.js': s20,
  'plaid-convert/src/ui/domain/morphemes.js': s21,
  'plaid-convert/src/ui/domain/pieces.js': s50,
  'plaid-convert/src/ui/domain/punctuationClasses.js': s22,
  'plaid-convert/src/ui/lib/unicodeRanges.js': s23,
  'plaid-igt/src/domain/affixMarkers.js': s24,
  'plaid-igt/src/domain/analysisMemory.js': s25,
  'plaid-igt/src/domain/analysisSuggest.js': s26,
  'plaid-igt/src/domain/autoLink.js': s27,
  'plaid-igt/src/domain/blankValue.js': s48,
  'plaid-igt/src/domain/igtConfig.js': s28,
  'plaid-igt/src/domain/lowerForm.js': s49,
  'plaid-igt/src/domain/mutations/analysisCopy.js': s29,
  'plaid-igt/src/domain/mutations/equalsRule.js': s30,
  'plaid-igt/src/domain/mutations/morphemeRows.js': s51,
  'plaid-igt/src/domain/mutations/spans.js': s31,
  'plaid-igt/src/domain/mutations/vocab.js': s32,
  'plaid-igt/src/domain/mwe.js': s33,
  'plaid-igt/src/domain/precedent.js': s34,
  'plaid-igt/src/domain/virtualMorpheme.js': s35,
  'plaid-igt/src/domain/vocabDictionary.js': s36,
  'plaid-igt/src/domain/vocabLookup.js': s37,
  'plaid-igt/src/domain/wordLink.js': s38,
  'plaid-igt/src/domain/zeroMorph.js': s40,
  'plaid-ui/src/domain/collation.js': s41,
  'plaid-ui/src/domain/morphemes.js': s42,
  'plaid-ui/src/domain/pendingIds.js': s43,
  'plaid-ui/src/domain/pieces.js': s52,
  'plaid-ui/src/domain/setupGuard.js': s44,
  'plaid-ui/src/domain/writeLabel.js': s39,
  'plaid-ui/src/lib/i18n.js': s45,
  'plaid-ui/src/lib/i18nMarkup.js': s46,
};
