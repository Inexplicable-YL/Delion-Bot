import { getLocale, t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpTrayIcon,
  ChatBubbleLeftIcon,
  DocumentPlusIcon,
  DocumentTextIcon,
  PencilIcon,
  PlusIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { errorMessage } from '../../../../core/protocol/contract';
import { Button } from '../../../../ui/Button';
import { Card } from '../../../../ui/Card';
import { cn } from '../../../../ui/cn';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../../../../ui/Dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  useAfterMenuClose,
} from '../../../../ui/DropdownMenu';
import { IconButton } from '../../../../ui/IconButton';
import { SegmentedControl } from '../../../../ui/SegmentedControl';
import { Textarea } from '../../../../ui/Textarea';
import { showToast } from '../../../../ui/Toast';
import { useNow } from '../../../../ui/use-now';
import type { WorkspaceEntry } from '../../../workspace/contract';
import { localPathsOf } from '../../../workspace/view';
import { explorerDragType } from '../../../../ui/Explorer';
import { useChatTabSource } from '../ChatSource';
import { useChatDisplay } from '../display-settings';
import { chatClient } from '../client';
import { useSessions } from './sessions';

const standardPanels = ['suggestions', 'instructions', 'files'] as const;
const historyPanels = ['suggestions', 'recent', 'instructions', 'files'] as const;
const labels = {
  suggestions: 'chat.suggestions',
  recent: 'chat.recently',
  instructions: 'chat.description_2',
  files: 'chat.file',
};

function formatSessionTime(value: string, now: number) {
  const date = new Date(value);
  const minutes = Math.floor((now - date.getTime()) / 60_000);
  if (minutes < 1) return i18nT('chat.just_now');
  if (minutes < 60) return i18nT('chat.minutes_ago', { value0: minutes });
  if (minutes < 1_440) return i18nT('chat.hours_ago', { value0: Math.floor(minutes / 60) });
  if (minutes < 10_080) return i18nT('chat.days_ago', { value0: Math.floor(minutes / 1_440) });
  return date.toLocaleDateString(getLocale());
}

