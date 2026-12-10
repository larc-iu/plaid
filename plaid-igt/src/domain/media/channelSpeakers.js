// Moved to plaid-convert/src/igt/domain/media/channelSpeakers.js.
import { tm } from '../../../../plaid-ui/src/lib/i18n.js';
import { channelLabel as labelSaid } from '../../../../plaid-convert/src/igt/domain/media/channelSpeakers.js';

export * from '../../../../plaid-convert/src/igt/domain/media/channelSpeakers.js';

/** What a channel is called on screen, in the app's language. */
export const channelLabel = (index, speakers) => tm(labelSaid(index, speakers));
