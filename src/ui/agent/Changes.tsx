'use client';

import { useState, type ReactNode } from 'react';
import { ChevronDownIcon as ChevronDown } from '@heroicons/react/24/outline';
import { Button } from '../Button';
import { Card } from '../Card';
import { cn } from '../cn';
import { Collapse, CollapseChevron } from '../Collapse';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../DropdownMenu';
import { FileIcon } from '../FileIcon';
import { t } from '../i18n';

export type DiffCounts = { added: number; deleted: number };

function DiffCountsLabel({ counts, className }: { counts: DiffCounts; className?: string }) {
  return (
    <span className={cn('flex gap-1.5 text-ui-subhead tabular-nums', className)}>
      <span className="text-success">+{counts.added}</span>
      <span className="text-danger">-{counts.deleted}</span>
    </span>
  );
}

export function ChangesCard({
  fileCount,
  counts,
  warning,
  defaultOpen = false,
  action,
  children,
}: {
  fileCount: number;
  counts?: DiffCounts;
  warning?: string;
  defaultOpen?: boolean;
  action?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Card asChild>
      <section
        aria-label={t('ui.changes_this_turn')}
        data-turn-changes
        className="mt-3 text-ui-body"
      >
        <div className="flex items-center pr-1.5 transition-colors duration-base hover:bg-hover">
          <button
            aria-expanded={open}
            className="flex min-w-0 flex-1 items-center gap-1.5 px-3 py-2 text-left"
            onClick={() => setOpen((value) => !value)}
            type="button"
          >
            <CollapseChevron className="text-ink-2" open={open} />
            <span className="min-w-0 truncate text-ui-body text-ink-2">
              {t('ui.changes_this_turn_count', { count: fileCount })}
            </span>
            {counts && <DiffCountsLabel className="shrink-0" counts={counts} />}
          </button>
          {action}
        </div>
        <Collapse open={open}>
          <ul className="grid border-t border-line">{children}</ul>
          {warning && (
            <p className="border-t border-line px-3 py-2 text-ui-subhead text-ink-2">{warning}</p>
          )}
        </Collapse>
      </section>
    </Card>
  );
}

export function ChangedFile({
  path,
  name,
  directory,
  counts,
  deleted,
  onReview,
  onOpen,
  openWith,
}: {
  path: string;
  name: string;
  directory: string;
  counts?: DiffCounts;
  deleted: boolean;
  onReview?: () => void;
  onOpen: () => void;
  openWith: { key: string; icon: ReactNode; label: string; onSelect: () => void }[];
}) {
  return (
    <li className="flex min-h-10 min-w-0 items-center gap-2 px-3 py-1.5" data-turn-file={path}>
      <FileIcon path={path} />
      <span className="shrink-0 truncate text-ui-body" title={directory ? path : name}>
        {name}
      </span>
      <span
        className="min-w-0 flex-1 truncate text-ui-subhead text-ink-2"
        title={directory ? path : undefined}
      >
        {directory}
      </span>
      {counts && <DiffCountsLabel className="shrink-0" counts={counts} />}
      {!deleted && onReview && (
        <Button className="shrink-0" onClick={onReview} size="sm" type="button" variant="outline">
          {t('ui.review')}
        </Button>
      )}
      {!deleted && (
        <div className="flex shrink-0 rounded-full shadow-btn">
          <Button
            className="rounded-r-none pr-2 text-ink active:scale-100"
            onClick={onOpen}
            size="sm"
            title={t('ui.open_in_nisyro')}
            variant="ghost"
          >
            {t('ui.open')}
          </Button>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                aria-label={t('ui.choose_how_to_open')}
                className="rounded-l-none border-l border-line-strong pl-1.5 pr-2 text-ink active:scale-100"
                size="sm"
                title={t('ui.choose_how_to_open')}
                variant="ghost"
              >
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {openWith.map(({ key, icon, label, onSelect }) => (
                <DropdownMenuItem key={key} onSelect={onSelect}>
                  {icon}
                  {label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </li>
  );
}
