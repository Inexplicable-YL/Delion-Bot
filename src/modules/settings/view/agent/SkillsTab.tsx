import { t as i18nT } from '../../../../core/protocol/i18n';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowPathIcon as RefreshCw,
  CloudArrowUpIcon as CloudUpload,
  CloudIcon as Cloud,
  DocumentTextIcon as FileText,
  FolderOpenIcon as FolderOpen,
} from '@heroicons/react/24/outline';
import type {
  RemoteSkillUpload,
  SkillOrigin,
  SkillView,
} from '../../../../core/protocol/capabilities';
import type { WorkspaceEntry } from '../../../workspace/contract';
import { Button } from '../../../../ui/Button';
import { Card } from '../../../../ui/Card';
import { Switch } from '../../../../ui/Switch';
import { SegmentedControl } from '../../../../ui/SegmentedControl';
import { useWorkspaceStore } from '../../../workspace/view';
import { showToast } from '../../../../ui/Toast';
import { cn } from '../../../../ui/cn';
import { SectionHeader } from '../../../../ui/SectionHeader';
import { SettingsGroup } from '../../../../ui/SettingsGroup';
import { ErrorText } from '../../../../ui/Alert';
import { Spinner } from '../../../../ui/Spinner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../../../../ui/Dialog';
import { capabilitiesClient } from '../client';
import { errorMessage } from '../../../../core/protocol/contract';
import { DocumentCapabilitiesSetup, DocumentTokenDialog } from '../../../document/view';
import { builtinSkillIcon, skillIconSurfaceClass } from '../../../chat/view';

const ORIGINS = ['builtin', 'user', 'project'] as const;
const ORIGIN_LABELS: Record<SkillOrigin, string> = {
  builtin: 'settings.built_in',
  user: 'settings.this_computer',
  project: 'settings.projects',
};
const FILTER_LABELS: Record<'all' | SkillOrigin, string> = {
  all: 'settings.all',
  ...ORIGIN_LABELS,
};
const ORIGIN_DESCRIPTIONS: Record<SkillOrigin, string> = {
  builtin: 'settings.skills_provided_by_nisyro',
  user: 'settings.you_put_it_yourself',
  project: 'settings.agents_skills_in_the',
};

interface SkillGroup {
  key: string;
  origin: SkillOrigin;
  title: string;
  items: SkillView[];
}

function groupSkills(skills: SkillView[]): SkillGroup[] {
  const groups: SkillGroup[] = [];
  for (const skill of skills) {
    const key = skill.group ? `${skill.origin}:${skill.group.id}` : skill.origin;
    let group = groups.find((item) => item.key === key);
    if (!group) {
      group = {
        key,
        origin: skill.origin,
        title:
          skill.group?.label ??
          (skill.origin === 'builtin'
            ? i18nT('settings.nisyro_built_in')
            : i18nT('settings.this_computer')),
        items: [],
      };
      groups.push(group);
    }
    group.items.push(skill);
  }
  return groups.sort((left, right) => ORIGINS.indexOf(left.origin) - ORIGINS.indexOf(right.origin));
}

const REMOTE_EXISTS_PREFIX = 'settings.the_remote_end_already';

const remoteProjectsOf = (entries: WorkspaceEntry[]) =>
  entries.filter(
    (entry): entry is WorkspaceEntry & { path: string } =>
      entry.kind === 'project' && !!entry.remoteId && !!entry.path,
  );

