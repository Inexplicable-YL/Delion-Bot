// @vitest-environment jsdom
import {
  defaultSendShortcuts,
  useSendShortcuts,
} from '../../../../../src/modules/chat/view/composer/send-shortcuts';
import { act, createRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { cursorCharLeft, deleteCharBackward, undo, redo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  ComposerEditor,
  type ComposerEditorHandle,
} from '../../../../../src/modules/chat/view/composer/ComposerEditor';
import {
  CHAT_TOKEN_CHARACTER,
  type ChatToken,
  type ChatTokenPosition,
} from '../../../../../src/core/protocol/chat-input';
import type { ConnectorApp } from '../../../../../src/modules/connectors/view';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const gmail: ConnectorApp = { slug: 'gmail', name: 'Gmail', logo: 'data:image/png;base64,' };

const handle = createRef<ComposerEditorHandle>();

function Harness({
  initial,
  initialTokens = [],
  onChange,
  onSend = () => {},
}: {
  initial: string;
  onSend?: (key: 'Enter' | 'Ctrl+Enter') => void;
  initialTokens?: ChatTokenPosition[];
  onChange: (text: string, tokens: ChatTokenPosition[]) => void;
}) {
  const [value, setValue] = useState(initial);
  const [tokens, setTokens] = useState(initialTokens);
  return (
    <ComposerEditor
      tokens={tokens}
      sessionCommands
      handleRef={handle}
      menu={{ onKey: () => false }}
      onCaret={() => {}}
      onChange={(text, tokens) => {
        setValue(text);
        setTokens(tokens);
        onChange(text, tokens);
      }}
      onFiles={() => {}}
      onSend={onSend}
      placeholderText=""
      referenceOptions={[
        { key: 'src/app.ts', title: 'src/app.ts' },
        { key: 'D:/项目/学习 资料/', title: 'D:/项目/学习 资料/' },
        { key: 'session-1', title: '上周讨论', session: true },
      ]}
      value={value}
    />
  );
}

async function renderEditor(value: string, onChange = vi.fn(), tokens: ChatTokenPosition[] = []) {
  await act(async () =>
    root.render(<Harness initial={value} initialTokens={tokens} onChange={onChange} />),
  );
  return EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
}

it.each(['Enter', 'Ctrl+Enter'] as const)('以 %s 发送时区分主发送、备用发送与换行', (sendKey) => {
  useSendShortcuts.setState({ sendKey });
  try {
    const onSend = vi.fn();
    act(() => root.render(<Harness initial="消息" onChange={vi.fn()} onSend={onSend} />));
    const editor = host.querySelector<HTMLElement>('[aria-label="发送给助手"]')!;
    const keys =
      sendKey === 'Enter'
        ? [{}, { ctrlKey: true }, { shiftKey: true }]
        : [{}, { ctrlKey: true }, { ctrlKey: true, shiftKey: true }];
    for (const modifiers of keys) {
      act(() => {
        editor.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            bubbles: true,
            cancelable: true,
            ...modifiers,
          }),
        );
      });
    }
    expect(onSend.mock.calls).toEqual([['Enter'], ['Ctrl+Enter']]);
    expect(EditorView.findFromDOM(editor)?.state.doc.lines).toBe(2);
  } finally {
    useSendShortcuts.setState(defaultSendShortcuts);
  }
});

it('输入英文命令后将名称换成中文并保留参数和光标位置', async () => {
  const onChange = vi.fn();
  const view = await renderEditor('', onChange);
  const input = '/autocompact 300k';
  act(() =>
    view.dispatch({
      changes: { from: 0, insert: input },
      selection: { anchor: input.length },
      userEvent: 'input.paste',
    }),
  );
  expect(onChange).toHaveBeenLastCalledWith('/自动压缩 300k', []);
  expect(view.state.selection.main.head).toBe('/自动压缩 300k'.length);
});

it.each([
  ['src/app.ts', 'app.ts'],
  ['D:/项目/学习 资料/', '学习 资料'],
  ['上周讨论', '上周讨论'],
])('光标跳过整枚 @ 引用，退格或撤销时整体处理 (%s)', async (path, label) => {
  const onChange = vi.fn();
  const text = `看 @${path}`;
  const view = await renderEditor(text, onChange);
  expect(host.querySelector('[role="img"]')?.textContent).toBe(label);
  act(() => {
    view.dispatch({ selection: { anchor: text.length } });
    cursorCharLeft(view);
  });
  expect(view.state.selection.main.head).toBe('看 '.length);
  act(() => {
    view.dispatch({ selection: { anchor: text.length } });
    deleteCharBackward(view);
  });
  expect(onChange).toHaveBeenLastCalledWith('看 ', []);
  act(() => {
    undo(view);
  });
  expect(onChange).toHaveBeenLastCalledWith(text, []);
});

it.each<ChatToken>([
  { kind: 'connector', provider: 'composio', ...gmail },
  { kind: 'skill', name: 'pdf', origin: 'builtin' },
])('原生 token 支持删除和撤销，且保留元数据 ($kind)', async (token) => {
  const onChange = vi.fn();
  const text = `看 ${CHAT_TOKEN_CHARACTER}`;
  const tokens = [{ at: 2, token }];
  const view = await renderEditor(text, onChange, tokens);
  expect(host.querySelectorAll('[role="img"]')).toHaveLength(1);
  act(() => {
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    deleteCharBackward(view);
  });
  expect(view.state.doc.toString()).toBe('看 ');
  expect(onChange).toHaveBeenLastCalledWith('看 ', []);
  act(() => {
    undo(view);
  });
  expect(onChange).toHaveBeenLastCalledWith(text, tokens);
  expect(host.querySelectorAll('[role="img"]')).toHaveLength(1);
  act(() => {
    redo(view);
  });
  expect(onChange).toHaveBeenLastCalledWith('看 ', []);
});

