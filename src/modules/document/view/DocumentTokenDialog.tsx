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
          <DialogClose aria-label="关闭 MinerU Token 配置" />
        </DialogHeader>
        <DialogDescription>
          文档读取会把文档上传到 MinerU 解析。Token 加密保存在本机，保存后自动启用文档读取。
          <a
            className="mt-1 block w-fit text-accent-ink underline-offset-4 hover:underline"
            href={TOKEN_PAGE}
            rel="noreferrer"
            target="_blank"
          >
            前往 MinerU 创建 Token ↗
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
              placeholder={configured ? '已配置，粘贴新 Token 可替换' : '粘贴 MinerU Token'}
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
                移除 Token
              </Button>
            )}
            <Button
              disabled={pending}
              onClick={() => onOpenChange(false)}
              type="button"
              variant="secondary"
            >
              取消
            </Button>
            <Button disabled={pending || !token.trim()} type="submit" variant="accent">
              {save.isPending ? '正在验证…' : '验证并保存'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
