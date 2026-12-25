import { EXPORT_FORMATS } from '@/export/presets';
import { t } from '@ui/lib/i18n.js';

/** The name of an export format as the screens say it, its id when the app has none. */
export const formatLabel = (id) => {
  const label = EXPORT_FORMATS.find((f) => f.id === id)?.label;
  return label ? t(label) : id;
};
