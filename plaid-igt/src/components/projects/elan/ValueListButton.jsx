// The Import card's download of what happens to every value (valueList.js).

import { useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { saveBlob } from '@ui/lib/download.js';
import { t } from '@ui/lib/i18n.js';
import { useHostWords } from './hostWords.js';
import { valueList } from './valueList.js';

/** @param tbl  useElanImport's state, with a build */
export const ValueListButton = ({ tbl }) => {
  const words = useHostWords();
  const [writing, setWriting] = useState(false);
  const Icon = writing ? Loader2 : Download;
  const save = async () => {
    setWriting(true);
    try {
      const parts = await valueList(tbl.files, tbl.build.outcomes, tbl.settings, words);
      saveBlob(new Blob(parts, { type: 'text/csv;charset=utf-8' }), 'values.csv');
    } finally {
      setWriting(false);
    }
  };
  return (
    <Button
      type="button"
      variant="link"
      size="sm"
      className="mt-2 h-auto p-0"
      data-value-list
      // The build is behind the settings while the tiers are worked out again.
      disabled={tbl.building || writing}
      onClick={save}
    >
      <Icon className={writing ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} aria-hidden />
      {t('Download list of values')}
    </Button>
  );
};