export function ProjectSetup({
  project,
  onOpenSession,
}: {
  project: WorkspaceEntry;
  onOpenSession: (sessionId: string) => void;
}) {
  const { workbench } = useChatTabSource();
  const queryClient = useQueryClient();
  const { defer, onCloseAutoFocus } = useAfterMenuClose();
  const sessions = useSessions((state) => state.lists[project.id]);
  const recent = sessions?.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 3);
  const showSuggestions = useChatDisplay((state) => state.projectSuggestions);
  const available = recent?.length ? historyPanels : standardPanels;
  const panels = available.filter((item) => showSuggestions || item !== 'suggestions');
  const [selectedPanel, setPanel] = useState<(typeof historyPanels)[number]>('suggestions');
  const panel = panels.includes(selectedPanel) ? selectedPanel : panels[0]!;
  const now = useNow(60_000, panel === 'recent');
  const [draft, setDraft] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const queryKey = ['chat', 'project-context', project.id];
  const context = useQuery({ queryKey, queryFn: () => chatClient.projectContext(project.id) });
  const instruction = context.data?.instruction;
  const references = context.data?.files ?? [];
  const save = useMutation({
    mutationFn: (instruction: string) =>
      chatClient.setProjectInstruction({ projectId: project.id, instruction }),
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKey, saved);
      setDraft(null);
      showToast({ variant: 'success', title: i18nT('chat.saved_project_description') });
    },
    onError: (error) =>
      showToast({
        variant: 'error',
        title: i18nT('chat.failed_to_save_description'),
        description: errorMessage(error),
      }),
  });
  const files = useMutation({
    mutationFn: (
      action:
        | Parameters<typeof chatClient.addProjectFiles>[0]['files']
        | { kind: 'remove'; path: string },
    ) =>
      action.kind === 'remove'
        ? chatClient.removeProjectFile({ projectId: project.id, path: action.path })
        : chatClient.addProjectFiles({ projectId: project.id, files: action }),
    onSuccess: (saved) => queryClient.setQueryData(queryKey, saved),
    onError: (error) =>
      showToast({
        variant: 'error',
        title: i18nT('chat.failed_to_update_project'),
        description: errorMessage(error),
      }),
  });
  const suggestions = [
    {
      panel: 'instructions',
      title: instruction ? i18nT('chat.view_instructions') : i18nT('chat.add_description'),
      description: i18nT('chat.tell_the_agent_how_2'),
    },
    {
      panel: 'files',
      title: project.remoteId ? i18nT('chat.reference_project_files') : i18nT('chat.add_files'),
      description: i18nT('chat.provide_project_information_to'),
    },
  ] as const;

  return (
    <section
      aria-label={i18nT('chat.project_settings')}
      className="@container min-w-0 space-y-app-gap pl-1"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          aria-label={i18nT('chat.project_settings_panel')}
          className="[&>button]:px-4"
          labels={{
            suggestions: i18nT(labels.suggestions),
            recent: i18nT(labels.recent),
            instructions: i18nT(labels.instructions),
            files: i18nT(labels.files),
          }}
          options={panels}
          value={panel}
          onChange={setPanel}
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton
              aria-label={i18nT('chat.add_context')}
              title={i18nT('chat.add_context')}
              size="md"
            >
              <PlusIcon />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-40" onCloseAutoFocus={onCloseAutoFocus}>
            <DropdownMenuLabel>{i18nT('chat.add_context')}</DropdownMenuLabel>
            <DropdownMenuItem
              disabled={Boolean(project.remoteId) || files.isPending}
              onSelect={() =>
                defer(() => {
                  setPanel('files');
                  files.mutate({ kind: 'pick' });
                })
              }
            >
              <DocumentPlusIcon />
              {i18nT('chat.file')}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={instruction === undefined}
              onSelect={() => defer(() => setDraft(instruction ?? ''))}
            >
              <PencilIcon />
              {i18nT('chat.description_2')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="relative">
        <div className="grid max-w-108 grid-cols-2 gap-3">
          {panel === 'suggestions' ? (
            suggestions.map(({ panel, title, description }) => (
              <Card
                asChild
                key={panel}
                className="group aspect-4/3 min-w-0 text-left hover:shadow-raised"
              >
                <button type="button" className="flex flex-col" onClick={() => setPanel(panel)}>
                  <div
                    aria-hidden
                    className="relative flex h-8 w-full shrink-0 items-end overflow-hidden border-b border-line bg-page px-3 @xs:h-12 @sm:h-16 @sm:px-5"
                  >
                    <div className="absolute inset-x-4 bottom-0 h-full origin-bottom -rotate-3 rounded-t-control bg-fill shadow-hairline @sm:inset-x-6 @sm:h-14" />
                    <div className="relative grid h-full w-full min-w-0 translate-y-1 content-start gap-1 rounded-t-control bg-surface px-2 pt-1.5 text-ink-2 shadow-card transition-transform duration-fast group-hover:translate-y-0 motion-reduce:transition-none @sm:h-14">
                      {panel === 'instructions' ? (
                        <>
                          <p className="border-b border-line pb-1 text-ui-caption text-ink">
                            {i18nT('chat.project_description')}
                          </p>
                          <p className="truncate text-ui-caption">
                            {instruction || i18nT('chat.state_the_conclusion_first')}
                          </p>
                          <div className="h-1 w-2/3 rounded-pill bg-fill" />
                        </>
                      ) : (
                        <>
                          <div className="flex min-w-0 items-center gap-1.5 rounded-chip bg-field p-1 text-ui-caption">
                            <span className="shrink-0 rounded-chip bg-fill px-1.5 text-ink">
                              {i18nT('chat.documentation')}
                            </span>
                            <span className="truncate text-ink">
                              {references[0]?.split(/[\\/]/).at(-1) ||
                                i18nT('chat.project_information')}
                            </span>
                          </div>
                          <div className="h-1 w-full rounded-pill bg-fill" />
                          <div className="h-1 w-3/4 rounded-pill bg-field" />
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-1 flex-col justify-center gap-1 px-2 py-1 @xs:px-3 @xs:py-2">
                    <p className="text-ui-title-3 text-ink">{title}</p>
                    <p className="line-clamp-2 text-ui-callout text-ink-2">{description}</p>
                  </div>
                </button>
              </Card>
            ))
          ) : (
            <div aria-hidden className="aspect-4/3" />
          )}
        </div>

        {panel === 'recent' && (
          <ul
            aria-label={i18nT('chat.recent_conversations')}
            className="absolute inset-0 space-y-1 overflow-y-auto"
          >
            {recent?.map((session) => (
              <li key={session.id}>
                <Button
                  variant="ghost"
                  className="w-full min-w-0 justify-start rounded-control text-left"
                  title={session.title}
                  onClick={() => onOpenSession(session.id)}
                >
                  <ChatBubbleLeftIcon aria-hidden className="text-ink-2" />
                  <span className="min-w-0 flex-1 truncate">
                    {session.title || i18nT('chat.new_chat')}
                  </span>
                  <time
                    dateTime={session.updatedAt}
                    className="shrink-0 text-ui-subhead text-ink-2"
                  >
                    {formatSessionTime(session.updatedAt, now)}
                  </time>
                </Button>
              </li>
            ))}
          </ul>
        )}

        {panel === 'instructions' && (
          <div className="absolute inset-0 flex flex-col">
            {context.isError ? (
              <p role="alert" className="px-3 py-2 text-ui-callout text-ink-2">
                {i18nT('chat.failed_to_read_project')}
              </p>
            ) : instruction === undefined ? (
              <p role="status" className="px-3 py-2 text-ui-callout text-ink-2">
                {i18nT('chat.reading_instructions')}
              </p>
            ) : (
              <>
                <Button
                  variant="ghost"
                  className="min-h-row-regular w-full justify-start gap-2 whitespace-normal rounded-control text-left text-ui-body"
                  onClick={() => setDraft(instruction)}
                >
                  <PencilIcon />{' '}
                  {instruction
                    ? i18nT('chat.edit_project_description')
                    : i18nT('chat.add_instructions_to_tell')}
                </Button>
                {instruction && (
                  <p className="min-h-0 overflow-y-auto wrap-anywhere whitespace-pre-wrap px-3 py-2 text-ui-body text-ink-2">
                    {instruction}
                  </p>
                )}
              </>
            )}
          </div>
        )}

        {panel === 'files' && (
          <div
            className={cn(
              'absolute inset-0 flex flex-col rounded-card',
              dragging && 'bg-accent-tint',
            )}
            onDragOver={(event) => {
              if (
                !event.dataTransfer.types.some(
                  (type) => type === 'Files' || type === explorerDragType,
                )
              )
                return;
              event.preventDefault();
              if (project.remoteId || files.isPending) return;
              event.dataTransfer.dropEffect = 'copy';
              setDragging(true);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                setDragging(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setDragging(false);
              if (project.remoteId || files.isPending) return;
              const entry = event.dataTransfer.getData(explorerDragType);
              if (entry) files.mutate({ kind: 'entry', id: entry });
              else {
                const paths = localPathsOf([...event.dataTransfer.files]);
                if (paths.length) files.mutate({ kind: 'paths', paths });
              }
            }}
          >
            {project.remoteId ? (
              <p className="px-3 py-2 text-ui-callout text-ink-2">
                {i18nT('chat.remote_projects_can_directly')}
              </p>
            ) : context.data && !references.length ? (
              <Button
                variant="ghost"
                className={cn(
                  'h-full w-full flex-col gap-2 whitespace-normal rounded-card border border-dashed border-line-strong p-card-ui',
                  dragging && 'border-accent-ink text-ink',
                )}
                disabled={files.isPending}
                onClick={() => files.mutate({ kind: 'pick' })}
              >
                <ArrowUpTrayIcon aria-hidden className="size-6" />
                <span>
                  {files.isPending ? i18nT('chat.adding_files') : i18nT('chat.drag_and_drop_files')}
                </span>
              </Button>
            ) : null}
            {references.length ? (
              <ul
                aria-label={i18nT('chat.project_file_reference')}
                className="grid min-h-0 w-full gap-1 overflow-y-auto py-1 scrollbar-none"
              >
                {references.map((path) => {
                  const name = path.split(/[\\/]/).at(-1);
                  return (
                    <li key={path} className="flex min-w-0 items-center gap-1">
                      <Button
                        variant="ghost"
                        className="min-w-0 flex-1 justify-start rounded-control text-left"
                        title={path}
                        onClick={() => workbench.openDocument(path)}
                      >
                        <DocumentTextIcon aria-hidden />
                        <span className="truncate">{name}</span>
                      </Button>
                      <IconButton
                        aria-label={i18nT('chat.remove_reference') + name}
                        disabled={files.isPending}
                        onClick={() => files.mutate({ kind: 'remove', path })}
                        size="md"
                      >
                        <XMarkIcon />
                      </IconButton>
                    </li>
                  );
                })}
              </ul>
            ) : context.isError ? (
              <p role="alert" className="text-ui-callout text-ink-2">
                {i18nT('chat.failed_to_read_file')}
              </p>
            ) : null}
          </div>
        )}
      </div>
      <Dialog
        open={draft !== null}
        onOpenChange={(open) => {
          if (!open && !save.isPending) setDraft(null);
        }}
      >
        {draft !== null && (
          <DialogContent size="lg">
            <DialogTitle>{i18nT('chat.set_project_description')}</DialogTitle>
            <DialogDescription>{i18nT('chat.these_instructions_apply_to')}</DialogDescription>
            <form
              className="mt-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (!save.isPending && draft.trim() !== instruction) save.mutate(draft);
              }}
            >
              <Textarea
                aria-label={i18nT('chat.project_description')}
                className="min-h-44 resize-y"
                value={draft}
                maxLength={2000}
                placeholder={i18nT('chat.for_example_first_state')}
                disabled={save.isPending}
                onChange={(event) => setDraft(event.target.value)}
              />
              <DialogFooter>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={save.isPending}
                  onClick={() => setDraft(null)}
                >
                  {i18nT('chat.cancel')}
                </Button>
                <Button
                  size="sm"
                  type="submit"
                  variant="accent"
                  disabled={draft.trim() === instruction || save.isPending}
                >
                  {save.isPending ? i18nT('chat.saving') : i18nT('chat.saving_instructions')}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
}
