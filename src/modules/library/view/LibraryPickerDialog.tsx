import { t as i18nT } from '../../../core/protocol/i18n';
import { useState, type KeyboardEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { MagnifyingGlassIcon, TableCellsIcon } from '@heroicons/react/24/outline';
import { errorMessage } from '../../../core/protocol/contract';
import type { LibraryPickerProps } from '../../chat/view';
import { ErrorText } from '../../../ui/Alert';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../../ui/Dialog';
import { EmptyState } from '../../../ui/EmptyState';
import { IconButton } from '../../../ui/IconButton';
import { Spinner } from '../../../ui/Spinner';
import { cn } from '../../../ui/cn';
import { formatBytes } from '../../../ui/format-bytes';
import { useNow } from '../../../ui/use-now';
import { libraryPreviewUrl, type LibraryItem } from '../contract';
import { useLibraryItems } from './client';
import { filterLibrary, modifiedLabel } from './library-filter';
import { LibraryThumbnail } from './LibraryThumbnail';

const GRID_COLUMNS = 3;
const listId = 'library-picker-results';
const optionId = (index: number) => `library-picker-result-${index}`;

async function libraryFile(item: LibraryItem) {
  const response = await fetch(libraryPreviewUrl(item));
  if (!response.ok) throw new Error(i18nT('library.the_data_does_not'));
  const blob = await response.blob();
  return new File([blob], item.name, { type: blob.type });
}

export function LibraryPickerDialog({ open, onOpenChange, onPick }: LibraryPickerProps) {
  const items = useLibraryItems();
  const now = useNow(60_000, open);
  const [query, setQuery] = useState('');
  const [grid, setGrid] = useState(false);
  const [selection, setSelection] = useState({ query: '', index: 0 });
  const matches = filterLibrary(items.data ?? [], {
    tab: 'all',
    source: 'all',
    query,
    sort: 'modified',
    favorites: [],
  });
  const selectedIndex = selection.query === query ? selection.index : 0;
  const select = (index: number) => setSelection({ query, index });
  const add = useMutation({ mutationFn: libraryFile });
  const error = add.error ?? items.error;

  const changeOpen = (next: boolean) => {
    if (!next) {
      setQuery('');
      add.reset();
    }
    onOpenChange(next);
  };

  const activate = (item: LibraryItem) => {
    if (add.isPending) return;
    add.mutate(item, {
      onSuccess: (file) => {
        onPick(file);
        changeOpen(false);
      },
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && matches.length) {
      event.preventDefault();
      const delta = (event.key === 'ArrowDown' ? 1 : -1) * (grid ? GRID_COLUMNS : 1);
      const next = Math.min(Math.max(selectedIndex + delta, 0), matches.length - 1);
      select(next);
      document.getElementById(optionId(next))?.scrollIntoView({ block: 'nearest' });
      return;
    }
    const selected = matches[selectedIndex];
    if (event.key === 'Enter' && !event.nativeEvent.isComposing && selected) {
      event.preventDefault();
      activate(selected);
    }
  };

  return (
    <Dialog onOpenChange={changeOpen} open={open}>
      <DialogContent className="flex max-h-search-dialog max-w-xl flex-col overflow-hidden p-0">
        <div className="flex items-center gap-2.5 border-b px-4 py-2.5">
          <MagnifyingGlassIcon aria-hidden="true" className="size-4 shrink-0 text-ink-2" />
          <DialogTitle className="sr-only">{i18nT('library.add_from_database')}</DialogTitle>
          <DialogDescription className="sr-only">
            {i18nT('library.search_the_library_for')}
          </DialogDescription>
          <input
            aria-activedescendant={matches.length ? optionId(selectedIndex) : undefined}
            aria-autocomplete="list"
            aria-controls={listId}
            aria-expanded={matches.length > 0}
            aria-label={i18nT('library.search_information')}
            className="min-w-0 flex-1 bg-transparent text-ui-body outline-none placeholder:text-ink-2"
            maxLength={200}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={i18nT('library.search_for_file_name')}
            role="combobox"
            value={query}
          />
          {(items.isFetching || add.isPending) && <Spinner className="shrink-0 text-ink-2" />}
          <IconButton
            aria-label={i18nT('library.grid_view')}
            aria-pressed={grid}
            onClick={() => setGrid((current) => !current)}
            size="sm"
            title={i18nT('library.grid_view')}
          >
            <TableCellsIcon />
          </IconButton>
          <DialogClose aria-label={i18nT('library.close')} />
        </div>
        <div className="h-80 min-h-0 overflow-y-auto p-2">
          {error && (
            <ErrorText className="px-3 py-2" size="sm">
              {errorMessage(error)}
            </ErrorText>
          )}
          {matches.length > 0 ? (
            <div
              aria-label={i18nT('library.information')}
              className={cn(grid && 'grid grid-cols-3 gap-1')}
              id={listId}
              role="listbox"
            >
              {matches.map((item, index) => (
                <div
                  aria-disabled={add.isPending}
                  aria-selected={selectedIndex === index}
                  className={cn(
                    'cursor-pointer rounded-card transition-colors',
                    grid ? 'grid min-w-0 gap-1.5 p-1.5' : 'flex items-center gap-2.5 px-2.5 py-2',
                    selectedIndex === index ? 'bg-selected text-ink' : 'hover:bg-hover',
                  )}
                  id={optionId(index)}
                  key={item.path}
                  onClick={() => activate(item)}
                  onMouseMove={() => select(index)}
                  role="option"
                  title={item.name}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'overflow-hidden rounded-control bg-inset',
                      grid ? 'block aspect-4/3' : 'grid size-7 shrink-0 place-items-center',
                    )}
                  >
                    <LibraryThumbnail item={item} preview={grid} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-ui-headline">{item.name}</span>
                    <span className="mt-0.5 block truncate text-ui-subhead text-ink-2 tabular-nums">
                      {grid
                        ? item.sessionTitle
                        : [
                            item.sessionTitle,
                            modifiedLabel(item.modifiedAt, now),
                            formatBytes(item.size) ?? '0 B',
                          ].join(' · ')}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          ) : items.isPending ? (
            <div
              className="flex items-center gap-2 px-3 py-5 text-ui-body text-ink-2"
              role="status"
            >
              <Spinner />
              {i18nT('library.reading_data')}
            </div>
          ) : (
            !items.error && (
              <EmptyState
                description={
                  query.trim()
                    ? i18nT('library.try_changing_the_keywords')
                    : i18nT('library.files_uploaded_or_generated')
                }
                title={
                  query.trim()
                    ? i18nT('library.no_matching_data')
                    : i18nT('library.the_database_is_still')
                }
              />
            )
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
