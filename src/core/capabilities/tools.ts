import { t as i18nT } from '../protocol/i18n';
import { z } from 'zod';
import type { AgentCapabilityView } from '../protocol/capabilities';
import { hostPorts } from '../ports';

const KEY = 'tools-disabled';
const DEFAULT_DISABLED = ['web_search', 'save_run_code_script'];

const tools: Omit<AgentCapabilityView, 'enabled'>[] = [
  {
    name: 'read',
    label: 'core.read_file',
    description: 'core.read_files_and_images',
    domain: 'core',
    domainLabel: 'core.basics',
  },
  {
    name: 'write',
    label: 'core.write_file',
    description: 'core.create_or_overwrite_files',
    domain: 'core',
    domainLabel: 'core.basics',
  },
  {
    name: 'edit',
    label: 'core.edit_file',
    description: 'core.exactly_replace_text_in',
    domain: 'core',
    domainLabel: 'core.basics',
  },
  {
    name: 'command',
    label: 'core.execute_command',
    description: 'core.execute_commands_according_to',
    domain: 'core',
    domainLabel: 'core.basics',
  },
  {
    name: 'run_code',
    label: 'core.enable_programmatic_calls',
    description: 'core.call_tools_through_code',
    domain: 'ptc',
    domainLabel: 'core.programmed_tool_call_ptc',
  },
  {
    name: 'save_run_code_script',
    label: 'core.save_and_reuse_scripts',
    description: 'core.reuse_projects_or_personal',
    domain: 'ptc',
    domainLabel: 'core.programmed_tool_call_ptc',
  },
  {
    name: 'grep',
    label: 'core.search_content',
    description: 'core.search_files_by_content',
    domain: 'search',
    domainLabel: 'core.search',
  },
  {
    name: 'find',
    label: 'core.find_files',
    description: 'core.find_files_by_filename',
    domain: 'search',
    domainLabel: 'core.search',
  },
  {
    name: 'ls',
    label: 'core.list_directory',
    description: 'core.list_directory_contents',
    domain: 'search',
    domainLabel: 'core.search',
  },
  {
    name: 'web_search',
    label: 'core.internet_search',
    description: 'core.internet_search_needs_to',
    domain: 'web',
    domainLabel: 'core.network',
  },
  {
    name: 'web_fetch',
    label: 'core.read_web_pages',
    description: 'core.read_the_web_page',
    domain: 'web',
    domainLabel: 'core.network',
  },
  {
    name: 'tool_search',
    label: 'core.load_connector_tools_on',
    description: 'core.when_there_are_many',
    domain: 'connector',
    domainLabel: 'core.connector',
  },
  {
    name: 'task',
    label: 'core.dispatch_sub_agent',
    description: 'core.dispatching_context_independent_sub',
    domain: 'subagent',
    domainLabel: 'core.sub_agent',
  },
].map((tool) =>
  ['read', 'write', 'edit', 'command'].includes(tool.name)
    ? {
        ...tool,
        lockedReason: i18nT('core.agent_minimal_tool_set'),
      }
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
  return tools.map((tool) => ({ ...tool, enabled: !disabled.has(tool.name) }));
}

export function setBuiltinCapabilities(names: string[], enabled: boolean): AgentCapabilityView[] {
  const disabled = readDisabledTools();
  if (disabled.has('run_code') && names.includes('save_run_code_script'))
    throw new Error(i18nT('core.please_enable_programmatic_tool'));
  for (const name of names) {
    const tool = tools.find((item) => item.name === name);
    if (!tool) throw new Error(i18nT('core.ability_does_not_exist', { value0: name }));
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
