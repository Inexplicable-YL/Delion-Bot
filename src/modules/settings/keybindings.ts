export type ShortcutActionId =
  | 'new-project'
  | 'import-files'
  | 'global-search'
  | 'open-home'
  | 'open-connectors'
  | 'open-settings'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'toggle-word-wrap'
  | 'find'
  | 'split-right'
  | 'close-tab'
  | 'next-tab'
  | 'previous-tab'
  | 'focus-group'
  | 'shortcut-settings'
  | 'toggle-sidebar'
  | 'back'
  | 'forward'
  | 'open-shortcuts';

export type ShortcutScope = 'global' | 'workbench';

export interface ShortcutAction {
  id: ShortcutActionId;
  scope: ShortcutScope;
  group: string;
  label: string;
  description: string;
  defaultKeys: string | null;
  family?: 'digit';
}

export const shortcutActions: readonly ShortcutAction[] = [
  {
    id: 'new-project',
    scope: 'global',
    group: 'settings.common',
    label: 'settings.new_project',
    description: 'settings.shortcut_new_project_description',
    defaultKeys: 'Mod+Shift+N',
  },
  {
    id: 'import-files',
    scope: 'global',
    group: 'settings.common',
    label: 'settings.import_local_files',
    description: 'settings.shortcut_import_files_description',
    defaultKeys: 'Mod+O',
  },
  {
    id: 'global-search',
    scope: 'global',
    group: 'settings.common',
    label: 'settings.global_search',
    description: 'settings.shortcut_global_search_description',
    defaultKeys: 'Mod+K',
  },
  {
    id: 'open-home',
    scope: 'global',
    group: 'settings.common',
    label: 'settings.new_chat',
    description: 'settings.shortcut_open_home_description',
    defaultKeys: 'Mod+1',
  },
  {
    id: 'open-connectors',
    scope: 'global',
    group: 'settings.common',
    label: 'settings.connector',
    description: 'settings.shortcut_open_connectors_description',
    defaultKeys: 'Mod+2',
  },
  {
    id: 'open-settings',
    scope: 'global',
    group: 'settings.common',
    label: 'settings.settings',
    description: 'settings.shortcut_open_settings_description',
    defaultKeys: 'Mod+,',
  },
  {
    id: 'shortcut-settings',
    scope: 'global',
    group: 'settings.common',
    label: 'settings.shortcut_settings',
    description: 'settings.shortcut_settings_description',
    defaultKeys: 'Mod+/',
  },
  {
    id: 'open-shortcuts',
    scope: 'global',
    group: 'settings.common',
    label: 'settings.list_of_shortcut_keys',
    description: 'settings.shortcut_open_shortcuts_description',
    defaultKeys: 'F1',
  },
  {
    id: 'toggle-sidebar',
    scope: 'global',
    group: 'settings.panels',
    label: 'settings.toggle_sidebar',
    description: 'settings.shortcut_toggle_sidebar_description',
    defaultKeys: 'Mod+B',
  },
  {
    id: 'split-right',
    scope: 'workbench',
    group: 'settings.panels',
    label: 'settings.split_right',
    description: 'settings.shortcut_split_right_description',
    defaultKeys: 'Mod+\\',
  },
  {
    id: 'close-tab',
    scope: 'workbench',
    group: 'settings.panels',
    label: 'settings.close_current_tab',
    description: 'settings.shortcut_close_tab_description',
    defaultKeys: 'Mod+W',
  },
  {
    id: 'back',
    scope: 'global',
    group: 'settings.navigation',
    label: 'shell.back',
    description: 'settings.shortcut_back_description',
    defaultKeys: 'Mod+[',
  },
  {
    id: 'forward',
    scope: 'global',
    group: 'settings.navigation',
    label: 'shell.forward',
    description: 'settings.shortcut_forward_description',
    defaultKeys: 'Mod+]',
  },
  {
    id: 'previous-tab',
    scope: 'workbench',
    group: 'settings.navigation',
    label: 'settings.previous_label',
    description: 'settings.shortcut_previous_tab_description',
    defaultKeys: 'Mod+PageUp',
  },
  {
    id: 'next-tab',
    scope: 'workbench',
    group: 'settings.navigation',
    label: 'settings.next_label',
    description: 'settings.shortcut_next_tab_description',
    defaultKeys: 'Mod+PageDown',
  },
  {
    id: 'focus-group',
    scope: 'workbench',
    group: 'settings.navigation',
    label: 'settings.focus_working_group',
    description: 'settings.shortcut_focus_group_description',
    defaultKeys: 'Alt+1',
    family: 'digit',
  },
  {
    id: 'find',
    scope: 'workbench',
    group: 'settings.view_2',
    label: 'settings.find',
    description: 'settings.shortcut_find_description',
    defaultKeys: 'Mod+F',
  },
  {
    id: 'toggle-word-wrap',
    scope: 'global',
    group: 'settings.view_2',
    label: 'settings.automatic_line_wrapping',
    description: 'settings.shortcut_toggle_word_wrap_description',
    defaultKeys: 'Alt+Z',
  },
  {
    id: 'zoom-in',
    scope: 'global',
    group: 'settings.view_2',
    label: 'settings.zoom_in',
    description: 'settings.shortcut_zoom_in_description',
    defaultKeys: 'Mod+=',
  },
  {
    id: 'zoom-out',
    scope: 'global',
    group: 'settings.view_2',
    label: 'settings.zoom_out',
    description: 'settings.shortcut_zoom_out_description',
    defaultKeys: 'Mod+-',
  },
  {
    id: 'zoom-reset',
    scope: 'global',
    group: 'settings.view_2',
    label: 'settings.reset_zoom',
    description: 'settings.shortcut_zoom_reset_description',
    defaultKeys: 'Mod+0',
  },
];

