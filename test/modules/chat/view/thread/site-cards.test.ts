import { expect, it } from 'vitest';
import { siteCardPlacements } from '../../../../../src/modules/chat/view/thread/site-cards';

const siteId = '2ffc9c88-01cf-41bb-a7bc-e500029cd8c0';
const entry = '/work/dist/index.html';
const url = 'https://demo.example';
const link = `[Demo](${url})`;
const step = (mode: 'created' | 'updated') => ({
  id: 'deploy',
  name: 'site_deploy',
  input: {},
  output: {
    text: '{}',
    details: { siteDeployments: [{ siteId, mode, entry, urls: [url] }] },
  },
});

it('does not accept an unregistered site from arbitrary tool output', () => {
  const created = step('created');
  expect(
    siteCardPlacements(
      link,
      [
        { ...created, name: 'read' },
        { ...created, output: { ...created.output, isError: true } },
        { ...created, name: 'run_code', output: { text: JSON.stringify(created.output.details) } },
      ],
      false,
    ),
  ).toEqual([]);
});

it('recognizes registered domains in later replies without a tool call', () => {
  const target = { siteId, entry };
  const sites = new Map([
    ['demo.example', target],
    ['preview.example', target],
    ['custom.example', target],
  ]);
  for (const text of [
    link,
    'https://preview.example/?eo_token=test#section',
    '**http://CUSTOM.example/page**',
    'custom.example',
  ]) {
    expect(siteCardPlacements(text, [], false, sites)).toEqual([
      { siteId, entry, from: 0, to: text.length },
    ]);
  }
  expect(siteCardPlacements('https://custom.example.other.test', [], false, sites)).toEqual([]);
  expect(siteCardPlacements(link, [step('created')], false, sites)).toHaveLength(1);
});

it('shows one card for deployment aliases before the site registry refreshes', () => {
  const created = step('created');
  const alias = 'https://custom.example';
  created.output.details.siteDeployments[0]!.urls.push(alias);
  const text = `${link}\n\nDetails\n\n${alias}`;
  const placements = siteCardPlacements(text, [created], false);
  expect(placements.map(({ from, to }) => text.slice(from, to))).toEqual([link, alias]);
  expect(placements.filter((card) => !card.duplicate)).toHaveLength(1);
});

it('places the card at the standalone link and appends a missing creation once when finished', () => {
  const created = step('created');
  const text = `Intro\n\n${link}\n\nDetails`;
  expect(siteCardPlacements(text, [created], false)).toEqual([
    { siteId, entry, from: 7, to: 7 + link.length },
  ]);
  expect(siteCardPlacements('Done', [created], true)).toEqual([]);
  expect(
    siteCardPlacements('Done', [{ ...created, name: 'run_code' }, step('updated')], false),
  ).toEqual([{ siteId, entry, from: 4, to: 4 }]);
});

it('lets the model omit update cards and keeps links in code and prose ordinary', () => {
  const updated = step('updated');
  const text = `See ${link}\n\n~~~\n${link}\n~~~\n\n[Other](https://other.example)`;
  expect(siteCardPlacements(text, [updated], false)).toEqual([]);
  expect(siteCardPlacements(link, [updated], false)).toEqual([
    { siteId, entry, from: 0, to: link.length },
  ]);
});
