import { t as i18nT } from '../../../core/protocol/i18n';
import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import {
  ClipboardIcon as ClipboardPaste,
  CommandLineIcon as SquareTerminal,
  DocumentDuplicateIcon as Copy,
  PlusIcon as Plus,
  XMarkIcon as X,
} from '@heroicons/react/24/outline';
import { onTerminalEvent, terminalClient } from './client';
import { useTerminalStore } from './store';
import { showToast } from '../../../ui/Toast';
import { Button } from '../../../ui/Button';
import { cn } from '../../../ui/cn';
import '@xterm/xterm/css/xterm.css';
import { ErrorText } from '../../../ui/Alert';
import { errorMessage } from '../../../core/protocol/contract';

function terminalColor(value: string): string {
  const context = document.createElement('canvas').getContext('2d')!;
  context.fillStyle = value;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
  return `rgb(${r}, ${g}, ${b})`;
}

function withAlpha(color: string, alpha: number): string {
  return color.replace('rgb(', 'rgba(').replace(')', `, ${alpha})`);
}

function terminalTheme(style: CSSStyleDeclaration): ITheme {
  const foreground = terminalColor(style.color);
  const background = terminalColor(
    style.getPropertyValue('--workbench-surface') || style.getPropertyValue('--page'),
  );
  return {
    background: withAlpha(background, 0),
    foreground,
    cursor: foreground,
    cursorAccent: background,
    selectionBackground: withAlpha(foreground, 0.28),
    selectionInactiveBackground: withAlpha(foreground, 0.16),
  };
}

const noTabs: never[] = [];

