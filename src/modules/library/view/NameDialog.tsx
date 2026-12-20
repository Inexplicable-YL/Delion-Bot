import { t as i18nT } from '../../../core/protocol/i18n';
import { useState, type FormEvent } from 'react';
import { ErrorText } from '../../../ui/Alert';
import { Button } from '../../../ui/Button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../../ui/Dialog';
import { Field } from '../../../ui/Field';
import { Input } from '../../../ui/Input';

export interface NameRequest {
  title: string;
  description: string;
  confirmLabel: string;
  initialName: string;
}

export function NameDialog({
  request,
  busy,
  error,
  onSubmit,
  onClose,
}: {
  request: NameRequest | null;
  busy: boolean;
  error: string | null;
  onSubmit: (name: string) => void;
  onClose: () => void;
}) {
  const [shownRequest, setShownRequest] = useState(request);
  const [name, setName] = useState(request?.initialName ?? '');
  if (request !== shownRequest) {
    setShownRequest(request);
    setName(request?.initialName ?? '');
  }
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) onSubmit(name.trim());
  };
  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogTitle>{i18nT(request?.title ?? '')}</DialogTitle>
        <DialogDescription>{i18nT(request?.description ?? '')}</DialogDescription>
        <form className="mt-4 grid gap-4" onSubmit={submit}>
          <Field label={i18nT('library.name')}>
            <Input
              aria-label={i18nT('library.name')}
              autoComplete="off"
              autoFocus
              onChange={(event) => setName(event.target.value)}
              required
              value={name}
            />
          </Field>
          {error && <ErrorText size="sm">{error}</ErrorText>}
          <div className="flex justify-end gap-2">
            <Button disabled={busy} onClick={onClose} variant="secondary">
              {i18nT('library.cancel')}
            </Button>
            <Button disabled={busy || !name.trim()} type="submit" variant="accent">
              {i18nT(request?.confirmLabel ?? '')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
