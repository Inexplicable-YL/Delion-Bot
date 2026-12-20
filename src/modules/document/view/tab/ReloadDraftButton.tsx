import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import { ConfirmDialog } from '../../../../ui/Dialog';

export function ReloadDraftButton({ onReload }: { onReload: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="ml-3 underline" onClick={() => setOpen(true)}>
        {i18nT('document.reload_disk_version')}
      </button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={i18nT('document.reload_disk_version')}
        description={i18nT('document.reloading_will_discard_current')}
        confirmLabel={i18nT('document.discard_draft_and_reload')}
        destructive
        onConfirm={() => {
          setOpen(false);
          onReload();
        }}
      />
    </>
  );
}
