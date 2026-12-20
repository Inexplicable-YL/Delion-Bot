import { intlDateTimeFormat, t as i18nT } from '../../../core/protocol/i18n';
import { useId, useState, type ReactNode } from 'react';
import {
  CalendarDaysIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpDownIcon,
  ClockIcon,
} from '@heroicons/react/24/outline';
import { Button } from '../../../ui/Button';
import { cn } from '../../../ui/cn';
import { IconButton } from '../../../ui/IconButton';
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from '../../../ui/Popover';
import { SearchInput } from '../../../ui/SearchInput';
import { localDateTime, localTimeZone } from './schedule-format';

const dateLabelOptions: Intl.DateTimeFormatOptions = { dateStyle: 'long', timeZone: 'UTC' };
const monthLabelOptions: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'long',
  timeZone: 'UTC',
};
const days = [
  'schedule.one',
  'schedule.two',
  'schedule.three',
  'schedule.four',
  'schedule.five',
  'schedule.six',
  'schedule.day_2',
];

function PickerButton({
  children,
  label,
  disabled,
}: {
  children: ReactNode;
  label: string;
  disabled?: boolean;
}) {
  return (
    <PopoverTrigger asChild>
      <Button
        aria-label={label}
        disabled={disabled}
        variant="outline"
        className="max-w-full justify-between rounded-control text-ui-body font-normal tabular-nums"
      >
        {children}
      </Button>
    </PopoverTrigger>
  );
}

function CalendarGrid({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const initial = new Date(`${value}T00:00:00Z`);
  const [month, setMonth] = useState(
    () => new Date(Date.UTC(initial.getUTCFullYear(), initial.getUTCMonth(), 1)),
  );
  const selectedMonth = month.getUTCMonth();
  const today = localDateTime(new Date()).slice(0, 10);
  const start = month.getTime() - ((month.getUTCDay() + 6) % 7) * 86_400_000;
  const move = (step: number) =>
    setMonth(new Date(Date.UTC(month.getUTCFullYear(), selectedMonth + step, 1)));
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <IconButton aria-label={i18nT('schedule.last_month')} size="sm" onClick={() => move(-1)}>
          <ChevronLeftIcon />
        </IconButton>
        <span className="text-ui-headline tabular-nums" aria-live="polite">
          {intlDateTimeFormat(monthLabelOptions).format(month)}
        </span>
        <IconButton aria-label={i18nT('schedule.next_month')} size="sm" onClick={() => move(1)}>
          <ChevronRightIcon />
        </IconButton>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center">
        {days.map((day) => (
          <span className="py-1 text-ui-caption text-ink-2" key={day}>
            {i18nT(day)}
          </span>
        ))}
        {Array.from({ length: 42 }, (_, index) => {
          const date = new Date(start + index * 86_400_000);
          const key = date.toISOString().slice(0, 10);
          return (
            <PopoverClose asChild key={key}>
              <Button
                size="icon-sm"
                variant={value === key ? 'default' : 'ghost'}
                className={cn(
                  'w-full text-ui-body font-normal tabular-nums touch:min-w-0',
                  date.getUTCMonth() !== selectedMonth && key !== value && 'opacity-50',
                )}
                aria-label={intlDateTimeFormat(dateLabelOptions).format(date)}
                aria-pressed={value === key}
                aria-current={today === key ? 'date' : undefined}
                onClick={() => onChange(key)}
              >
                {date.getUTCDate()}
              </Button>
            </PopoverClose>
          );
        })}
      </div>
      <div className="flex justify-end">
        <PopoverClose asChild>
          <Button size="sm" variant="secondary" onClick={() => onChange(today)}>
            {i18nT('schedule.today')}
          </Button>
        </PopoverClose>
      </div>
    </>
  );
}

export function ScheduleDatePicker({
  collisionBoundary,
  value,
  disabled,
  onChange,
}: {
  collisionBoundary?: HTMLElement | null;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Popover>
      <PickerButton disabled={disabled} label={i18nT('schedule.date_2', { value0: value })}>
        {intlDateTimeFormat(dateLabelOptions).format(new Date(`${value}T00:00:00Z`))}
        <CalendarDaysIcon />
      </PickerButton>
      <PopoverContent
        className="grid w-72 gap-2 p-2"
        align="end"
        collisionBoundary={collisionBoundary}
        aria-label={i18nT('schedule.select_date')}
      >
        <CalendarGrid value={value} onChange={onChange} />
      </PopoverContent>
    </Popover>
  );
}

