import { expect, it } from 'vitest';
import { pickChatGreeting } from '../../../../../src/modules/chat/view/tab/greetings';

const at = (month: number, day: number, hour: number) => new Date(2026, month - 1, day, hour);

const sequence = (...values: number[]) => {
  let index = 0;
  return () => values[index++] ?? 0;
};

it('节日只在对应日期进入选择池并优先命中', () => {
  expect(pickChatGreeting(at(12, 25, 9), sequence(0, 0))).toBe('chat.greeting_christmas');
  expect(pickChatGreeting(at(1, 1, 9), sequence(0, 0))).toBe('chat.greeting_new_year');
  expect(pickChatGreeting(at(12, 31, 9), sequence(0, 0))).toBe('chat.greeting_new_years_eve');
  expect(pickChatGreeting(at(10, 3, 9), sequence(0.5, 0))).toBe('chat.greeting_morning_1');
  expect(pickChatGreeting(at(9, 10, 9), sequence(0.5, 0))).toBe('chat.greeting_morning_1');
});

it('按早上、中午、下午、晚上和凌晨限定时段问候', () => {
  expect(pickChatGreeting(at(3, 15, 6), sequence(0.5, 0.99))).toBe('chat.greeting_morning_3');
  expect(pickChatGreeting(at(3, 15, 10), sequence(0.5, 0.99))).toBe('chat.greeting_morning_3');
  expect(pickChatGreeting(at(3, 15, 11), sequence(0.5, 0.99))).toBe('chat.greeting_noon_2');
  expect(pickChatGreeting(at(3, 15, 12), sequence(0.5, 0.99))).toBe('chat.greeting_noon_2');
  expect(pickChatGreeting(at(3, 15, 15), sequence(0.5, 0.99))).toBe('chat.greeting_afternoon_2');
  expect(pickChatGreeting(at(3, 15, 19), sequence(0.5, 0.99))).toBe('chat.greeting_evening_3');
  expect(pickChatGreeting(at(3, 15, 1), sequence(0.5, 0.99))).toBe('chat.greeting_night_2');
});

it('节日概率最高，时段略高于普通，普通条目包含旧问候', () => {
  expect(pickChatGreeting(at(12, 25, 9), sequence(0.49, 0))).toBe('chat.greeting_christmas');
  expect(pickChatGreeting(at(12, 25, 9), sequence(0.51, 0))).toBe('chat.greeting_morning_1');
  expect(pickChatGreeting(at(12, 25, 9), sequence(0.81, 0))).toBe('chat.when_you_are_ready');
  expect(pickChatGreeting(at(3, 15, 9), sequence(0.59, 0))).toBe('chat.greeting_morning_1');
  expect(pickChatGreeting(at(3, 15, 9), sequence(0.6, 0))).toBe('chat.when_you_are_ready');

  const general = [
    'chat.when_you_are_ready',
    'chat.what_do_you_want',
    'chat.is_there_anything_you',
    'chat.where_do_we_start',
    ...Array.from({ length: 9 }, (_, index) => `chat.greeting_general_${index + 1}`),
  ];
  for (let index = 0; index < general.length; index += 1) {
    expect(pickChatGreeting(at(3, 15, 9), sequence(0.9, (index + 0.5) / general.length))).toBe(
      general[index],
    );
  }
});
