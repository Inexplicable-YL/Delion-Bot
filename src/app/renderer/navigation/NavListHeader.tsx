import type { ReactNode } from 'react';
import {
  ArrowsUpDownIcon as ArrowsUpDown,
  ArchiveBoxIcon as Archive,
  ClockIcon as Clock,
  EllipsisHorizontalIcon as MoreHorizontal,
  PlusIcon as Plus,
} from '@heroicons/react/24/outline';
import { SidebarSectionHeader } from '../../../ui/SidebarSection';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '../../../ui/DropdownMenu';
import { IconButton } from '../../../ui/IconButton';
import type { NavListPreference } from '../shell/preferences';
import { t } from '../../../core/protocol/i18n';

export type NavListOptions<T> = ReadonlyArray<readonly [T, string]>;

const statusOptions: NavListOptions<NavListPreference<string>['status']> = [
  ['active', 'shell.active'],
  ['archived', 'shell.archived'],
  ['all', 'shell.all'],
];

const activityOptions: NavListOptions<NavListPreference<string>['activityDays']> = [
  [0, 'shell.all'],
  [1, 'shell.last_1_day'],
  [7, 'shell.last_7_days'],
  [30, 'shell.last_30_days'],
];

const DAY_MS = 86_400_000;

export const activitySince = (days: number) => (days ? Date.now() - days * DAY_MS : 0);

export function NavListHeader<Sort extends string>({
  titleId,
  title,
  sortLabel,
  sortOptions,
  preference,
  onChange,
  createLabel,
  onCreate,
}: {
  titleId: string;
  title: string;
  sortLabel: string;
  sortOptions: NavListOptions<Sort>;
  preference: NavListPreference<Sort>;
  onChange: (patch: Partial<NavListPreference<Sort>>) => void;
  createLabel: string;
  onCreate?: () => void;
}) {
  const open = !preference.collapsed;
  return (
    <SidebarSectionHeader
      title={title}
      titleId={titleId}
      open={open}
      onOpenChange={(next) => onChange({ collapsed: !next })}
      action={
        <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                size="sm"
                aria-label={t('shell.display_options_for', { title })}
                title={t('shell.display_options')}
              >
                <MoreHorizontal />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="right" className="min-w-64">
              <OptionMenu
                icon={<ArrowsUpDown />}
                label={sortLabel}
                options={sortOptions}
                value={preference.sort}
                onChange={(sort) => onChange({ sort })}
              />
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{t('shell.show')}</DropdownMenuLabel>
              <OptionMenu
                icon={<Archive />}
                label={t('shell.status')}
                options={statusOptions}
                value={preference.status}
                onChange={(status) => onChange({ status })}
              />
              <OptionMenu
                icon={<Clock />}
                label={t('shell.last_activity')}
                options={activityOptions}
                value={preference.activityDays}
                onChange={(activityDays) => onChange({ activityDays })}
              />
            </DropdownMenuContent>
          </DropdownMenu>
          {onCreate && (
            <IconButton size="sm" aria-label={createLabel} onClick={onCreate} title={createLabel}>
              <Plus />
            </IconButton>
          )}
        </>
      }
    />
  );
}

function OptionMenu<T extends string | number | boolean>({
  icon,
  label,
  options,
  value,
  onChange,
}: {
  icon: ReactNode;
  label: string;
  options: NavListOptions<T>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        {icon}
        <span className="flex-1 whitespace-nowrap">{label}</span>
        <span className="ml-4 whitespace-nowrap text-ink-3">
          {t(options.find(([option]) => option === value)?.[1] ?? '')}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="min-w-40">
        <DropdownMenuRadioGroup value={String(value)}>
          {options.map(([option, optionLabel]) => (
            <DropdownMenuRadioItem
              key={String(option)}
              value={String(option)}
              onSelect={() => onChange(option)}
            >
              {t(optionLabel)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
