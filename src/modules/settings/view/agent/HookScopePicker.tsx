import { FolderIcon } from '@heroicons/react/24/outline';
import { t } from '../../../../core/protocol/i18n';
import { hookScopes, type HookRule } from '../../../../core/protocol/hook-preferences';
import type { WorkspaceEntry } from '../../../workspace/contract';
import { SegmentedControl } from '../../../../ui/SegmentedControl';
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from '../../../../ui/DropdownMenu';

const label = (key: string) => t('settings.hook_' + key);

export function ProjectMenu({
  projects,
  value,
  change,
  allowAll = false,
}: {
  projects: ReadonlyMap<string, WorkspaceEntry>;
  value?: string;
  change: (projectId: string | undefined) => void;
  allowAll?: boolean;
}) {
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const { name } of projects.values()) {
    if (names.has(name)) duplicates.add(name);
    names.add(name);
  }
  return (
    <DropdownMenuContent align="start" className="w-64">
      <DropdownMenuRadioGroup value={value} onValueChange={(id) => change(id || undefined)}>
        {allowAll && (
          <>
            <DropdownMenuRadioItem value="">{label('all_projects')}</DropdownMenuRadioItem>
            {projects.size > 0 && <DropdownMenuSeparator />}
          </>
        )}
        {Array.from(projects.values(), (entry) => (
          <DropdownMenuRadioItem
            key={entry.id}
            value={entry.id}
            textValue={entry.name}
            title={entry.path}
            className="py-2"
          >
            <FolderIcon aria-hidden />
            <span className="grid min-w-0 gap-0.5">
              <span className="truncate">{entry.name}</span>
              {duplicates.has(entry.name) && entry.path && (
                <span className="break-all text-ui-subhead text-ink-2">{entry.path}</span>
              )}
            </span>
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      {!projects.size && <DropdownMenuItem disabled>{label('no_projects')}</DropdownMenuItem>}
    </DropdownMenuContent>
  );
}

export interface HookScopeProps {
  projects: ReadonlyMap<string, WorkspaceEntry>;
  scope: HookRule['scope'];
  projectId?: string;
  changeScope: (scope: HookRule['scope'], projectId?: string) => void;
}

export function HookScopePicker({
  projects,
  scope,
  projectId,
  changeScope,
  transfer,
}: HookScopeProps & {
  transfer?: { mode: 'import' | 'export'; selected: boolean; select: () => void };
}) {
  const importing = transfer?.mode === 'import';
  const projectSelected = !transfer?.selected && scope === 'project';
  const project = projectSelected && projectId ? projects.get(projectId) : undefined;
  const projectLabel =
    projectSelected && transfer
      ? label(importing ? 'pick_project' : 'all_projects')
      : label('project');
  return (
    <SegmentedControl
      aria-label={transfer ? label(importing ? 'import_to' : 'export_from') : label('scope')}
      options={transfer ? ([...hookScopes, 'all'] as const) : hookScopes}
      labels={{
        global: label('global'),
        chat: label('chat'),
        project: project?.name ?? projectLabel,
        all: label(importing ? 'original_scope' : 'all_scopes'),
      }}
      menus={{
        project: (
          <ProjectMenu
            projects={projects}
            value={projectSelected ? (projectId ?? (importing ? undefined : '')) : undefined}
            allowAll={!importing}
            change={(id) => changeScope('project', id)}
          />
        ),
      }}
      value={transfer?.selected ? 'all' : scope}
      onChange={(next) => (next === 'all' ? transfer?.select() : changeScope(next))}
    />
  );
}
