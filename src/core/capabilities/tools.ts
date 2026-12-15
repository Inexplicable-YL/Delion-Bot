import { z } from 'zod';
import type { AgentCapabilityView } from '../protocol/capabilities';
import { hostPorts } from '../ports';

const KEY = 'tools-disabled';
const DEFAULT_DISABLED = ['web_search', 'save_run_code_script'];

const tools: Omit<AgentCapabilityView, 'enabled'>[] = [
  {
    name: 'read',
    label: '读取文件',
    description: '读取文件与图片',
    domain: 'core',
    domainLabel: '基础',
  },
  {
    name: 'write',
    label: '写入文件',
    description: '创建或覆盖文件',
    domain: 'core',
    domainLabel: '基础',
  },
  {
    name: 'edit',
    label: '编辑文件',
    description: '精确替换文件中的文本',
    domain: 'core',
    domainLabel: '基础',
  },
  {
    name: 'sandbox_command',
    label: '执行命令',
    description: '按当前会话权限执行命令',
    domain: 'core',
    domainLabel: '基础',
  },
  {
    name: 'run_code',
    label: '启用程序化调用',
    description: '让 Agent 用一段程序调用多个工具，只返回筛选结果。新会话或下次上下文压缩后生效',
    domain: 'ptc',
    domainLabel: '程序化工具调用（PTC）',
  },
  {
    name: 'save_run_code_script',
    label: '保存与复用脚本',
    description: '跨会话复用项目或个人脚本，运行时遵循当前会话权限',
    domain: 'ptc',
    domainLabel: '程序化工具调用（PTC）',
  },
  {
    name: 'grep',
    label: '搜索内容',
    description: '按内容搜索文件（ripgrep）',
    domain: 'search',
    domainLabel: '搜索',
  },
  {
    name: 'find',
    label: '查找文件',
    description: '按文件名模式查找文件',
    domain: 'search',
    domainLabel: '搜索',
  },
  {
    name: 'ls',
    label: '列出目录',
    description: '列出目录内容',
    domain: 'search',
    domainLabel: '搜索',
  },
  {
    name: 'web_search',
    label: '联网搜索',
    description: '联网搜索（需配置搜索服务，在聊天输入框左下角选择）',
    domain: 'web',
    domainLabel: '网络',
  },
  {
    name: 'web_fetch',
    label: '读取网页',
    description: '读取网页；PDF 直链交给文档读取 Skill（需安装组件）',
    domain: 'web',
    domainLabel: '网络',
  },
  {
    name: 'tool_search',
    label: '按需加载连接器工具',
    description: '连接器工具较多时只提供搜索与调用入口，按需取用工具说明以节省上下文',
    domain: 'connector',
    domainLabel: '连接器',
  },
  {
    name: 'task',
    label: '派发子 Agent',
    description: '派出上下文独立的子 Agent 并行处理子任务，可在后台运行',
    domain: 'subagent',
    domainLabel: '子 Agent',
  },
].map((tool) =>
  ['read', 'write', 'edit', 'sandbox_command'].includes(tool.name)
    ? { ...tool, lockedReason: 'Agent 最小工具集，不可关闭' }
    : tool,
);

export function readDisabledTools(): Set<string> {
  const row = hostPorts()
    .database()
    .prepare('SELECT value FROM workspace_settings WHERE key=?')
    .get(KEY) as { value: string } | undefined;
  const parsed = z.array(z.string()).safeParse(row ? JSON.parse(row.value) : DEFAULT_DISABLED);
  const names = new Set(tools.filter((tool) => !tool.lockedReason).map((tool) => tool.name));
  return new Set((parsed.success ? parsed.data : []).filter((name) => names.has(name)));
}

function writeDisabledTools(names: Set<string>) {
  hostPorts()
    .database()
    .prepare('INSERT OR REPLACE INTO workspace_settings VALUES (?, ?)')
    .run(KEY, JSON.stringify([...names]));
}

export function listBuiltinCapabilities(): AgentCapabilityView[] {
  const disabled = readDisabledTools();
  return tools
    .filter((tool) => tool.name !== 'save_run_code_script' || !disabled.has('run_code'))
    .map((tool) => ({ ...tool, enabled: !disabled.has(tool.name) }));
}

export function setBuiltinCapabilities(names: string[], enabled: boolean): AgentCapabilityView[] {
  const disabled = readDisabledTools();
  if (disabled.has('run_code') && names.includes('save_run_code_script'))
    throw new Error('请先开启程序化工具调用');
  for (const name of names) {
    const tool = tools.find((item) => item.name === name);
    if (!tool) throw new Error(`能力不存在：${name}`);
    if (tool.lockedReason) continue;
    if (enabled) disabled.delete(name);
    else disabled.add(name);
  }
  writeDisabledTools(disabled);
  return listBuiltinCapabilities();
}

export function domainTools(domain: string): string[] {
  return tools
    .filter((tool) => tool.domain === domain && tool.name !== 'save_run_code_script')
    .map((tool) => tool.name);
}