export function SkillsTab() {
  const queryClient = useQueryClient();
  const setSkills = (views: SkillView[] | undefined) =>
    queryClient.setQueryData(['capabilities', 'skills'], views);
  const list = useQuery({
    queryKey: ['capabilities', 'skills'],
    queryFn: () => capabilitiesClient.listSkills(),
    enabled: Boolean(window.nisyro),
  });
  const skills = list.data;
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<'all' | SkillOrigin>('all');
  const [viewing, setViewing] = useState<SkillView | null>(null);
  const [uploading, setUploading] = useState<SkillView | null>(null);
  const [configuringToken, setConfiguringToken] = useState(false);

  const refresh = () => void list.refetch();

  const toggle = async (skill: SkillView, next: boolean) => {
    if (!window.nisyro || busy) return;
    setBusy(true);
    const previous = skills;
    setSkills(
      (previous ?? []).map((item) => (item.id === skill.id ? { ...item, enabled: next } : item)),
    );
    try {
      setSkills(await capabilitiesClient.setSkillEnabled({ id: skill.id, enabled: next }));
    } catch (cause) {
      setSkills(previous);
      showToast({
        variant: 'error',
        title: i18nT('settings.save_failed'),
        description: errorMessage(cause),
      });
    }
    setBusy(false);
  };

  const reveal = (skill: SkillView) => {
    void capabilitiesClient.revealSkill(skill.id).catch((cause: unknown) =>
      showToast({
        variant: 'error',
        title: i18nT('settings.failed_to_open_location'),
        description: errorMessage(cause),
      }),
    );
  };

  if (!window.nisyro) {
    return (
      <div className="grid gap-10">
        <SectionHeader title={i18nT('settings.skills')} />
        <p className="text-ui-body text-ink-2">{i18nT('settings.skills_are_only_available')}</p>
      </div>
    );
  }

  const origins = ORIGINS.filter((origin) => skills?.some((skill) => skill.origin === origin));
  const visible = (skills ?? []).filter((skill) => filter === 'all' || skill.origin === filter);
  const groups = groupSkills(visible);

  return (
    <div className="grid gap-10">
      <SectionHeader
        action={
          <Button
            aria-label={i18nT('settings.refresh_skill_list')}
            onClick={refresh}
            size="icon-sm"
            variant="ghost"
          >
            <RefreshCw />
          </Button>
        }
        title={i18nT('settings.skills')}
      />
      <DocumentCapabilitiesSetup />
      {skills && skills.length > 0 && (
        <div className="flex items-center justify-between gap-4">
          <SegmentedControl
            className="in-data-wallpaper:wallpaper-panel in-data-wallpaper:shadow-hairline"
            labels={{
              all: i18nT(FILTER_LABELS.all),
              builtin: i18nT(FILTER_LABELS.builtin),
              user: i18nT(FILTER_LABELS.user),
              project: i18nT(FILTER_LABELS.project),
            }}
            onChange={setFilter}
            options={['all', ...origins]}
            value={filter}
          />
          <span className="text-ui-subhead tabular-nums text-ink-2">
            {visible.length} {i18nT('settings.item')}
          </span>
        </div>
      )}
      {skills?.length === 0 && (
        <SettingsGroup>
          <div className="grid gap-1 py-3.5">
            <span className="text-ui-headline text-ink">
              {i18nT('settings.skill_not_found_yet')}
            </span>
            <span className="text-ui-subhead text-ink-2">
              {i18nT('settings.place_the_subfolder_containing')}
            </span>
          </div>
        </SettingsGroup>
      )}
      {skills && skills.length > 0 && visible.length === 0 && (
        <SettingsGroup>
          <p className="py-3.5 text-ui-body text-ink-2">{i18nT('settings.there_are_no_skills')}</p>
        </SettingsGroup>
      )}
      {groups.map((group) => (
        <SettingsGroup
          description={i18nT(ORIGIN_DESCRIPTIONS[group.origin])}
          key={group.key}
          title={group.title}
        >
          <ul className="grid">
            {group.items.map((skill) => (
              <li
                className="flex items-center justify-between gap-4 border-b py-3 last:border-0"
                key={skill.id}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    aria-hidden="true"
                    className={cn(
                      'grid size-8 shrink-0 place-items-center rounded-card text-ui-headline uppercase',
                      skillIconSurfaceClass,
                    )}
                  >
                    {builtinSkillIcon(skill, 'size-4') ?? skill.name.charAt(0)}
                  </span>
                  <div className="grid min-w-0 gap-0.5">
                    <span className="truncate text-ui-body">{skill.name}</span>
                    <span className="truncate text-ui-subhead text-ink-2" title={skill.description}>
                      {skill.description || i18nT('settings.no_description')}
                    </span>
                    <span
                      className="truncate font-mono text-ui-subhead text-ink-2"
                      title={skill.path}
                    >
                      {skill.path}
                    </span>
                    {skill.dependency &&
                      skill.dependency.status !== 'ready' &&
                      (skill.dependency.status === 'error' ? (
                        <span
                          className="truncate text-ui-subhead text-danger"
                          role="status"
                          title={skill.dependency.error}
                        >
                          {skill.dependency.error ?? i18nT('settings.unable_to_read_mineru')}
                        </span>
                      ) : (
                        <span className="text-ui-subhead text-ink-2" role="status">
                          {i18nT('settings.mineru_token_needs_to')}
                        </span>
                      ))}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    aria-label={i18nT('settings.view', { value0: skill.name })}
                    onClick={() => setViewing(skill)}
                    size="icon-sm"
                    title={i18nT('settings.view_skill_md')}
                    variant="ghost"
                  >
                    <FileText />
                  </Button>
                  <Button
                    aria-label={i18nT('settings.open_the_location_of', {
                      value0: skill.name,
                    })}
                    onClick={() => reveal(skill)}
                    size="icon-sm"
                    title={i18nT('settings.open_location')}
                    variant="ghost"
                  >
                    <FolderOpen />
                  </Button>
                  <Button
                    aria-label={i18nT('settings.upload_to_the_remote', {
                      value0: skill.name,
                    })}
                    disabled={!!skill.dependency}
                    onClick={() => setUploading(skill)}
                    size="icon-sm"
                    title={
                      skill.dependency
                        ? i18nT('settings.this_component_is_only')
                        : i18nT('settings.upload_to_remote_project')
                    }
                    variant="ghost"
                  >
                    <CloudUpload />
                  </Button>
                  {skill.dependency && skill.dependency.status !== 'ready' ? (
                    <Button size="sm" onClick={() => setConfiguringToken(true)}>
                      {i18nT('settings.configure_token')}
                    </Button>
                  ) : (
                    <Switch
                      checked={skill.enabled}
                      disabled={busy}
                      label={i18nT('settings.enable', { value0: skill.name })}
                      onChange={(next) => void toggle(skill, next)}
                    />
                  )}
                </div>
              </li>
            ))}
          </ul>
        </SettingsGroup>
      ))}
      {list.error && <ErrorText>{errorMessage(list.error)}</ErrorText>}
      {viewing && (
        <SkillContentView
          onClose={() => setViewing(null)}
          onReveal={() => reveal(viewing)}
          skill={viewing}
        />
      )}
      {uploading && <SkillUploadDialog onClose={() => setUploading(null)} skill={uploading} />}
      <DocumentTokenDialog
        configured={false}
        open={configuringToken}
        onOpenChange={setConfiguringToken}
      />
    </div>
  );
}

