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

export function duplicateProjectNames(projects: HookScopeProps['projects']) {
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const { name } of projects.values()) {
    if (names.has(name)) duplicates.add(name);
    names.add(name);
  }
  return duplicates;
}

export function ProjectMenu({
  projects,
  value,
  change,
  allowAll = false,
  collisionBoundary,
}: {
  projects: ReadonlyMap<string, WorkspaceEntry>;
  value?: string;
  change: (projectId: string | undefined) => void;
  allowAll?: boolean;
  collisionBoundary?: HTMLElement | null;
}) {
  const duplicates = duplicateProjectNames(projects);
  return (
    <DropdownMenuContent align="start" className="w-64" collisionBoundary={collisionBoundary}>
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

export function HookScopePicker({ projects, scope, projectId, changeScope }: HookScopeProps) {
  const project = projectId ? projects.get(projectId) : undefined;
  return (
    <SegmentedControl
      aria-label={label('scope')}
      options={hookScopes}
      labels={{
        global: label('global'),
        chat: label('chat'),
        project: project?.name ?? label('project'),
      }}
      menus={{
        project: (
          <ProjectMenu
            projects={projects}
            value={scope === 'project' ? (projectId ?? '') : undefined}
            allowAll
            change={(id) => changeScope('project', id)}
          />
        ),
      }}
      value={scope}
      onChange={changeScope}
    />
  );
}