export type KeybindingOverrides = Partial<Record<ShortcutActionId, string | null>>;

export type KeybindingMap = Record<ShortcutActionId, string | null>;

export interface KeyEventLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
}

const actionById = new Map(shortcutActions.map((action) => [action.id, action]));

export function isShortcutActionId(value: string): value is ShortcutActionId {
  return actionById.has(value as ShortcutActionId);
}

export function defaultKeybindings(): KeybindingMap {
  const map = {} as KeybindingMap;
  for (const action of shortcutActions) map[action.id] = action.defaultKeys;
  return map;
}

export function mergeKeybindings(overrides: KeybindingOverrides): KeybindingMap {
  const map = defaultKeybindings();
  for (const [id, keys] of Object.entries(overrides)) {
    if (isShortcutActionId(id)) map[id] = keys ?? null;
  }
  return map;
}

const namedKeys = new Set([
  'PageUp',
  'PageDown',
  'Home',
  'End',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Escape',
  'Enter',
  'Tab',
  'Backspace',
  'Delete',
  'Insert',
]);

function normalizeKey(key: string): string | null {
  if (key === ' ' || key === 'Spacebar') return 'Space';
  if (key === '+') return '=';
  if (key.length === 1) return key.toUpperCase();
  if (/^F\d{1,2}$/.test(key)) return key;
  return namedKeys.has(key) ? key : null;
}

export function acceleratorFromEvent(
  event: KeyEventLike,
  platform: 'mac' | 'other' = 'other',
): string | null {
  if (event.isComposing || (platform === 'other' && event.metaKey)) return null;
  const physicalKey =
    platform === 'mac' && event.altKey
      ? event.code?.match(/^(?:Key([A-Z])|Digit([0-9]))$/)
      : undefined;
  const key = normalizeKey(physicalKey?.[1] ?? physicalKey?.[2] ?? event.key);
  if (!key) return null;
  const parts: string[] = [];
  if (platform === 'mac') {
    if (event.metaKey) parts.push('Mod');
    if (event.ctrlKey) parts.push('Ctrl');
  } else if (event.ctrlKey) parts.push('Mod');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

export function isAccelerator(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 32) return false;
  const parts = value.split('+');
  const key = parts.at(-1)!;
  if (normalizeKey(key) !== key) return false;
  const modifiers = parts.slice(0, -1);
  return modifiers.every((part) => ['Mod', 'Ctrl', 'Alt', 'Shift'].includes(part));
}