function SkillContentView({
  onClose,
  onReveal,
  skill,
}: {
  onClose: () => void;
  onReveal: () => void;
  skill: SkillView;
}) {
  const { data: content, error } = useQuery({
    queryKey: ['capabilities', 'skillContent', skill.id],
    queryFn: () => capabilitiesClient.readSkill(skill.id),
  });

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogContent size="xl" className="grid grid-rows-[auto_auto_minmax(0,1fr)_auto]">
        <DialogTitle>{skill.name}</DialogTitle>
        <DialogDescription className="truncate font-mono" title={skill.path}>
          {skill.path}
        </DialogDescription>
        <Card
          className="mt-3 min-h-32 overflow-y-auto in-data-wallpaper:wallpaper-panel"
          variant="inset"
        >
          {content === undefined && !error ? (
            <p className="flex items-center gap-2 text-ui-subhead text-ink-2" role="status">
              <Spinner />
              {i18nT('settings.reading')}
            </p>
          ) : (
            <pre className="font-mono text-ui-subhead wrap-anywhere whitespace-pre-wrap text-ink-2">
              {content}
            </pre>
          )}
          {error && <ErrorText>{errorMessage(error)}</ErrorText>}
        </Card>
        <div className="mt-3 flex items-center justify-end gap-2">
          <Button onClick={onReveal} size="sm" variant="ghost">
            <FolderOpen />
            {i18nT('settings.open_location')}
          </Button>
          <Button onClick={onClose} size="sm" variant="secondary">
            {i18nT('settings.close')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SkillUploadDialog({ onClose, skill }: { onClose: () => void; skill: SkillView }) {
  const projects = remoteProjectsOf(useWorkspaceStore((state) => state.workspace.entries));
  const [projectId, setProjectId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [uploaded, setUploaded] = useState<RemoteSkillUpload | null>(null);
  const project = projects.find((entry) => entry.id === projectId);

  const upload = async (overwrite: boolean) => {
    if (!window.nisyro || busy || !project) return;
    setBusy(true);
    try {
      setUploaded(
        await capabilitiesClient.uploadSkillToRemote({
          id: skill.id,
          remotePath: project.path,
          overwrite,
        }),
      );
      setConflict(false);
    } catch (cause) {
      const message = errorMessage(cause);
      const exists = message.startsWith(i18nT(REMOTE_EXISTS_PREFIX));
      setConflict(exists);
      if (!exists)
        showToast({
          variant: 'error',
          title: i18nT('settings.upload_failed'),
          description: message,
        });
    }
    setBusy(false);
  };

  return (
    <Dialog onOpenChange={(open) => !open && !busy && onClose()} open>
      <DialogContent>
        <DialogTitle>{i18nT('settings.upload_to_remote_project')}</DialogTitle>
        <DialogDescription>
          {i18nT('settings.put_skills')}
          {skill.name} {i18nT('settings.directory_including_attached_files')}
          {skill.name}
          {i18nT('settings.the_remote_session_can')}
        </DialogDescription>
        {uploaded ? (
          <p className="mt-4 text-ui-subhead wrap-anywhere text-ink-2" role="status">
            {i18nT('settings.uploaded')}
            {uploaded.files} {i18nT('settings.files_to')} {uploaded.path}
          </p>
        ) : projects.length === 0 ? (
          <p className="mt-4 text-ui-subhead text-ink-2">{i18nT('settings.there_are_no_remote')}</p>
        ) : (
          <ul className="mt-4 grid gap-1">
            {projects.map((entry) => (
              <li key={entry.id}>
                <button
                  aria-pressed={entry.id === projectId}
                  className={cn(
                    'flex w-full min-w-0 items-center gap-2.5 rounded-control border px-3 py-2 text-left transition-colors duration-base disabled:opacity-50',
                    entry.id === projectId
                      ? 'border-line-strong bg-selected'
                      : 'border-line hover:bg-hover',
                  )}
                  disabled={busy}
                  onClick={() => {
                    setProjectId(entry.id);
                    setConflict(false);
                  }}
                  type="button"
                >
                  <Cloud className="size-4 shrink-0 text-ink-2" />
                  <span className="grid min-w-0">
                    <span className="truncate text-ui-body text-ink">{entry.name}</span>
                    <span
                      className="truncate font-mono text-ui-subhead text-ink-2"
                      title={entry.path}
                    >
                      {entry.path}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          {conflict && !uploaded && (
            <span className="mr-auto text-ui-subhead text-ink-2">
              {i18nT('settings.the_remote_end_already_2')}
            </span>
          )}
          {!uploaded &&
            (conflict ? (
              <Button
                disabled={busy}
                onClick={() => void upload(true)}
                size="sm"
                variant="destructive"
              >
                {i18nT('settings.cover')}
              </Button>
            ) : (
              <Button disabled={busy || !project} onClick={() => void upload(false)} size="sm">
                {busy && <Spinner />}
                {busy ? i18nT('settings.uploading') : i18nT('settings.upload')}
              </Button>
            ))}
          <Button disabled={busy} onClick={onClose} size="sm" variant="ghost">
            {i18nT('settings.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
