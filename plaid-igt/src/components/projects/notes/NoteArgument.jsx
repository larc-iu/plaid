import { Pencil } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { SafeMarkdown } from '@ui/components/shared/markdown.jsx';
import { Suspended } from '@ui/components/shared/Suspended';
import { lazyNamed } from '@ui/lib/lazyNamed';
import { t } from '@ui/lib/i18n.js';
import { IconButton } from './NoteSearch.jsx';

// The guideline editor, and so its Markdown. It is the only thing here that
// loads Tiptap, so it waits until someone writes.
const GuidelineEditor = lazyNamed(
  () => import('@ui/components/guidelines/GuidelineEditor.jsx'),
  'GuidelineEditor',
);

/** A claim's argument, read or written. Typing is kept as it is made. */
export const NoteArgument = ({ value, writing, onWrite, onChange }) => {
  if (writing) {
    return (
      <div className="flex flex-col gap-2">
        <Suspended>
          <GuidelineEditor value={value} onChange={onChange} compact />
        </Suspended>
        <div>
          <Button size="sm" onClick={() => onWrite(false)}>
            {t('Done')}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-3">
      <SafeMarkdown className="min-w-0 max-w-3xl flex-1">{value}</SafeMarkdown>
      <IconButton icon={Pencil} label={t('Edit')} onClick={() => onWrite(true)} />
    </div>
  );
};
