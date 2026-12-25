type HourRange = readonly [from: number, to: number];
type MonthDay = readonly [month: number, day: number];
type DateRange = readonly [from: MonthDay, to: MonthDay];

type GreetingRule = {
  key: string;
  hours?: readonly HourRange[];
  dates?: readonly DateRange[];
};

const exactDate = (month: number, day: number): DateRange => [
  [month, day],
  [month, day],
];

const greetingRules: readonly GreetingRule[] = [
  { key: 'chat.when_you_are_ready' },
  { key: 'chat.what_do_you_want' },
  { key: 'chat.is_there_anything_you' },
  { key: 'chat.where_do_we_start' },
  { key: 'chat.greeting_general_1' },
  { key: 'chat.greeting_general_2' },
  { key: 'chat.greeting_general_3' },
  { key: 'chat.greeting_general_4' },
  { key: 'chat.greeting_general_5' },
  { key: 'chat.greeting_general_6' },
  { key: 'chat.greeting_general_7' },
  { key: 'chat.greeting_general_8' },
  { key: 'chat.greeting_general_9' },
  { key: 'chat.greeting_night_1', hours: [[0, 5]] },
  { key: 'chat.greeting_night_2', hours: [[0, 5]] },
  { key: 'chat.greeting_morning_1', hours: [[5, 11]] },
  { key: 'chat.greeting_morning_2', hours: [[5, 11]] },
  { key: 'chat.greeting_morning_3', hours: [[5, 11]] },
  { key: 'chat.greeting_noon_1', hours: [[11, 14]] },
  { key: 'chat.greeting_noon_2', hours: [[11, 14]] },
  { key: 'chat.greeting_afternoon_1', hours: [[14, 18]] },
  { key: 'chat.greeting_afternoon_2', hours: [[14, 18]] },
  { key: 'chat.greeting_evening_1', hours: [[18, 24]] },
  { key: 'chat.greeting_evening_2', hours: [[18, 24]] },
  { key: 'chat.greeting_evening_3', hours: [[18, 24]] },
  { key: 'chat.greeting_new_year', dates: [exactDate(1, 1)] },
  { key: 'chat.greeting_valentines', dates: [exactDate(2, 14)] },
  { key: 'chat.greeting_labor_day', dates: [exactDate(5, 1)] },
  { key: 'chat.greeting_childrens_day', dates: [exactDate(6, 1)] },
  { key: 'chat.greeting_halloween', dates: [exactDate(10, 31)] },
  { key: 'chat.greeting_christmas_eve', dates: [exactDate(12, 24)] },
  { key: 'chat.greeting_christmas', dates: [exactDate(12, 25)] },
  { key: 'chat.greeting_new_years_eve', dates: [exactDate(12, 31)] },
];

const categoryWeights = { holiday: 5, time: 3, general: 2 } as const;

const dateCode = ([month, day]: MonthDay) => month * 100 + day;

function matchesDate(now: Date, ranges: readonly DateRange[]): boolean {
  const current = dateCode([now.getMonth() + 1, now.getDate()]);
  return ranges.some(([from, to]) => {
    const start = dateCode(from);
    const end = dateCode(to);
    return start <= end ? current >= start && current <= end : current >= start || current <= end;
  });
}

function matchesHour(now: Date, ranges: readonly HourRange[]): boolean {
  const hour = now.getHours();
  return ranges.some(([from, to]) =>
    from <= to ? hour >= from && hour < to : hour >= from || hour < to,
  );
}

function pickRule(rules: readonly GreetingRule[], random: () => number): string {
  return rules[Math.min(rules.length - 1, Math.floor(random() * rules.length))]!.key;
}

export function pickChatGreeting(now = new Date(), random = Math.random): string {
  const groups = [
    {
      weight: categoryWeights.holiday,
      rules: greetingRules.filter((rule) => rule.dates && matchesDate(now, rule.dates)),
    },
    {
      weight: categoryWeights.time,
      rules: greetingRules.filter((rule) => rule.hours && matchesHour(now, rule.hours)),
    },
    {
      weight: categoryWeights.general,
      rules: greetingRules.filter((rule) => !rule.dates && !rule.hours),
    },
  ].filter(({ rules }) => rules.length > 0);
  const total = groups.reduce((sum, { weight }) => sum + weight, 0);
  const roll = random() * total;
  let cursor = 0;
  for (const group of groups) {
    cursor += group.weight;
    if (roll < cursor || group === groups.at(-1)) return pickRule(group.rules, random);
  }
  return pickRule(groups[0]!.rules, random);
}
