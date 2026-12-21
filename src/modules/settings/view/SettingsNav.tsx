import { t as i18nT } from '../../../core/protocol/i18n';
import { useRef, useState } from 'react';
import {
  AdjustmentsHorizontalIcon as SlidersHorizontal,
  ArchiveBoxIcon as Archive,
  CircleStackIcon as HardDrive,
  CloudIcon as Cloud,
  CodeBracketIcon as CodeBracket,
  CommandLineIcon as Keyboard,
  BookOpenIcon,
  CpuChipIcon as Bot,
  DocumentTextIcon as ScrollText,
  FolderIcon as Folder,
  InformationCircleIcon as Info,
  PuzzlePieceIcon as Puzzle,
  ShieldCheckIcon as ShieldCheck,
  SparklesIcon as Sparkles,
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
import { settingsMatches } from '../search-index';

export type { SettingsSectionId };

const sections: Array<{ id: SettingsSectionId; group: string; icon: OutlineIcon }> = [
  { id: 'general', group: 'settings.preference', icon: SlidersHorizontal },
  { id: 'features', group: 'settings.preference', icon: Sparkles },
  { id: 'appearance', group: 'settings.preference', icon: Palette },
  { id: 'shortcuts', group: 'settings.preference', icon: Keyboard },
  { id: 'commands', group: 'settings.preference', icon: BookOpenIcon },
  { id: 'capabilities', group: 'settings.plug_in', icon: Blocks },
  { id: 'skills', group: 'settings.plug_in', icon: Puzzle },
  { id: 'providers', group: 'settings.management', icon: Bot },
  { id: 'storage', group: 'settings.management', icon: HardDrive },
  { id: 'remotes', group: 'settings.management', icon: Cloud },
  { id: 'sites', group: 'settings.management', icon: LayoutGrid },
  { id: 'review', group: 'settings.encoding', icon: CodeBracket },
  { id: 'workspace', group: 'settings.encoding', icon: Folder },
  { id: 'archived', group: 'settings.archive', icon: Archive },
  { id: 'about', group: 'settings.other', icon: Info },
  { id: 'privacy', group: 'settings.other', icon: ShieldCheck },
  { id: 'terms', group: 'settings.other', icon: ScrollText },
];

type NavItem = {
  id: SettingsSectionId;
  icon?: OutlineIcon;
  settingId?: string;
  label?: string;
};

type NavGroup = { title: string; icon?: OutlineIcon; items: NavItem[] };

const navRow =
  'flex min-h-row-compact min-w-0 touch:min-h-row-regular shrink-0 items-center gap-2.5 rounded-control px-3 text-left text-ui-body';

const sectionGroups = sections.reduce<NavGroup[]>((groups, section) => {
  const last = groups.at(-1);
  if (last && last.title === section.group) last.items.push(section);
  else groups.push({ title: section.group, items: [section] });
  return groups;
}, []);

type SettingsNavProps = {
  value: SettingsSectionId;
  selectedSetting?: string;
  onSectionChange: (section: SettingsSectionId, settingId?: string) => void;
};

export function SettingsNav({ value, selectedSetting, onSectionChange }: SettingsNavProps) {
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const matches = query.trim() ? settingsMatches(query) : null;
  const groups = matches
    ? sections.flatMap<NavGroup>(({ id, icon }) => {
        const items = matches.get(id);
        if (!items) return [];
        if (!items.length) return [{ title: '', items: [{ id, icon }] }];
        return [
          {
            title: settingsSectionLabels[id],
            icon,
            items: items.map(([settingId, label]) => ({ id, settingId, label })),
          },
        ];
      })
    : sectionGroups;
  const first = groups[0]?.items[0];
  return (
    <div className="settings-sidebar flex min-h-0 min-w-0 shrink-0 flex-col gap-2 rounded-panel glass-thick p-app-inset in-data-wallpaper:z-raised md:w-56 lg:w-sidebar">
      <div className="relative shrink-0 p-1">
        <SearchInput
          ref={search}
          role="searchbox"
          aria-label={i18nT('settings.search_settings')}
          placeholder={i18nT('settings.search_settings')}
          value={query}
          className="[&_input]:pr-9 [&_input]:shadow-none focus-within:[&_input]:shadow-focus"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query) {
              event.stopPropagation();
              setQuery('');
            }
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && first)
              onSectionChange(first.id, first.settingId);
          }}
        />
        {query && (
          <IconButton
            aria-label={i18nT('settings.clear_search')}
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
        aria-label={i18nT('settings.set_up_partitions')}
        className="flex min-h-0 gap-1 overflow-x-auto [scrollbar-width:none] md:flex-1 md:flex-col md:gap-3 md:overflow-y-auto"
        ref={horizontalWheelRef}
      >
        {!groups.length && (
          <p role="status" className="w-full px-2 py-3 text-center text-ui-callout text-ink-2">
            {i18nT('settings.no_relevant_settings_found')}
          </p>
        )}
        {groups.map(({ title, items, icon: GroupIcon }, index) => (
          <div className="flex shrink-0 gap-1 md:grid md:min-w-0" key={title || items[0]!.id}>
            {index > 0 && (
              <span aria-hidden="true" className="mx-1 w-px shrink-0 bg-line md:hidden" />
            )}
            {title && (
              <span
                className={cn(
                  'text-ink-2',
                  GroupIcon ? navRow : 'hidden h-6 items-center px-3 text-ui-subhead md:flex',
                )}
              >
                {GroupIcon && <GroupIcon className="size-5 shrink-0" />}
                {i18nT(title)}
              </span>
            )}
            {items.map(({ id, icon: Icon, settingId, label }) => {
              const active = value === id && (!settingId || selectedSetting === settingId);
              return (
                <button
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    navRow,
                    'transition-colors duration-fast focus-visible:shadow-focus',
                    settingId && 'md:py-1',
                    active ? 'bg-selected text-ink' : 'text-ink-2 hover:bg-hover hover:text-ink',
                  )}
                  key={settingId ?? id}
                  onClick={() => onSectionChange(id, settingId)}
                  type="button"
                >
                  {Icon ? (
                    <Icon
                      className={cn('size-5 shrink-0', active ? 'text-accent-ink' : 'text-ink-2')}
                    />
                  ) : (
                    <span aria-hidden="true" className="hidden size-5 shrink-0 md:block" />
                  )}
                  <span
                    className={settingId ? 'whitespace-nowrap md:whitespace-normal' : 'truncate'}
                  >
                    {i18nT(label ?? settingsSectionLabels[id])}
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>
    </div>
  );
}
