import { t as i18nT } from '../../../../core/protocol/i18n';
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftIcon, ClockIcon } from '@heroicons/react/24/outline';
import { errorMessage } from '../../../../core/protocol/contract';
import { ErrorText } from '../../../../ui/Alert';
import { cn } from '../../../../ui/cn';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '../../../../ui/Dialog';
import { FileIcon } from '../../../../ui/FileIcon';
import { IconButton } from '../../../../ui/IconButton';
import { SearchInput } from '../../../../ui/SearchInput';
import { Spinner } from '../../../../ui/Spinner';
import type { reviewClient } from '../client';
import { fileTimelineFilesQuery, fileTimelineQuery } from '../queries';
import { timelineEntryName, timelineEntryTime } from '../tab/tab-id';
import { basenameOf } from '../file-paths';

type HistoryFile = Awaited<ReturnType<typeof reviewClient.fileTimelineFiles>>[number];

type Option = {
  id: string;
  label: string;
  details: string;
  status?: string;
  at?: string;
  agent?: boolean;
  select?: () => void;
};

export function FileTimelineRestorePicker({
  onClose,
  onRestore,
}: {
  onClose: () => void;
  onRestore: (
    version: { sessionId: string; path: string; eventId: string },
    deleted: boolean,
  ) => void;
}) {
  const [file, setFile] = useState<HistoryFile | null>(null);
  const [fileSearch, setFileSearch] = useState('');
  const [versionSearch, setVersionSearch] = useState('');
  const [activeId, setActiveId] = useState<string | null>(null);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const files = useQuery(fileTimelineFilesQuery());
  const versions = useQuery(fileTimelineQuery(file?.file ?? null));
  const query = file ? versions : files;
  const search = file ? versionSearch : fileSearch;
  const placeholder = file
    ? i18nT('review.search_for_version_name')
    : i18nT('review.search_a_file_name');
  const fileLocation = file && `${file.title} · ${file.path.slice('share/'.length)}`;

  const chooseFile = (next: HistoryFile | null) => {
    setFile(next);
    setVersionSearch('');
    setActiveId(null);
    input.current?.focus();
    if (list.current) list.current.scrollTop = 0;
  };
  const timeline = versions.data;
  const options: Option[] = file
    ? (timeline?.entries.map((entry) => ({
        id: entry.fromEventId,
        label: timelineEntryName(entry),
        details: timelineEntryTime(entry.at),
        status: !entry.exists
          ? i18nT('review.deleted')
          : !entry.restorable
            ? i18nT('review.content_not_saved')
            : undefined,
        at: entry.at,
        agent: entry.source.kind === 'agent',
        select:
          entry.exists && entry.restorable
            ? () =>
                onRestore(
                  { sessionId: timeline.sessionId, path: timeline.path, eventId: entry.toEventId },
                  file.deleted,
                )
            : undefined,
      })) ?? [])
    : (files.data ?? []).map((file) => {
        const directory = file.path.slice('share/'.length, file.path.lastIndexOf('/'));
        return {
          id: file.file,
          label: basenameOf(file.path),
          details: directory ? `${file.title} · ${directory}` : file.title,
          status: file.deleted ? i18nT('review.deleted') : undefined,
          select: () => chooseFile(file),
        };
      });
  const terms = search
    .trim()
    .toLowerCase()
    .split(/[\s/\\]+/)
    .filter(Boolean);
  const matches = options.filter(({ label, details, status, agent }) => {
    const searchable = `${label} ${details} ${status ?? ''} ${agent ? 'Agent' : ''}`.toLowerCase();
    return terms.every((term) => searchable.includes(term));
  });
  const selectable = matches.filter((option) => option.select);
  const active = selectable.find((option) => option.id === activeId) ?? selectable[0];
  const optionId = (index: number) => `${listId}-${index}`;

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || !active) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      active.select?.();
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const index = selectable.indexOf(active);
      const offset = event.key === 'ArrowDown' ? 1 : -1;
      const next = selectable[(index + offset + selectable.length) % selectable.length]!;
      setActiveId(next.id);
      document
        .getElementById(optionId(matches.indexOf(next)))
        ?.scrollIntoView({ block: 'nearest' });
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        aria-describedby={undefined}
        className="flex flex-col gap-3 overflow-hidden p-4"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          input.current?.focus();
        }}
        size="lg"
      >
        <div className="flex items-center gap-2">
          {file && (
            <IconButton
              aria-label={i18nT('review.return_to_file_list')}
              onClick={() => chooseFile(null)}
              size="xs"
            >
              <ArrowLeftIcon />
            </IconButton>
          )}
          <div className="min-w-0 flex-1">
            <DialogTitle>
              {file ? i18nT('review.select_the_version_to') : i18nT('review.find_the_item_to')}
            </DialogTitle>
            {fileLocation && (
              <p className="truncate text-ui-subhead text-ink-2" title={fileLocation}>
                {fileLocation}
              </p>
            )}
          </div>
          <DialogClose />
        </div>
        <SearchInput
          aria-activedescendant={active ? optionId(matches.indexOf(active)) : undefined}
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded={matches.length > 0}
          aria-label={file ? i18nT('review.search_version') : i18nT('review.search_files')}
          onChange={(event) => {
            (file ? setVersionSearch : setFileSearch)(event.target.value);
            setActiveId(null);
            if (list.current) list.current.scrollTop = 0;
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          ref={input}
          role="combobox"
          value={search}
        />
        <div className="min-h-0 overflow-y-auto" ref={list}>
          <div
            aria-label={
              file ? i18nT('review.historical_version') : i18nT('review.historical_documents')
            }
            id={listId}
            role="listbox"
          >
            {matches.map((option, index) => (
              <div
                aria-disabled={!option.select || undefined}
                aria-selected={option === active}
                className={cn(
                  'flex min-h-row-compact items-center gap-2 rounded-control px-2 py-1.5 text-ui-body',
                  option.select ? 'cursor-pointer' : 'text-ink-2',
                  option === active && 'bg-selected',
                )}
                id={optionId(index)}
                key={option.id}
                onClick={option.select}
                onMouseDown={(event) => event.preventDefault()}
                onMouseMove={() => option.select && setActiveId(option.id)}
                role="option"
              >
                {file ? (
                  <ClockIcon aria-hidden="true" className="size-4 shrink-0 text-ink-2" />
                ) : (
                  <FileIcon className="size-4 shrink-0 text-ink-2" path={option.label} />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-1">
                    <span className="truncate" title={option.label}>
                      {option.label}
                    </span>
                    {option.agent && <span className="text-ui-caption text-ink-2">Agent</span>}
                  </div>
                  {option.at ? (
                    <time
                      className="block text-ui-subhead tabular-nums text-ink-2"
                      dateTime={option.at}
                    >
                      {option.details}
                    </time>
                  ) : (
                    <span
                      className="block truncate text-ui-subhead text-ink-2"
                      title={option.details}
                    >
                      {option.details}
                    </span>
                  )}
                </div>
                {option.status && (
                  <span className="shrink-0 text-ui-caption text-ink-2">{option.status}</span>
                )}
              </div>
            ))}
          </div>
          {query.error ? (
            <ErrorText className="px-2 py-3" size="sm">
              {errorMessage(query.error)}
            </ErrorText>
          ) : query.isPending || matches.length === 0 ? (
            <p
              className="flex items-center gap-2 px-2 py-3 text-ui-callout text-ink-2"
              role="status"
            >
              {query.isPending ? (
                <>
                  <Spinner />
                  {i18nT('review.reading_history')}
                </>
              ) : search.trim() ? (
                i18nT('review.no_matching_record_found')
              ) : file ? (
                i18nT('review.this_file_has_no_2')
              ) : (
                i18nT('review.no_file_history')
              )}
            </p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
