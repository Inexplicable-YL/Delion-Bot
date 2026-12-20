import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  Bars3BottomLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { Button } from '../../../../ui/Button';
import { cn } from '../../../../ui/cn';
import { DocumentToolbarButton, type DocumentFind } from '../../../../ui/DocumentToolbar';
import { IconButton } from '../../../../ui/IconButton';
import {
  findMatches,
  replacementOf,
  resolveFind,
  useFindStore,
  type FindSearch,
  type FindSession,
  type FindTarget,
  type ResolvedFind,
} from './find';

const replaceButtonClass = 'px-1 text-ui-callout';
const fieldInputClass =
  'min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-ink-2 touch:text-ui-input-touch';

function FindToggle({
  label,
  pressed,
  onToggle,
  children,
}: {
  label: string;
  pressed: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <IconButton
      size={null}
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      className="size-5 rounded-pill text-ui-caption"
      onClick={onToggle}
    >
      {children}
    </IconButton>
  );
}

function FindField({ invalid, children }: { invalid?: boolean; children: ReactNode }) {
  return (
    <div
      className={cn(
        'flex h-6 w-56 min-w-0 items-center gap-0.5 rounded-pill bg-surface pr-0.5 pl-2.5 shadow-hairline focus-within:shadow-focus',
        invalid && 'shadow-invalid',
      )}
    >
      {children}
    </div>
  );
}