export function isDigitFamily(accelerator: string): boolean {
  return /\+[1-9]$/.test(accelerator);
}

function modifierPart(accelerator: string): string {
  return accelerator.slice(0, accelerator.lastIndexOf('+'));
}

function matchesAccelerator(
  accelerator: string | null,
  event: KeyEventLike,
  platform: 'mac' | 'other',
  family?: 'digit',
): boolean {
  if (!accelerator) return false;
  const pressed = acceleratorFromEvent(event, platform);
  if (!pressed) return false;
  if (pressed === accelerator) return true;
  if (family !== 'digit' || !isDigitFamily(accelerator)) return false;
  const digit = digitFromEvent(event);
  return digit !== null && modifierPart(pressed) === modifierPart(accelerator);
}

export function digitFromEvent(event: KeyEventLike): number | null {
  const fromCode = event.code?.match(/^Digit([1-9])$/)?.[1];
  if (fromCode) return Number(fromCode);
  return /^[1-9]$/.test(event.key) ? Number(event.key) : null;
}

export function matchShortcut(
  bindings: KeybindingMap,
  event: KeyEventLike,
  scope: ShortcutScope,
  platform: 'mac' | 'other' = 'other',
): ShortcutActionId | null {
  for (const action of shortcutActions) {
    if (action.scope !== scope) continue;
    if (matchesAccelerator(bindings[action.id], event, platform, action.family)) return action.id;
  }
  return null;
}

export interface ShortcutConflict {
  accelerator: string;
  actionIds: ShortcutActionId[];
}

export function findShortcutConflicts(bindings: KeybindingMap): ShortcutConflict[] {
  const used = new Map<string, ShortcutActionId[]>();
  const push = (accelerator: string, id: ShortcutActionId) => {
    const list = used.get(accelerator);
    if (list) list.push(id);
    else used.set(accelerator, [id]);
  };
  for (const action of shortcutActions) {
    const accelerator = bindings[action.id];
    if (!accelerator) continue;
    if (action.family === 'digit' && isDigitFamily(accelerator)) {
      const prefix = modifierPart(accelerator);
      for (let digit = 1; digit <= 9; digit++) push(`${prefix}+${digit}`, action.id);
    } else push(accelerator, action.id);
  }
  return [...used.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([accelerator, actionIds]) => ({ accelerator, actionIds }));
}

const displayKeys: Record<string, string> = {
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: 'Esc',
  Enter: '↵',
  Backspace: '⌫',
  Delete: 'Del',
  Space: 'Space',
};

export function acceleratorKeys(
  accelerator: string | null,
  platform: 'mac' | 'other',
  family?: 'digit',
): string[] {
  if (!accelerator) return [];
  const parts = accelerator.split('+');
  const key = parts.pop()!;
  const chips = parts.map((part) => {
    if (part === 'Mod') return platform === 'mac' ? '⌘' : 'Ctrl';
    if (part === 'Ctrl') return platform === 'mac' ? '⌃' : 'Ctrl';
    if (part === 'Shift') return '⇧';
    if (part === 'Alt') return platform === 'mac' ? '⌥' : 'Alt';
    return part;
  });
  const label = displayKeys[key] ?? key;
  chips.push(family === 'digit' && isDigitFamily(accelerator) ? `${label}…9` : label);
  return chips;
}

export function shortcutGroups(): Array<{ title: string; actions: ShortcutAction[] }> {
  const groups: Array<{ title: string; actions: ShortcutAction[] }> = [];
  for (const action of shortcutActions) {
    const last = groups.at(-1);
    if (last && last.title === action.group) last.actions.push(action);
    else groups.push({ title: action.group, actions: [action] });
  }
  return groups;
}
