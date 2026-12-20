import { t as i18nT } from '../../../core/protocol/i18n';
import { CronExpressionParser } from 'cron-parser';
import { RRuleTemporal } from 'rrule-temporal';
import type { ScheduleTiming } from '../contract';

export function scheduleRule(timing: ScheduleTiming) {
  let rruleString: string;
  if (timing.frequency === 'custom') {
    const lines = timing.rule
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const cronFields = timing.rule.split(/\s+/);
    if (
      lines.length === 1 &&
      cronFields.length === 5 &&
      timing.timeZone &&
      !/\bH\b/i.test(timing.rule)
    ) {
      const parse = (currentDate: Date) =>
        CronExpressionParser.parse(timing.rule, { currentDate, tz: timing.timeZone });
      try {
        parse(new Date()).next();
      } catch {
        throw new Error(i18nT('schedule.please_enter_a_valid'));
      }
      return {
        next: (after: Date) => ({ epochMilliseconds: parse(after).next().getTime() }),
        previous: (before: Date, inclusive = false) => ({
          epochMilliseconds: parse(new Date(before.getTime() + Number(inclusive)))
            .prev()
            .getTime(),
        }),
      };
    }
    if (
      lines.length !== 2 ||
      !/^DTSTART(?:;TZID=[\w/+.-]+)?:\d{8}T\d{6}Z?$/.test(lines[0]!) ||
      !/^RRULE:FREQ=(?:MINUTELY|HOURLY|DAILY|WEEKLY|MONTHLY|YEARLY)(?:;|$)/.test(lines[1]!) ||
      (!lines[0]!.includes(';TZID=') && !lines[0]!.endsWith('Z'))
    )
      throw new Error(i18nT('schedule.please_enter_dtstart_and'));
    rruleString = lines.join('\n');
  } else {
    const { frequency, interval, monthDay, start, timeZone, weekdays } = timing;
    if (frequency === 'weekly' && weekdays.length === 0)
      throw new Error(i18nT('schedule.please_select_at_least'));
    const tz = new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone;
    const stamp = start.replace(/[-:]/g, '').padEnd(15, '0');
    const frequencies = {
      once: 'DAILY',
      minutes: 'MINUTELY',
      hours: 'HOURLY',
      daily: 'DAILY',
      weekdays: 'WEEKLY',
      weekly: 'WEEKLY',
      monthly: 'MONTHLY',
    };
    const parts = [`FREQ=${frequencies[frequency]}`, `INTERVAL=${interval}`];
    if (frequency === 'once') parts.push('COUNT=1');
    if (frequency === 'weekdays') parts.push('BYDAY=MO,TU,WE,TH,FR');
    if (frequency === 'weekly') parts.push(`BYDAY=${weekdays.join(',')}`);
    if (frequency === 'monthly') {
      parts.push(`BYMONTHDAY=${monthDay},-1`, 'BYSETPOS=1');
    }
    rruleString = `DTSTART;TZID=${tz}:${stamp}\nRRULE:${parts.join(';')}`;
  }
  try {
    const rule = new RRuleTemporal({ rruleString, strict: true, maxIterations: 100_000 });
    if ((rule.options().bySecond?.length ?? 0) > 1) throw new Error('BYSECOND');
    return rule;
  } catch {
    throw new Error(i18nT('schedule.invalid_time_rule_please'));
  }
}

export function occurrenceTime(occurrence: { epochMilliseconds: number } | null) {
  return occurrence ? new Date(occurrence.epochMilliseconds).toISOString() : null;
}
