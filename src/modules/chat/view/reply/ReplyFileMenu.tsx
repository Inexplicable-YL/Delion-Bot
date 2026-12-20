import { t as i18nT } from '../../../../core/protocol/i18n';
import { useQuery } from '@tanstack/react-query';
import { errorMessage } from '../../../../core/protocol/contract';
import { ContextMenuItem } from '../../../../ui/ContextMenu';
import { showToast } from '../../../../ui/Toast';
import { chatClient } from '../client';

export function ReplyFileMenu({
  sessionId,
  path,
  remote,
  directory,
}: {
  sessionId: string;
  path: string;
  remote: boolean;
  directory: boolean;
}) {
  const { data: hasVsCode } = useQuery({
    queryKey: ['chat', 'has-vs-code'],
    queryFn: () => chatClient.hasVsCode(undefined),
  });
  const file = { sessionId, path };
  const copy = (read: (input: typeof file) => Promise<string>) =>
    void read(file)
      .then((text) => navigator.clipboard.writeText(text))
      .catch((cause: unknown) =>
        showToast({
          variant: 'error',
          title: i18nT('chat.copy_failed'),
          description: errorMessage(cause),
        }),
      );
  const openFailed = (cause: unknown) =>
    showToast({
      variant: 'error',
      title: i18nT('chat.open_failed'),
      description: errorMessage(cause),
    });
  return (
    <>
      <ContextMenuItem onSelect={() => copy(chatClient.referenceFilePath)}>
        {i18nT('chat.copy_path')}
      </ContextMenuItem>
      {!directory && (
        <ContextMenuItem onSelect={() => copy(chatClient.readReferenceFile)}>
          {i18nT('chat.copy_file_contents')}
        </ContextMenuItem>
      )}
      {!remote && (
        <ContextMenuItem
          onSelect={() =>
            void (directory ? chatClient.openReferenceDirectory : chatClient.revealFile)(
              file,
            ).catch(openFailed)
          }
        >
          {window.nisyro?.platform === 'darwin'
            ? i18nT('chat.open_in_finder')
            : i18nT('chat.open_in_explorer')}
        </ContextMenuItem>
      )}
      {hasVsCode && (
        <ContextMenuItem onSelect={() => void chatClient.openInVsCode(file).catch(openFailed)}>
          {i18nT('chat.open_in_vs_code')}
        </ContextMenuItem>
      )}
    </>
  );
}