function FindBubble({
  findKey,
  text,
  find,
  target,
}: {
  findKey: string;
  text: string;
  find: ResolvedFind;
  target: FindTarget;
}) {
  const search = useFindStore((state) => state.search);
  const replacement = useFindStore((state) => state.replacement);
  const replaceOpen = useFindStore((state) => state.replaceOpen) && !!target.replace;
  const preserveCase = useFindStore((state) => state.preserveCase);
  const scope = useFindStore((state) => state.sessions[findKey]?.scope ?? null);
  const [selectOnMount] = useState(() => (input: HTMLInputElement | null) => input?.select());
  const { matches, current } = find;
  const update = (patch: Partial<FindSession>) => useFindStore.getState().update(findKey, patch);
  const reveal = (position: number, patch: Partial<FindSession> = {}) =>
    update({ ...patch, position, reveal: find.reveal + 1 });
  const anchor = () => (current >= 0 ? matches[current]!.from : target.selection().from);

  const changeSearch = (patch: Partial<FindSearch>) => {
    const next = { ...search, ...patch };
    useFindStore.setState({ search: next });
    const base = anchor();
    const found = findMatches(text, next, scope) ?? [];
    reveal(found.find((match) => match.from >= base)?.from ?? found[0]?.from ?? base);
  };
  const findNext = () => {
    if (!matches.length) return;
    const base = current >= 0 ? matches[current]!.from + 1 : target.selection().from;
    reveal((matches.find((match) => match.from >= base) ?? matches[0]!).from);
  };
  const findPrevious = () => {
    if (!matches.length) return;
    const base = anchor();
    reveal((matches.findLast((match) => match.from < base) ?? matches.at(-1)!).from);
  };
  const toggleScope = () => {
    if (scope) {
      update({ scope: null });
      return;
    }
    const { from, to } = target.selection();
    if (from !== to) {
      update({ scope: { from, to } });
      return;
    }
    const lineEnd = text.indexOf('\n', to);
    update({
      scope: {
        from: text.lastIndexOf('\n', from - 1) + 1,
        to: lineEnd === -1 ? text.length : lineEnd,
      },
    });
  };
  const grownScope = (delta: number) => scope && { from: scope.from, to: scope.to + delta };
  const replaceCurrent = () => {
    if (current < 0) {
      findNext();
      return;
    }
    const match = matches[current]!;
    const insert = replacementOf(text, match, search, replacement, preserveCase);
    target.replace?.([{ ...match, insert }]);
    reveal(match.from + insert.length, {
      scope: grownScope(insert.length - (match.to - match.from)),
    });
  };
  const replaceAll = () => {
    if (!matches.length) return;
    const changes = matches.map((match) => ({
      ...match,
      insert: replacementOf(text, match, search, replacement, preserveCase),
    }));
    target.replace?.(changes);
    update({
      scope: grownScope(
        changes.reduce((sum, change) => sum + change.insert.length - (change.to - change.from), 0),
      ),
    });
  };
  const close = () => {
    useFindStore.getState().hide(findKey);
    target.focus?.();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  };

  const status = !matches.length
    ? i18nT('document.no_result')
    : current < 0
      ? i18nT('document.total_items', { value0: matches.length })
      : i18nT('document.item_of', {
          value0: current + 1,
          value1: matches.length,
        });

  return (
    <div
      role="search"
      aria-label={i18nT('document.find')}
      className={cn(
        'popup-surface glass flex items-start gap-1 px-1 py-0.5 text-ui-callout dark:[--glass-rim:transparent]',
        replaceOpen ? 'rounded-card' : 'rounded-pill',
      )}
      onKeyDown={onKeyDown}
    >
      {target.replace && (
        <DocumentToolbarButton
          label={replaceOpen ? i18nT('document.collapsereplace') : i18nT('document.expand_replace')}
          aria-expanded={replaceOpen}
          className="h-auto w-5 self-stretch"
          onClick={() => useFindStore.setState({ replaceOpen: !replaceOpen })}
        >
          {replaceOpen ? <ChevronDownIcon /> : <ChevronRightIcon />}
        </DocumentToolbarButton>
      )}
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex items-center gap-1">
          <FindField invalid={find.invalid}>
            <input
              ref={selectOnMount}
              autoFocus
              className={fieldInputClass}
              placeholder={i18nT('document.find')}
              aria-label={i18nT('document.find')}
              aria-invalid={find.invalid || undefined}
              value={search.query}
              onChange={(event) => changeSearch({ query: event.target.value })}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                event.preventDefault();
                if (event.shiftKey) findPrevious();
                else findNext();
              }}
            />
            <FindToggle
              label={i18nT('document.case_sensitive')}
              pressed={search.caseSensitive}
              onToggle={() => changeSearch({ caseSensitive: !search.caseSensitive })}
            >
              Aa
            </FindToggle>
            <FindToggle
              label={i18nT('document.whole_word_match')}
              pressed={search.wholeWord}
              onToggle={() => changeSearch({ wholeWord: !search.wholeWord })}
            >
              <span className="underline underline-offset-2">ab</span>
            </FindToggle>
            <FindToggle
              label={i18nT('document.use_regular_expressions')}
              pressed={search.regexp}
              onToggle={() => changeSearch({ regexp: !search.regexp })}
            >
              .*
            </FindToggle>
          </FindField>
          <span
            aria-live="polite"
            className="min-w-28 whitespace-nowrap px-1 tabular-nums text-ink-2"
          >
            {status}
          </span>
          <div className="flex items-center">
            <DocumentToolbarButton
              label={i18nT('document.previous_match')}
              disabled={!matches.length}
              onClick={findPrevious}
            >
              <ArrowUpIcon />
            </DocumentToolbarButton>
            <DocumentToolbarButton
              label={i18nT('document.next_match')}
              disabled={!matches.length}
              onClick={findNext}
            >
              <ArrowDownIcon />
            </DocumentToolbarButton>
            <DocumentToolbarButton
              label={i18nT('document.find_in_selection')}
              aria-pressed={!!scope}
              onClick={toggleScope}
            >
              <Bars3BottomLeftIcon />
            </DocumentToolbarButton>
            <DocumentToolbarButton label={i18nT('document.close_search')} onClick={close}>
              <XMarkIcon />
            </DocumentToolbarButton>
          </div>
        </div>
        {replaceOpen && (
          <div className="flex items-center gap-1">
            <FindField>
              <input
                className={fieldInputClass}
                placeholder={i18nT('document.replace')}
                aria-label={i18nT('document.replace')}
                value={replacement}
                onChange={(event) => useFindStore.setState({ replacement: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  replaceCurrent();
                }}
              />
              <FindToggle
                label={i18nT('document.preserve_case')}
                pressed={preserveCase}
                onToggle={() => useFindStore.setState({ preserveCase: !preserveCase })}
              >
                AB
              </FindToggle>
            </FindField>
            <Button
              size="sm"
              variant="ghost"
              className={replaceButtonClass}
              disabled={!matches.length}
              onClick={replaceCurrent}
            >
              {i18nT('document.replace')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className={replaceButtonClass}
              disabled={!matches.length}
              onClick={replaceAll}
            >
              {i18nT('document.replace_all')}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

export function documentFind(
  findKey: string,
  session: FindSession | undefined,
  search: FindSearch,
  text: string,
  target: FindTarget | null,
): { resolved: ResolvedFind | null; toolbar: DocumentFind } {
  const resolved = resolveFind(session, search, text);
  return {
    resolved,
    toolbar: {
      open: !!session,
      onToggle: () => useFindStore.getState().toggle(findKey),
      bubble: session && resolved && target && (
        <FindBubble
          key={session.focus}
          findKey={findKey}
          text={text}
          find={resolved}
          target={target}
        />
      ),
    },
  };
}
