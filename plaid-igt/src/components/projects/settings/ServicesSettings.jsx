import { TASKS } from '@larc-iu/plaid-client';
import { ServiceDefaultsSettings } from '@ui/components/shared/ServiceDefaultsSettings.jsx';
import { fieldIdsOf, fieldNamesOf, fieldRolesOf } from '@/domain/fieldInventory';
import {
  BUILTIN_TOKENIZE_RULE_BASED,
  BUILTIN_DETECT_SPEECH_SILERO,
} from '@/domain/serviceDefaults';
import { msg } from '@ui/lib/i18n.js';

// The app's service integration spots: each is a place in the UI where an
// external service can be plugged in, keyed by the task vocabulary services
// declare in their extras. Built-ins are always-available local
// implementations a default may also point at.
const SPOTS = [
  {
    key: TASKS.TOKENIZE,
    label: msg('Tokenization'),
    description: msg('Splits the baseline text into sentences and words (the Tokenize tab).'),
    builtins: [{ name: BUILTIN_TOKENIZE_RULE_BASED, label: msg('Rule-based punctuation') }],
  },
  {
    key: TASKS.TRANSCRIBE,
    label: msg('Transcription (ASR)'),
    description: msg('Transcribes and time-aligns audio on the Media tab.'),
    builtins: [],
  },
  {
    key: TASKS.DETECT_SPEECH,
    label: msg('Speech detection'),
    description: msg('Proposes segments from the speech in a recording (the Media tab).'),
    builtins: [{ name: BUILTIN_DETECT_SPEECH_SILERO, label: msg('Silero, in the browser') }],
  },
  {
    key: TASKS.TRANSLATE,
    label: msg('Translation'),
    description: msg('Proposes a free translation for each sentence (Auto-analyze).'),
    builtins: [],
  },
  {
    key: TASKS.ANALYZE,
    label: msg('Analysis (segmentation + glosses)'),
    description: msg('Proposes morpheme segmentation and glosses for words (Auto-analyze).'),
    builtins: [],
  },
  {
    key: TASKS.LINK_VOCAB,
    label: msg('Auto-link vocabulary'),
    description: msg('Proposes vocabulary links for unlinked words/morphemes (Auto-analyze).'),
    builtins: [],
  },
];

// Every tagger is offered in Auto-analyze, one step each, so there is no
// default to choose.
const SPOTS_WITHOUT_DEFAULT = [
  {
    key: TASKS.TAG,
    label: msg('Tagging'),
    description: msg('Each fills one field, as its own step in Auto-analyze.'),
  },
];

// Project-level Services settings. The registry, the spot cards and the saving
// are shared with plaid-ud; what is this app's is the list of spots.
export const ServicesSettings = ({ projectId, client }) => (
  <ServiceDefaultsSettings
    showConfidence
    fieldsOf={fieldNamesOf}
    fieldRolesOf={fieldRolesOf}
    fieldIdsOf={fieldIdsOf}
    projectId={projectId}
    client={client}
    spots={SPOTS}
    spotsWithoutDefault={SPOTS_WITHOUT_DEFAULT}
  />
);
