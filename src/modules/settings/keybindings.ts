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
  | 'open-shortcuts';

export type ShortcutScope = 'global' | 'workbench';

export interface ShortcutAction {
  id: ShortcutActionId;
  scope: ShortcutScope;
  group: string;
  label: string;
  defaultKeys: string | null;
  family?: 'digit';
}

export const shortcutActions: readonly ShortcutAction[] = [
  {
    id: 'new-project',
    scope: 'global',
    group: 'settings.file',
    label: 'settings.new_project',
    defaultKeys: 'Mod+Shift+N',
  },
  {
    id: 'import-files',
    scope: 'global',
    group: 'settings.file',
    label: 'settings.import_local_files',
    defaultKeys: 'Mod+O',
  },
  {
    id: 'global-search',
    scope: 'global',
    group: 'settings.file',
    label: 'settings.global_search',
    defaultKeys: 'Mod+K',
  },
  {
    id: 'open-home',
    scope: 'global',
    group: 'settings.navigation',
    label: 'settings.new_chat',
    defaultKeys: 'Mod+1',
  },
  {
    id: 'open-connectors',
    scope: 'global',
    group: 'settings.navigation',
    label: 'settings.connector',
    defaultKeys: 'Mod+2',
  },
  {
    id: 'open-settings',
    scope: 'global',
    group: 'settings.navigation',
    label: 'settings.settings',
    defaultKeys: 'Mod+,',
  },
  {
    id: 'zoom-in',
    scope: 'global',
    group: 'settings.view_2',
    label: 'settings.zoom_in',
    defaultKeys: 'Mod+=',
  },
  {
    id: 'zoom-out',
    scope: 'global',
    group: 'settings.view_2',
    label: 'settings.zoom_out',
    defaultKeys: 'Mod+-',
  },
  {
    id: 'zoom-reset',
    scope: 'global',
    group: 'settings.view_2',
    label: 'settings.reset_zoom',
    defaultKeys: 'Mod+0',
  },
  {
    id: 'toggle-word-wrap',
    scope: 'global',
    group: 'settings.view_2',
    label: 'settings.automatic_line_wrapping',
    defaultKeys: 'Alt+Z',
  },
  {
    id: 'find',
    scope: 'workbench',
    group: 'settings.workbench',
    label: 'settings.find',
    defaultKeys: 'Mod+F',
  },
  {
    id: 'split-right',
    scope: 'workbench',
    group: 'settings.workbench',
    label: 'settings.split_right',
    defaultKeys: 'Mod+\\',
  },
  {
    id: 'close-tab',
    scope: 'workbench',
    group: 'settings.workbench',
    label: 'settings.close_current_tab',
    defaultKeys: 'Mod+W',
  },
  {
    id: 'next-tab',
    scope: 'workbench',
    group: 'settings.workbench',
    label: 'settings.next_label',
    defaultKeys: 'Mod+PageDown',
  },
  {
    id: 'previous-tab',
    scope: 'workbench',
    group: 'settings.workbench',
    label: 'settings.previous_label',
    defaultKeys: 'Mod+PageUp',
  },
  {
    id: 'focus-group',
    scope: 'workbench',
    group: 'settings.workbench',
    label: 'settings.focus_working_group',
    defaultKeys: 'Alt+1',
    family: 'digit',
  },
  {
    id: 'open-shortcuts',
    scope: 'global',
    group: 'settings.help',
    label: 'settings.list_of_shortcut_keys',
    defaultKeys: 'F1',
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
