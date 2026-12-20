import { t as i18nT } from '../../../core/protocol/i18n';
import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DocumentDuplicateIcon, DocumentTextIcon } from '@heroicons/react/24/outline';
import { createClient, errorMessage } from '../../../core/protocol/contract';
import { capabilitiesContract, type SkillDependency } from '../../../core/protocol/capabilities';
import type { OutlineIcon } from '../../../ui/outline-icon';
import { Button } from '../../../ui/Button';
import { Card } from '../../../ui/Card';
import { DownloadProgressRow } from '../../../ui/DownloadProgress';
import { ErrorText } from '../../../ui/Alert';
import { documentClient } from './client';
import { DocumentTokenDialog } from './DocumentTokenDialog';

const capabilities = createClient(
  capabilitiesContract,
  typeof window === 'undefined' ? undefined : window.nisyro?.bridge,
);
const skillsQueryKey = ['capabilities', 'skills'];
const editingQueryKey = ['document', 'skills-dependency'];
const READING_SKILL = 'document-reading';

export function DocumentCapabilitiesSetup({ showInstalled = false }: { showInstalled?: boolean }) {
  return (
    <div className="grid gap-3 empty:hidden">
      <DocumentReadingSetup />
      <DocumentEditingSetup showInstalled={showInstalled} />
    </div>
  );
}

function DocumentReadingSetup() {
  const [configuring, setConfiguring] = useState(false);
  const skills = useQuery({
    queryKey: skillsQueryKey,
    queryFn: () => capabilities.listSkills(),
    enabled: Boolean(window.nisyro),
  });
  const skill = skills.data?.find((item) => item.name === READING_SKILL && item.dependency);
  const dependency = skill?.dependency;
  const ready = dependency?.status === 'ready';

  if (!skill && !skills.error) return null;

  return (
    <>
      <CapabilityCard
        icon={DocumentTextIcon}
        title={i18nT('document.document_reading')}
        description={
          <p className="text-ui-subhead text-ink-2">
            {i18nT('document.read_word_excel_powerpoint')}
          </p>
        }
        dependency={dependency}
        installing={false}
        error={skills.error ? errorMessage(skills.error) : dependency?.error}
        action={
          <Button
            size="sm"
            variant="outline"
            disabled={!skill}
            onClick={() => setConfiguring(true)}
          >
            {ready ? i18nT('document.change_token') : i18nT('document.configure_token')}
          </Button>
        }
      />
      <DocumentTokenDialog configured={ready} open={configuring} onOpenChange={setConfiguring} />
    </>
  );
}

function DocumentEditingSetup({ showInstalled }: { showInstalled: boolean }) {
  const queryClient = useQueryClient();
  const install = useMutation({
    mutationFn: () => capabilities.installSkillDependencies('document-skills'),
    onSuccess: (skills) => queryClient.setQueryData(skillsQueryKey, skills),
    onSettled: () => queryClient.invalidateQueries({ queryKey: editingQueryKey }),
  });
  const status = useQuery({
    queryKey: editingQueryKey,
    queryFn: () => documentClient.skillsDependency(),
    enabled: Boolean(window.nisyro),
    refetchInterval: (query) =>
      install.isPending || query.state.data?.status === 'installing' ? 1000 : false,
  });
  const cancel = useMutation({
    mutationFn: () => capabilities.cancelSkillInstallation('document-skills'),
  });
  const dependency = status.data;
  const installing = install.isPending || dependency?.status === 'installing';
  const error = install.error ?? cancel.error ?? status.error;

  if (!dependency && !error) return null;
  if (dependency?.status === 'ready' && !showInstalled) return null;

  return (
    <CapabilityCard
      icon={DocumentDuplicateIcon}
      title={i18nT('document.document_editing')}
      description={
        <>
          <p className="text-ui-subhead text-ink-2">
            {i18nT('document.edit_word_powerpoint_excel')}
          </p>
        </>
      }
      dependency={dependency}
      installing={installing}
      error={error ? errorMessage(error) : dependency?.error}
      action={
        dependency?.status === 'ready' ? (
          <span className="text-ui-subhead text-ink-2">{i18nT('document.installed')}</span>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={!dependency || cancel.isPending}
            onClick={() => (installing ? cancel.mutate() : install.mutate())}
          >
            {installing
              ? i18nT('document.cancel_installation')
              : dependency?.status === 'error'
                ? i18nT('document.retry_installation')
                : i18nT('document.install_and_enable')}
          </Button>
        )
      }
    />
  );
}

function CapabilityCard({
  icon: Icon,
  title,
  description,
  dependency,
  installing,
  error,
  action,
}: {
  icon: OutlineIcon;
  title: string;
  description: ReactNode;
  dependency: SkillDependency | undefined;
  installing: boolean;
  error: string | undefined;
  action: ReactNode;
}) {
  return (
    <Card
      className="in-data-wallpaper:wallpaper-panel in-data-wallpaper:shadow-hairline"
      variant="surface"
    >
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <Icon aria-hidden="true" className="size-5 shrink-0 text-ink-2" />
          <div className="grid min-w-0 gap-1">
            <h3 className="text-ui-headline text-ink">{title}</h3>
            {description}
            {installing ? (
              <div className="mt-1 grid min-w-0 gap-1.5" role="status">
                <span className="text-ui-subhead text-ink-2">
                  {dependency?.phase ?? i18nT('document.preparing_to_install')}
                </span>
                {dependency?.total ? (
                  <DownloadProgressRow
                    barClassName="min-w-0 flex-1"
                    label={i18nT('document.download_progress', { value0: title })}
                    received={dependency.received ?? 0}
                    total={dependency.total}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
        <div className="shrink-0">{action}</div>
      </div>
      {!installing && error ? (
        <ErrorText className="mt-2 truncate" title={error}>
          {error}
        </ErrorText>
      ) : null}
    </Card>
  );
}
