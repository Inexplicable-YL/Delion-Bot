import { t as i18nT } from '../../../core/protocol/i18n';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '../../../core/protocol/contract';
import { Button } from '../../../ui/Button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../ui/Dialog';
import { Field } from '../../../ui/Field';
import { Input } from '../../../ui/Input';
import { documentClient } from './client';

const TOKEN_PAGE = 'https://mineru.net/apiManage/token';

export function DocumentTokenDialog({
  configured,
  open,
  onOpenChange,
}: {
  configured: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [token, setToken] = useState('');
  const close = async () => {
    await queryClient.invalidateQueries({ queryKey: ['capabilities', 'skills'] });
    setToken('');
    onOpenChange(false);
  };
  const save = useMutation({
    mutationFn: () => documentClient.saveReaderToken(token),
    onSuccess: close,
  });
  const remove = useMutation({
    mutationFn: () => documentClient.removeReaderToken(),
    onSuccess: close,
  });
  const pending = save.isPending || remove.isPending;
  const error = save.error ?? remove.error;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>MinerU Token</DialogTitle>
          <DialogClose aria-label={i18nT('document.close_mineru_token_configuration')} />
        </DialogHeader>
        <DialogDescription>
          {i18nT('document.document_reading_will_upload')}

          <a
            className="mt-1 block w-fit text-accent-ink underline-offset-4 hover:underline"
            href={TOKEN_PAGE}
            rel="noreferrer"
            target="_blank"
          >
            {i18nT('document.go_to_mineru_to')}
          </a>
        </DialogDescription>
        <form
          className="mt-4 grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!pending && token.trim()) save.mutate();
          }}
        >
          <Field label="Token" error={error ? errorMessage(error) : undefined}>
            <Input
              aria-label="MinerU Token"
              autoComplete="off"
              autoFocus
              disabled={pending}
              placeholder={
                configured
                  ? i18nT('document.already_configured_paste_the')
                  : i18nT('document.paste_mineru_token')
              }
              type="password"
              value={token}
              onChange={(event) => {
                setToken(event.target.value);
                if (save.isError) save.reset();
              }}
            />
          </Field>
          <DialogFooter className="mt-0">
            {configured && (
              <Button
                className="mr-auto"
                disabled={pending}
                onClick={() => remove.mutate()}
                type="button"
                variant="ghost"
              >
                {i18nT('document.remove_token')}
              </Button>
            )}
            <Button
              disabled={pending}
              onClick={() => onOpenChange(false)}
              type="button"
              variant="secondary"
            >
              {i18nT('document.cancel')}
            </Button>
            <Button disabled={pending || !token.trim()} type="submit" variant="accent">
              {save.isPending ? i18nT('document.verifying') : i18nT('document.verify_and_save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
