import { useState } from 'react';
import { ConfirmDialog } from '../../../../ui/Dialog';

export function ReloadDraftButton({ onReload }: { onReload: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="ml-3 underline" onClick={() => setOpen(true)}>
        重新载入磁盘版本
      </button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="重新载入磁盘版本"
        description="重新载入会丢弃当前未保存的草稿。"
        confirmLabel="丢弃草稿并重新载入"
        destructive
        onConfirm={() => {
          setOpen(false);
          onReload();
        }}
      />
    </>
  );
}