it('插入 token 后修改前文会同步位置，普通提示词不创建 token', async () => {
  const onChange = vi.fn();
  const view = await renderEditor('', onChange);
  const token: ChatToken = { kind: 'connector', provider: 'composio', ...gmail };
  act(() => {
    handle.current!.replaceWithToken(0, 0, token);
  });
  expect(onChange).toHaveBeenLastCalledWith(`${CHAT_TOKEN_CHARACTER} `, [{ at: 0, token }]);
  act(() => {
    view.dispatch({ changes: { from: 0, insert: '请使用 pdf 技能。' } });
  });
  expect(host.querySelectorAll('[role="img"]')).toHaveLength(1);
  expect(onChange.mock.lastCall?.[1]).toEqual([{ at: '请使用 pdf 技能。'.length, token }]);
  expect(host.querySelector('[aria-label="Gmail 连接器"] img')?.getAttribute('src')).toBe(
    gmail.logo,
  );
});

it('用 token 替换斜杠查询，撤销一次恢复原文', async () => {
  const text = '查看 /gm';
  const onChange = vi.fn();
  const view = await renderEditor(text, onChange);
  const token: ChatToken = { kind: 'connector', provider: 'composio', ...gmail };
  act(() => handle.current!.replaceWithToken(3, text.length, token));
  expect(onChange).toHaveBeenLastCalledWith(`查看 ${CHAT_TOKEN_CHARACTER} `, [{ at: 3, token }]);
  act(() => {
    undo(view);
  });
  expect(onChange).toHaveBeenLastCalledWith(text, []);
});

it('剪切与粘贴保留原生 token，外部剪贴板只接收名称', async () => {
  const onChange = vi.fn();
  const token: ChatToken = { kind: 'connector', provider: 'pipedream', ...gmail };
  const positions = [{ at: 0, token }];
  const view = await renderEditor(CHAT_TOKEN_CHARACTER, onChange, positions);
  const values = new Map<string, string>();
  const clipboard = {
    items: [],
    getData: (type: string) => values.get(type) ?? '',
    setData: (type: string, value: string) => values.set(type, value),
  };
  const dispatch = (type: 'cut' | 'paste') => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: clipboard });
    view.contentDOM.dispatchEvent(event);
  };
  act(() => {
    view.dispatch({ selection: { anchor: 0, head: 1 } });
    dispatch('cut');
  });
  expect(onChange).toHaveBeenLastCalledWith('', []);
  expect(values.get('text/plain')).toBe(gmail.name);
  act(() => {
    dispatch('paste');
  });
  expect(onChange).toHaveBeenLastCalledWith(CHAT_TOKEN_CHARACTER, positions);
  expect(host.querySelector('[aria-label="Gmail 连接器"] img')?.getAttribute('src')).toBe(
    gmail.logo,
  );
});

it('输入的网页链接显示为带图标的引用，且可以逐字删除', async () => {
  const view = await renderEditor('打开 https://example.com/a，然后');
  expect(view.contentDOM.textContent).toBe('打开 https://example.com/a，然后');
  expect(view.contentDOM.querySelectorAll('svg')).toHaveLength(1);
  act(() => {
    view.dispatch({ selection: { anchor: '打开 https://example.com/a'.length } });
    deleteCharBackward(view);
  });
  expect(view.state.doc.toString()).toBe('打开 https://example.com/，然后');
});

it('Markdown 链接只显示文本，代码里的网址不显示为链接', async () => {
  const view = await renderEditor('[文档](https://x.com) `https://y.com`');
  expect(view.contentDOM.textContent).toBe('文档 `https://y.com`');
  expect(view.contentDOM.querySelectorAll('svg')).toHaveLength(1);
});

const menuButton = (label: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === label,
  )!;

async function openLinkMenu(view: EditorView, pos: number) {
  act(() => view.dispatch({ selection: { anchor: pos } }));
  await act(async () =>
    view
      .domAtPos(pos)
      .node.parentElement!.dispatchEvent(new MouseEvent('click', { bubbles: true })),
  );
}

async function submitField(label: string, value: string) {
  const field = document.body.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => field.form!.requestSubmit());
}

it('单击链接弹出操作条，可以打开链接', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const view = await renderEditor('看 https://example.com/a 吧');
  await openLinkMenu(view, 5);
  await act(async () => menuButton('打开链接').click());
  expect(open).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noreferrer');
  expect(document.body.textContent).not.toContain('编辑文本');
});

it('编辑文本把网址变成带文本的链接，编辑链接只替换地址', async () => {
  const view = await renderEditor('看 https://example.com/a 吧');
  await openLinkMenu(view, 5);
  await act(async () => menuButton('编辑文本').click());
  await submitField('链接文本', '示例');
  expect(view.state.doc.toString()).toBe('看 [示例](https://example.com/a) 吧');

  await openLinkMenu(view, 4);
  await act(async () => menuButton('编辑链接').click());
  await submitField('链接地址', 'https://example.com/b');
  expect(view.state.doc.toString()).toBe('看 [示例](https://example.com/b) 吧');
});
