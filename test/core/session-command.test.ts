import { expect, it } from 'vitest';
import { parseSessionCommand } from '../../src/core/protocol/agent';

it('recognizes session commands and keeps multiline arguments', () => {
  expect(parseSessionCommand('/compact')).toEqual({ name: 'compact', args: '' });
  expect(parseSessionCommand('/autocompact 300k')).toEqual({ name: 'autocompact', args: '300k' });
  expect(parseSessionCommand('  /compact 保留结论\n以及待办  ')).toEqual({
    name: 'compact',
    args: '保留结论\n以及待办',
  });
  expect(parseSessionCommand('/name\t课程周报')).toEqual({ name: 'name', args: '课程周报' });
  expect(parseSessionCommand('/compactor')).toBeNull();
  expect(parseSessionCommand('/Compact')).toBeNull();
  expect(parseSessionCommand('请 /compact')).toBeNull();
  expect(parseSessionCommand('/skill:review')).toBeNull();
});

it('maps Chinese command names and choices to the existing session actions', () => {
  for (const [label, name] of [
    ['新建会话', 'new'],
    ['创建对话分支', 'fork'],
    ['连接器管理', 'connector'],
    ['目标', 'goal'],
  ]) {
    expect(parseSessionCommand(`/${label}`)).toEqual({ name, args: '' });
    expect(parseSessionCommand(`/${name}`)).toEqual({ name, args: '' });
  }
  expect(parseSessionCommand('/plan 关闭')).toEqual({ name: 'plan', args: 'off' });
  expect(parseSessionCommand('/目标 继续')).toEqual({ name: 'goal', args: 'resume' });
  expect(parseSessionCommand('/目标 继续整理文件')).toEqual({ name: 'goal', args: '继续整理文件' });
  expect(parseSessionCommand('/自动压缩 默认')).toEqual({ name: 'autocompact', args: 'auto' });
  expect(parseSessionCommand('/代码审查')).toEqual({ name: 'review', args: '' });
  expect(parseSessionCommand('/review feature main')).toEqual({
    name: 'review',
    args: 'feature main',
  });
  expect(parseSessionCommand('/旁问 这个函数做什么？')).toEqual({
    name: 'btw',
    args: '这个函数做什么？',
  });
  expect(parseSessionCommand('计划 明天的工作')).toBeNull();
  expect(parseSessionCommand('plan tomorrow’s work')).toBeNull();
});