export function TerminalTab({ tabId }: { tabId: string }) {
  const desktop = Boolean(window.nisyro);
  const projectId = tabId.slice('terminal:'.length);
  const tabs = useTerminalStore((state) => state.tabs[projectId]) ?? noTabs;
  const remembered = useTerminalStore((state) => state.active[projectId]);
  const select = useTerminalStore((state) => state.select);
  const [creating, setCreating] = useState(false);
  const [reported, setReported] = useState<string | null>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const screen = useRef<Terminal | null>(null);

  const active = tabs.find((item) => item.id === remembered) ?? tabs[0];
  const activeId = active?.id ?? null;

  const create = async () => {
    if (!desktop) return;
    setCreating(true);
    setReported(null);
    try {
      await useTerminalStore.getState().create(projectId);
    } catch (cause) {
      showToast({
        variant: 'error',
        title: i18nT('terminal.failed_to_create_new'),
        description: errorMessage(cause),
      });
    }
    setCreating(false);
  };

  const opened = useQuery({
    queryKey: ['terminal', 'open', projectId],
    queryFn: async () => {
      const items = await useTerminalStore.getState().load(projectId);
      if (!items.length) await create();
      return null;
    },
    enabled: desktop,
    gcTime: 0,
    staleTime: Infinity,
  });
  const busy = desktop && (opened.isPending || creating);
  const error = desktop
    ? (reported ?? (opened.error ? errorMessage(opened.error) : null))
    : i18nT('terminal.the_built_in_terminal');

  const copy = async () => {
    const text = screen.current?.getSelection();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch (cause) {
      showToast({
        variant: 'error',
        title: i18nT('terminal.copy_failed'),
        description: errorMessage(cause),
      });
    }
  };
  const paste = async () => {
    const current = screen.current;
    if (!current || current.options.disableStdin) return;
    try {
      const text = await navigator.clipboard.readText();
      if (screen.current !== current) return;
      current.paste(text);
      current.focus();
    } catch (cause) {
      showToast({
        variant: 'error',
        title: i18nT('terminal.paste_failed'),
        description: errorMessage(cause),
      });
    }
  };

  const attachTerminal = (element: HTMLDivElement | null) => {
    if (!element) return;
    const session = useTerminalStore.getState().output[activeId ?? ''];
    if (!activeId || !session) return;
    const style = getComputedStyle(element);
    const terminal = new Terminal({
      allowTransparency: true,
      fontFamily: style.fontFamily,
      fontSize: parseFloat(style.fontSize),
      theme: terminalTheme(style),
      minimumContrastRatio: 4.5,
      disableStdin: active?.exitCode !== null,
      altClickMovesCursor: true,
      cursorStyle: 'block',
      cursorBlink: true,
      allowProposedApi: false,
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(element);
    let replaying = true;
    terminal.write(session.buffer, () => {
      replaying = false;
    });
    screen.current = terminal;
    const selection = terminal.onSelectionChange(() => setHasSelection(terminal.hasSelection()));
    terminal.attachCustomKeyEventHandler((event) => {
      const clipboardModifier =
        window.nisyro?.platform === 'darwin'
          ? event.metaKey && !event.ctrlKey && !event.shiftKey
          : event.ctrlKey && !event.metaKey && event.shiftKey;
      if (event.type === 'keydown' && clipboardModifier && !event.altKey) {
        if (event.code === 'KeyC' || event.code === 'KeyV') {
          event.preventDefault();
          if (event.code === 'KeyC') void copy();
          else void paste();
          return false;
        }
      }
      return true;
    });
    const reportError = (cause: unknown) => setReported(errorMessage(cause));
    const resize = () => {
      if (!element.clientWidth || !element.clientHeight) return;
      fit.fit();
      void terminalClient
        .resize({ id: activeId, cols: terminal.cols, rows: terminal.rows })
        .catch(reportError);
    };
    const input = terminal.onData((data) => {
      if (replaying) return;
      void terminalClient.write({ id: activeId, data }).catch(reportError);
    });
    let lastSequence = session.sequence;
    const stopEvents = onTerminalEvent('event', (event) => {
      if (event.id !== activeId || event.sequence <= lastSequence) return;
      lastSequence = event.sequence;
      if (event.type === 'data') terminal.write(event.data);
      else terminal.options.disableStdin = true;
    });
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    const themeObserver = new MutationObserver(() => {
      const style = getComputedStyle(element);
      terminal.options.theme = terminalTheme(style);
      terminal.options.fontFamily = style.fontFamily;
      terminal.options.fontSize = parseFloat(style.fontSize);
      resize();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style'],
    });
    const workbench = element.closest('[data-workbench-surface]');
    if (workbench)
      themeObserver.observe(workbench, {
        attributes: true,
        attributeFilter: ['data-workbench-surface'],
      });
    resize();
    terminal.focus();
    return () => {
      stopEvents();
      observer.disconnect();
      themeObserver.disconnect();
      input.dispose();
      selection.dispose();
      screen.current = null;
      setHasSelection(false);
      terminal.dispose();
    };
  };
  const close = async (id: string) => {
    try {
      await useTerminalStore.getState().close(projectId, id);
    } catch (cause) {
      showToast({
        variant: 'error',
        title: i18nT('terminal.couldn_t_close_terminal'),
        description: errorMessage(cause),
      });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1">
        <div
          aria-label={i18nT('terminal.terminal_session')}
          className="flex min-w-0 flex-1 gap-1 overflow-x-auto"
          role="tablist"
        >
          {tabs.map((session, index) => (
            <div
              key={session.id}
              className={cn(
                'flex shrink-0 items-center rounded-control text-ui-body text-ink-2',
                session.id === activeId && 'bg-hover text-ink',
              )}
            >
              <button
                aria-selected={session.id === activeId}
                className="flex items-center gap-2 rounded-control px-3 py-1.5 focus-visible:outline focus-visible:outline-accent"
                role="tab"
                type="button"
                onClick={() => select(projectId, session.id)}
              >
                <SquareTerminal className="size-4" />
                {session.title} {index + 1}
                {session.exitCode !== null && (
                  <span className="text-ui-subhead text-ink-2">{i18nT('terminal.ended')}</span>
                )}
              </button>
              <Button
                aria-label={i18nT('terminal.close_terminal_2', { value0: index + 1 })}
                title={i18nT('terminal.close_terminal')}
                variant="ghost"
                size="icon-xs"
                onClick={() => void close(session.id)}
              >
                <X />
              </Button>
            </div>
          ))}
        </div>
        <Button
          aria-label={i18nT('terminal.copy_terminal_selection')}
          title={
            window.nisyro?.platform === 'darwin'
              ? i18nT('terminal.copy_selection_c')
              : i18nT('terminal.copy_selection_ctrl_shift')
          }
          disabled={!hasSelection}
          variant="ghost"
          size="icon-sm"
          onClick={() => void copy()}
        >
          <Copy />
        </Button>
        <Button
          aria-label={i18nT('terminal.paste_into_terminal')}
          title={
            window.nisyro?.platform === 'darwin'
              ? i18nT('terminal.paste_v')
              : i18nT('terminal.paste_ctrl_shift_v')
          }
          disabled={!active || active.exitCode !== null}
          variant="ghost"
          size="icon-sm"
          onClick={() => void paste()}
        >
          <ClipboardPaste />
        </Button>
        <Button
          aria-label={i18nT('terminal.create_a_new_terminal')}
          title={i18nT('terminal.create_a_new_terminal')}
          disabled={busy}
          variant="ghost"
          size="icon-sm"
          onClick={() => void create()}
        >
          <Plus />
        </Button>
      </div>
      {error && (
        <ErrorText size="sm" className="shrink-0 px-3 py-2">
          {error}
        </ErrorText>
      )}
      {active?.exitCode !== null && active && (
        <p className="shrink-0 px-3 py-1 text-ui-subhead text-ink-2">
          {i18nT('terminal.the_process_has_ended')}
          {active.exitCode}
          {i18nT('terminal.you_can_create_a')}
        </p>
      )}
      {!activeId && (
        <div className="flex flex-1 items-center justify-center text-ui-body text-ink-2">
          {busy ? i18nT('terminal.opening_terminal') : i18nT('terminal.click_new_terminal')}
        </div>
      )}
      <div
        key={activeId}
        ref={attachTerminal}
        data-slot="terminal-screen"
        title={i18nT('terminal.drag_to_select_text')}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (screen.current?.hasSelection()) void copy();
          else void paste();
        }}
        className={cn(
          'terminal-surface min-h-0 flex-1 overflow-hidden p-2 font-mono text-ui-body text-ink',
          !activeId && 'hidden',
        )}
      />
    </div>
  );
}
