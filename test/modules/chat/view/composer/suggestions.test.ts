import { expect, it } from 'vitest';
import {
  pickChatSuggestions,
  randomSuggestionOrder,
} from '../../../../../src/modules/chat/view/composer/suggestions';

const order = randomSuggestionOrder(() => 0);
const availability = (
  connected: string[],
  {
    skills = [],
    webFetch = false,
    webSearch = false,
  }: { skills?: string[]; webFetch?: boolean; webSearch?: boolean } = {},
) => ({
  connected: new Set(connected),
  skills: new Set(skills),
  webFetch,
  webSearch,
});

it('推荐顺序随机且保留全部候选', () => {
  expect(order.map(({ id }) => id)).toHaveLength(29);
  expect(new Set(order.map(({ id }) => id)).size).toBe(29);
  const reversed = randomSuggestionOrder(() => 0);
  expect(reversed.map(({ id }) => id)).toEqual(order.map(({ id }) => id));
});

it('优先列出已连接连接器、可用技能，再列能力和通用建议', () => {
  expect(
    pickChatSuggestions(order, availability(['gmail', 'slack'], { webFetch: true })).map(
      ({ id }) => id,
    ),
  ).toEqual(['gmail', 'slack', 'web-fetch']);
  expect(
    pickChatSuggestions(order, availability(['gmail'], { webFetch: true, webSearch: true })).map(
      ({ id }) => id,
    ),
  ).toEqual(['gmail', 'web-fetch', 'web-search']);
  expect(
    pickChatSuggestions(order, availability(['gmail', 'slack', 'notion', 'github'])).map(
      ({ id }) => id,
    ),
  ).toEqual(['gmail', 'slack', 'notion']);
  expect(
    pickChatSuggestions(order, availability([], { skills: ['deploy-site', 'schedule'] })).map(
      ({ id }) => id,
    ),
  ).toEqual(['skill-website', 'skill-personal-site', 'skill-schedule']);
  expect(pickChatSuggestions(order, availability([])).map(({ id }) => id)).toEqual([
    'starter-plan-project',
    'starter-review-changes',
    'starter-write-docs',
  ]);
});

it('组间权重微弱递减，连接器不会独占推荐位', () => {
  expect(randomSuggestionOrder(() => 0.5).map(({ group }) => group)).toEqual([
    ...Array(13).fill('connector'),
    ...Array(7).fill('skill'),
    ...Array(2).fill('capability'),
    ...Array(7).fill('starter'),
  ]);
  let index = 0;
  const boosted = randomSuggestionOrder(() => {
    const current = index++;
    return current === 20 ? 0.999 : 0.001;
  });
  expect(boosted[0]?.id).toBe('web-fetch');
  const picked = pickChatSuggestions(
    boosted,
    availability(['gmail', 'slack', 'notion', 'github'], { webFetch: true }),
  );
  expect(picked.some(({ group }) => group !== 'connector')).toBe(true);
});

it('新连接器、技能和通用建议都在候选中', () => {
  const ids = new Set(order.map(({ id }) => id));
  for (const id of ['googledocs', 'googlesheets', 'linear', 'jira', 'discord', 'figma']) {
    expect(ids.has(id)).toBe(true);
  }
  for (const id of [
    'gmail',
    'outlook',
    'googlecalendar',
    'googledrive',
    'slack',
    'notion',
    'github',
  ]) {
    expect(ids.has(id)).toBe(true);
  }
  for (const id of [
    'skill-website',
    'skill-personal-site',
    'skill-schedule',
    'skill-docx',
    'skill-xlsx',
    'skill-pptx',
    'skill-document-reading',
    'starter-organize-library',
  ]) {
    expect(ids.has(id)).toBe(true);
  }
});
