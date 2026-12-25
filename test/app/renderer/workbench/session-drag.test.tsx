// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SessionRow } from '../../../../src/app/renderer/navigation/SessionRow';
import { useNavigationStore } from '../../../../src/app/renderer/navigation/view';
import { useSessions } from '../../../../src/modules/chat/view';
import { TabGroup } from '../../../../src/app/renderer/workbench/TabGroup';
import {
  createDefaultLayout,
  findGroup,
} from '../../../../src/app/renderer/workbench/layout-schema';
import {
  saveWorkbenchLayout,
  useWorkbenchLayout,
} from '../../../../src/app/renderer/workbench/layout-store';

vi.hoisted(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

vi.mock('../../../../src/app/renderer/workbench/registry', () => ({
  kindOf: () => 'chat',
  registry: { chat: { component: () => null, icon: () => null } },
  titleOf: (tab: string) => tab,
}));

let host: HTMLDivElement;
let root: Root;

function Fixture({ archived }: { archived: boolean }) {
  const group = useWorkbenchLayout((state) => findGroup(state.root, 'primary'))!;
  return (
    <>
      <SessionRow
        onMove={() => {}}
        onOpen={() => {}}
        projectId="current-project"
        session={{ id: 'sidebar', title: '侧栏会话', updatedAt: '', createdAt: '', archived }}
      />
      <TabGroup group={group} />
    </>
  );
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Element.prototype.scrollIntoView = () => {};
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  useNavigationStore.setState({ restoreRequest: null });
  useWorkbenchLayout.setState({
    ...createDefaultLayout(),
    owner: { kind: 'project', id: 'current-project' },
    ready: true,
  });
  const sidebar = { id: 'sidebar', title: '侧栏会话', updatedAt: '', createdAt: '', pinned: false };
  useSessions.setState({ lists: { 'current-project': [sidebar] } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  await saveWorkbenchLayout();
  host.remove();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

async function render(archived = false) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Fixture archived={archived} />
      </QueryClientProvider>,
    ),
  );
}

function dragEvents() {
  const payload = new Map<string, string>();
  const transfer = {
    get types() {
      return [...payload.keys()];
    },
    getData: (type: string) => payload.get(type) ?? '',
    setData: (type: string, value: string) => payload.set(type, value),
  };
  return (element: Element, name: string, clientX = 0) => {
    const event = new MouseEvent(name, { clientX, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: transfer });
    element.dispatchEvent(event);
    return event;
  };
}

async function dragTo(target: Element, accepted = true) {
  const dispatch = dragEvents();
  await act(async () => {
    dispatch(host.querySelector('[draggable]')!, 'dragstart');
    expect(dispatch(target, 'dragover').defaultPrevented).toBe(accepted);
    dispatch(target, 'drop');
  });
}

const group = () => findGroup(useWorkbenchLayout.getState().root, 'primary')!;

it('侧栏会话可落在当前工作台的指定标签位，重复拖入会聚焦已有标签', async () => {
  for (const tab of ['chat:existing', 'chat:last'] as const)
    useWorkbenchLayout.getState().openTab(tab);
  await render();
  const target = host.querySelector('[data-tab="chat:last"]')!;
  await dragTo(target);
  expect(group().tabs).toEqual(['chat:existing', 'chat:sidebar', 'chat:last']);
  expect(group().active).toBe('chat:sidebar');
  await dragTo(target);
  expect(group().tabs).toEqual(['chat:existing', 'chat:sidebar', 'chat:last']);
});

it('会话页的标签栏不接收侧栏会话，其他项目的会话也不进当前项目', async () => {
  useWorkbenchLayout.getState().openTab('chat:last');
  useWorkbenchLayout.setState({
    owner: { kind: 'session', id: '00000000-0000-4000-8000-000000000001' },
  });
  await render();
  await dragTo(host.querySelector('[data-tab="chat:last"]')!, false);
  expect(group().tabs).toEqual(['chat:last']);

  useWorkbenchLayout.setState({ owner: { kind: 'project', id: 'current-project' } });
  useSessions.setState({ lists: { 'current-project': [] } });
  await render();
  await dragTo(host.querySelector('[data-tab="chat:last"]')!);
  expect(group().tabs).toEqual(['chat:last']);
});

it('空工作组可接收首个会话，归档会话先请求恢复', async () => {
  await render(true);
  expect(host.querySelector('section [data-prompt-menu-boundary]')!.textContent).toBe('');
  const target = host.querySelector('section [data-prompt-menu-boundary]')!;
  await dragTo(target);
  expect(useNavigationStore.getState().restoreRequest).toMatchObject({
    title: '侧栏会话',
  });
  expect(group().tabs).toEqual([]);

  await render();
  await dragTo(host.querySelector('section [data-prompt-menu-boundary]')!);
  expect(group().tabs).toEqual(['chat:sidebar']);
});

async function tabDrag() {
  for (const tab of ['chat:a', 'chat:b', 'chat:c'] as const)
    useWorkbenchLayout.getState().openTab(tab);
  await render();
  const tabs = [...host.querySelectorAll<HTMLElement>('[data-tab]')];
  const [a, b, c] = tabs;
  for (const [index, tab] of tabs.entries()) {
    const left = [0, 104, 308][index]!;
    const width = index === 1 ? 200 : 100;
    Object.defineProperties(tab, { offsetLeft: { value: left }, offsetWidth: { value: width } });
    tab.getBoundingClientRect = () => new DOMRect(left, 0, width, 32);
  }
  const dispatch = dragEvents();
  const drag = (element: Element, name: string, x: number) =>
    act(async () => {
      dispatch(element, name, x);
    });
  return { a: a!, b: b!, c: c!, drag };
}

it('同组向右拖到第二个标签后半段只换一位，保留当前页面', async () => {
  const { a, b, drag } = await tabDrag();
  await drag(a, 'dragstart', 50);
  await drag(b, 'dragover', 225);
  await drag(b, 'drop', 225);
  expect(group().tabs).toEqual(['chat:b', 'chat:a', 'chat:c']);
  expect(group().active).toBe('chat:c');
});

it('同组向左拖动时跨过的标签先让位，取消后恢复原顺序', async () => {
  const { a, b, c, drag } = await tabDrag();
  await drag(c, 'dragstart', 370);
  await drag(a, 'dragover', 20);
  expect(a.style.transform).toBe('translateX(104px)');
  expect(b.style.transform).toBe(a.style.transform);
  expect(group().tabs).toEqual(['chat:a', 'chat:b', 'chat:c']);
  await drag(c, 'dragend', 20);
  expect(a.style.transform).toBe('');
  expect(b.style.transform).toBe('');
  expect(group().tabs).toEqual(['chat:a', 'chat:b', 'chat:c']);
});

it('拖动经过固定标签时预览和落点都停在固定区外', async () => {
  const { a, b, c, drag } = await tabDrag();
  await act(async () => useWorkbenchLayout.getState().togglePin('chat:a', 'primary'));
  await drag(c, 'dragstart', 370);
  await drag(a, 'dragover', 20);
  expect(a.style.transform).toBe('');
  expect(b.style.transform).toBe('translateX(104px)');
  await drag(a, 'drop', 20);
  expect(group().tabs).toEqual(['chat:a', 'chat:c', 'chat:b']);
  expect(group().pinned).toEqual(['chat:a']);
});