function TimeColumn({
  label,
  count,
  value,
  onChange,
}: {
  label: string;
  count: number;
  value: number;
  onChange: (value: number) => void;
}) {
  const id = useId();
  const [attach] = useState(() => (node: HTMLDivElement | null) => {
    if (!node) return;
    const option = node.firstElementChild as HTMLDivElement;
    node.scrollTop = (count + value) * option.offsetHeight;
    let wheelDelta = 0;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.deltaY === 0) return;
      event.preventDefault();
      const height = option.offsetHeight;
      const delta =
        event.deltaY *
        (event.deltaMode === 1 ? height : event.deltaMode === 2 ? node.clientHeight : 1);
      if (Math.sign(delta) !== Math.sign(wheelDelta)) wheelDelta = 0;
      wheelDelta += Math.sign(delta) * Math.min(Math.abs(delta), height);
      if (Math.abs(wheelDelta) < height) return;
      const step = Math.sign(wheelDelta) * height;
      wheelDelta -= step;
      node.scrollBy({ top: step, behavior: 'instant' });
    };
    const settle = () => {
      const index = Math.round(node.scrollTop / option.offsetHeight) % count;
      node.scrollTop = (count + index) * option.offsetHeight;
    };
    node.addEventListener('wheel', wheel, { passive: false });
    node.addEventListener('scrollend', settle);
    return () => {
      node.removeEventListener('wheel', wheel);
      node.removeEventListener('scrollend', settle);
    };
  });
  return (
    <div className="grid min-w-0 gap-1">
      <p id={id} className="text-center text-ui-caption text-ink-2">
        {label}
      </p>
      <div className="relative overflow-hidden rounded-control bg-inset">
        <div className="pointer-events-none absolute inset-x-1 top-1/2 h-control-sm -translate-y-1/2 rounded-control bg-selected touch:h-control-lg" />
        <div
          ref={attach}
          role="listbox"
          aria-labelledby={id}
          aria-activedescendant={`${id}-${count + value}`}
          tabIndex={0}
          data-slot="schedule-time-content"
          className="relative flex h-40 snap-y snap-mandatory flex-col overflow-y-auto overscroll-contain px-1 py-16 [scrollbar-width:none] touch:h-55 touch:py-22 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-ink [&::-webkit-scrollbar]:hidden"
          onScroll={(event) => {
            const node = event.currentTarget;
            const option = node.firstElementChild as HTMLDivElement;
            const cycle = count * option.offsetHeight;
            if (node.scrollTop < cycle / 2) node.scrollTop += cycle;
            else if (node.scrollTop > cycle * 2.5) node.scrollTop -= cycle;
            const next = Math.round(node.scrollTop / option.offsetHeight) % count;
            if (next !== value) onChange(next);
          }}
          onKeyDown={(event) => {
            const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
            if (!step && event.key !== 'Home' && event.key !== 'End') return;
            event.preventDefault();
            const index = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : value + step;
            const next = (index + count) % count;
            const node = event.currentTarget;
            const option = node.firstElementChild as HTMLDivElement;
            node.scrollTop = (count + next) * option.offsetHeight;
            if (next !== value) onChange(next);
          }}
        >
          {Array.from({ length: count * 3 }, (_, index) => {
            const option = index % count;
            const repeated = index < count || index >= count * 2;
            return (
              <div
                key={index}
                id={`${id}-${index}`}
                role="option"
                aria-hidden={repeated || undefined}
                aria-selected={!repeated && value === option}
                aria-posinset={option + 1}
                aria-setsize={count}
                className={cn(
                  'flex h-control-sm shrink-0 snap-center select-none items-center justify-center text-ui-body font-normal text-ink-2 tabular-nums touch:h-control-lg',
                  value === option && 'text-ink',
                )}
              >
                {String(option).padStart(2, '0')}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function ScheduleTimePicker({
  collisionBoundary,
  value,
  seconds,
  disabled,
  onChange,
}: {
  collisionBoundary?: HTMLElement | null;
  value: string;
  seconds: boolean;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const [hour = 0, minute = 0, second = 0] = value.split(':').map(Number);
  const change = (parts: number[]) =>
    onChange(parts.map((part) => String(part).padStart(2, '0')).join(':'));
  return (
    <Popover>
      <PickerButton label={i18nT('schedule.time_3', { value0: value })} disabled={disabled}>
        {seconds ? `${value.slice(0, 5)}:${String(second).padStart(2, '0')}` : value.slice(0, 5)}
        <ClockIcon />
      </PickerButton>
      <PopoverContent
        className="grid w-60 gap-2 p-2"
        align="end"
        collisionBoundary={collisionBoundary}
        aria-label={i18nT('schedule.select_time')}
      >
        <div className={cn('grid gap-2', seconds ? 'grid-cols-3' : 'grid-cols-2')}>
          <TimeColumn
            label={i18nT('schedule.time')}
            count={24}
            value={hour}
            onChange={(next) => change(seconds ? [next, minute, second] : [next, minute])}
          />
          <TimeColumn
            label={i18nT('schedule.points')}
            count={60}
            value={minute}
            onChange={(next) => change(seconds ? [hour, next, second] : [hour, next])}
          />
          {seconds && (
            <TimeColumn
              label={i18nT('schedule.seconds')}
              count={60}
              value={second}
              onChange={(next) => change([hour, minute, next])}
            />
          )}
        </div>
        <PopoverClose asChild>
          <Button size="sm" variant="secondary" className="justify-self-end">
            {i18nT('schedule.complete')}
          </Button>
        </PopoverClose>
      </PopoverContent>
    </Popover>
  );
}

const zoneHistoryKey = 'nisyro.schedule.time-zones';

function ZoneOptions({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [search, setSearch] = useState('');
  const [zones] = useState(() => {
    const available = [...new Set([localTimeZone, 'UTC', ...Intl.supportedValuesOf('timeZone')])];
    const recent = (localStorage.getItem(zoneHistoryKey) ?? '')
      .split('\n')
      .filter((zone) => available.includes(zone));
    const now = Date.now();
    return [...new Set([localTimeZone, ...recent, ...available])].map((zone) => ({
      zone,
      offset:
        new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'longOffset' })
          .formatToParts(now)
          .find(({ type }) => type === 'timeZoneName')
          ?.value.replace('GMT', 'UTC') ?? '',
    }));
  });
  const term = search.trim().toLowerCase().replaceAll(' ', '_');
  const filtered = zones.filter(
    ({ zone, offset }) => zone.toLowerCase().includes(term) || offset.toLowerCase().includes(term),
  );
  return (
    <>
      <SearchInput
        autoFocus
        aria-label={i18nT('schedule.search_time_zone')}
        placeholder={i18nT('schedule.search_for_city_time')}
        value={search}
        onChange={(event) => setSearch(event.currentTarget.value)}
      />
      <div className="grid max-h-56 min-w-0 gap-0.5 overflow-x-hidden overflow-y-auto">
        {filtered.map(({ zone, offset }) => (
          <PopoverClose asChild key={zone}>
            <Button
              size="sm"
              variant="ghost"
              className="min-h-row-compact w-full min-w-0 justify-start rounded-control text-left text-ui-body font-normal"
              aria-pressed={zone === value}
              onClick={() => {
                const recent = (localStorage.getItem(zoneHistoryKey) ?? '')
                  .split('\n')
                  .filter((item) => item && item !== zone);
                localStorage.setItem(zoneHistoryKey, [zone, ...recent].slice(0, 4).join('\n'));
                onChange(zone);
              }}
            >
              <span
                className="min-w-0 flex-1 truncate"
                title={`${zone}${zone === localTimeZone ? i18nT('schedule.system') : ''}`}
              >
                {zone}
                {zone === localTimeZone && i18nT('schedule.system')}
              </span>
              <span className="shrink-0 text-ui-caption whitespace-nowrap text-ink-2 tabular-nums">
                {offset}
              </span>
              <CheckIcon className={cn('shrink-0', zone !== value && 'invisible')} />
            </Button>
          </PopoverClose>
        ))}
        {filtered.length === 0 && (
          <p role="status" className="p-3 text-center text-ui-callout text-ink-2">
            {i18nT('schedule.no_matching_time_zone')}
          </p>
        )}
      </div>
    </>
  );
}

export function ScheduleZonePicker({
  collisionBoundary,
  value,
  disabled,
  onChange,
}: {
  collisionBoundary?: HTMLElement | null;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Popover>
      <PickerButton label={i18nT('schedule.time_zone_2', { value0: value })} disabled={disabled}>
        <span className="truncate">{value}</span>
        <ChevronUpDownIcon />
      </PickerButton>
      <PopoverContent
        align="end"
        collisionBoundary={collisionBoundary}
        aria-label={i18nT('schedule.select_time_zone')}
        className="grid w-80 min-w-0 gap-2 p-2"
      >
        <ZoneOptions value={value} onChange={onChange} />
      </PopoverContent>
    </Popover>
  );
}
