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

it('only genuine deployment results can turn a link into a card', () => {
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
