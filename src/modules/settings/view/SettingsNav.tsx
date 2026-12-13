import { useRef, useState } from 'react';
import {
  AdjustmentsHorizontalIcon as SlidersHorizontal,
  ArchiveBoxIcon as Archive,
  CircleStackIcon as HardDrive,
  CloudIcon as Cloud,
  CommandLineIcon as Keyboard,
  BookOpenIcon,
  CpuChipIcon as Bot,
  DocumentTextIcon as ScrollText,
  InformationCircleIcon as Info,
  PuzzlePieceIcon as Puzzle,
  ShieldCheckIcon as ShieldCheck,
  Squares2X2Icon as LayoutGrid,
  SquaresPlusIcon as Blocks,
  SwatchIcon as Palette,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import type { OutlineIcon } from '../../../ui/outline-icon';
import { settingsSectionLabels, type SettingsSectionId } from '../contract';
import { cn } from '../../../ui/cn';
import { horizontalWheelRef } from '../../../ui/use-horizontal-wheel';
import { SearchInput } from '../../../ui/SearchInput';
import { IconButton } from '../../../ui/IconButton';
import { settingsSectionsMatching } from '../search-index';

export type { SettingsSectionId };

const sections: Array<{ id: SettingsSectionId; group: string; icon: OutlineIcon }> = [
  { id: 'general', group: '偏好', icon: SlidersHorizontal },
  { id: 'appearance', group: '偏好', icon: Palette },
  { id: 'shortcuts', group: '偏好', icon: Keyboard },
  { id: 'commands', group: '偏好', icon: BookOpenIcon },
  { id: 'capabilities', group: '插件', icon: Blocks },
  { id: 'skills', group: '插件', icon: Puzzle },
  { id: 'providers', group: '管理', icon: Bot },
  { id: 'storage', group: '管理', icon: HardDrive },
  { id: 'remotes', group: '管理', icon: Cloud },
  { id: 'workspace', group: '编码', icon: LayoutGrid },
  { id: 'archived', group: '归档', icon: Archive },
  { id: 'about', group: '其他', icon: Info },
  { id: 'privacy', group: '其他', icon: ShieldCheck },
  { id: 'terms', group: '其他', icon: ScrollText },
];

const sectionGroups = sections.reduce<Array<{ title: string; items: typeof sections }>>(
  (groups, section) => {
    const last = groups.at(-1);
    if (last && last.title === section.group) last.items.push(section);
    else groups.push({ title: section.group, items: [section] });
    return groups;
  },
  [],
);

type SettingsNavProps = {
  value: SettingsSectionId;
  onSectionChange: (section: SettingsSectionId, query: string) => void;
};

export function SettingsNav({ value, onSectionChange }: SettingsNavProps) {
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const matches = settingsSectionsMatching(query);
  const groups = sectionGroups
    .map(({ title, items }) => ({
      title,
      items: items.filter(({ id }) => matches.includes(id)),
    }))
    .filter(({ items }) => items.length);
  return (
    <div className="settings-sidebar flex min-h-0 min-w-0 shrink-0 flex-col gap-2 rounded-panel glass-thick p-app-inset md:w-48 lg:w-52 xl:w-sidebar">
      <div className="relative shrink-0 p-1">
        <SearchInput
          ref={search}
          role="searchbox"
          aria-label="搜索设置"
          placeholder="搜索设置"
          value={query}
          className="[&_input]:pr-9 [&_input]:shadow-none focus-within:[&_input]:shadow-focus"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query) {
              event.stopPropagation();
              setQuery('');
            }
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && groups[0]?.items[0])
              onSectionChange(groups[0].items[0].id, query);
          }}
        />
        {query && (
          <IconButton
            aria-label="清空搜索"
            size="sm"
            className="absolute right-1.5 top-1/2 -translate-y-1/2"
            onClick={() => {
              setQuery('');
              search.current?.focus();
            }}
          >
            <XMarkIcon />
          </IconButton>
        )}
      </div>
      <nav
        aria-label="设置分区"
        className="flex min-h-0 gap-1 overflow-x-auto [scrollbar-width:none] md:flex-1 md:flex-col md:gap-3 md:overflow-y-auto"
        ref={horizontalWheelRef}
      >
        {!groups.length && (
          <p role="status" className="w-full px-2 py-3 text-center text-ui-callout text-ink-2">
            未找到相关设置
          </p>
        )}
        {groups.map((group, index) => (
          <div className="flex shrink-0 gap-1 md:grid md:gap-1" key={group.title}>
            {index > 0 && (
              <span aria-hidden="true" className="mx-1 w-px shrink-0 bg-line md:hidden" />
            )}
            <span className="hidden h-6 items-center px-3 text-ui-subhead text-ink-2 md:flex">
              {group.title}
            </span>
            {group.items.map(({ id, icon: Icon }) => {
              const active = value === id;
              return (
                <button
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'flex min-h-row-compact touch:min-h-row-regular shrink-0 items-center gap-2.5 rounded-control px-3 text-ui-body transition-colors duration-fast focus-visible:shadow-focus',
                    active ? 'bg-selected text-ink' : 'text-ink-2 hover:bg-hover hover:text-ink',
                  )}
                  key={id}
                  onClick={() => onSectionChange(id, query)}
                  type="button"
                >
                  <Icon
                    className={cn('size-5 shrink-0', active ? 'text-accent-ink' : 'text-ink-2')}
                  />
                  <span className="truncate">{settingsSectionLabels[id]}</span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>
    </div>
  );
}
