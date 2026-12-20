import { t as i18nT } from '../../../../core/protocol/i18n';
import { create } from 'zustand';
import {
  ArrowPathIcon as RefreshCw,
  ArrowTopRightOnSquareIcon as ExternalLink,
  DocumentArrowDownIcon as FileDown,
  PresentationChartBarIcon as Presentation,
} from '@heroicons/react/24/outline';
import { Button } from '../../../../ui/Button';
import { useNow } from '../../../../ui/use-now';
import { EmptyState } from '../../../../ui/EmptyState';
import { showToast } from '../../../../ui/Toast';
import type { OfficeExportEvent, OfficeExportProgress } from '../../contract';
import type { OfficeExportInfo, ResourceRef } from '../../../workspace/contract';
import { documentClient, onDocumentEvent } from '../client';
import { ErrorText } from '../../../../ui/Alert';
import { Spinner } from '../../../../ui/Spinner';
import { errorMessage } from '../../../../core/protocol/contract';

function progressText(progress: OfficeExportProgress | null, opening = false): string {
  if (opening) return i18nT('document.export_completed_opening');
  if (!progress) return i18nT('document.exporting_may_take_tens');
  if (progress.phase === 'preparing') return i18nT('document.prepare_documents');
  if (progress.phase === 'converting') return i18nT('document.calling_powerpoint_conversion');
  const bytes = progress.bytes ?? 0;
  const size =
    bytes >= 1024 * 1024
      ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
      : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return i18nT('document.writing_to_pdf', { value0: size });
}

const exportKey = (ref: ResourceRef) => ref.id;

interface OfficeExportRun {
  progress: OfficeExportProgress | null;
  startedAt: number;
  opening: boolean;
  error: string;
}

const useOfficeExports = create<{
  runs: Record<string, OfficeExportRun>;
  start: (ref: ResourceRef, onExported?: () => void) => void;
}>((set) => ({
  runs: {},
  start: (ref, onExported) => {
    const key = exportKey(ref);
    const current = useOfficeExports.getState().runs[key];
    if (current && !current.error) return;
    set((state) => ({
      runs: {
        ...state.runs,
        [key]: { progress: null, startedAt: Date.now(), opening: false, error: '' },
      },
    }));
    documentClient.exportOfficePdf(ref).then(
      () => {
        set((state) => {
          const run = state.runs[key];
          if (!run) return state;
          return { runs: { ...state.runs, [key]: { ...run, opening: true } } };
        });
        try {
          onExported?.();
        } catch {}
        set((state) => {
          const runs = { ...state.runs };
          delete runs[key];
          return { runs };
        });
      },
      (cause: unknown) => {
        const message = errorMessage(cause);
        set((state) => {
          const run = state.runs[key];
          if (!run) return state;
          return { runs: { ...state.runs, [key]: { ...run, error: message } } };
        });
      },
    );
  },
}));

if (typeof window !== 'undefined' && window.nisyro)
  onDocumentEvent('officeExportProgress', (event: OfficeExportEvent) => {
    const key = exportKey(event.ref);
    useOfficeExports.setState((state) => {
      const run = state.runs[key];
      if (!run) return state;
      return { runs: { ...state.runs, [key]: { ...run, progress: event } } };
    });
  });

function useOfficeExport(ref: ResourceRef | undefined, onExported: (() => void) | undefined) {
  const supported = window.nisyro?.platform === 'win32';
  const active = useOfficeExports((state) => (ref ? state.runs[exportKey(ref)] : undefined));
  const exporting = !!active && !active.error;
  const now = useNow(1000, exporting);
  const elapsed = active ? Math.max(0, Math.round((now - active.startedAt) / 1000)) : 0;
  const run = () => {
    if (supported && ref && window.nisyro) useOfficeExports.getState().start(ref, onExported);
  };
  return {
    supported,
    exporting,
    opening: active?.opening ?? false,
    error: active?.error ?? '',
    run,
    progress: active?.progress ?? null,
    elapsed,
  };
}

export interface OfficePromptProps {
  title: string;
  officeRef: ResourceRef | undefined;
  onExported: (() => void) | undefined;
}

export function OfficePromptCard({ title, officeRef, onExported }: OfficePromptProps) {
  const { supported, exporting, opening, error, run, progress, elapsed } = useOfficeExport(
    officeRef,
    onExported,
  );
  const openExternally = () => {
    if (!officeRef) return;
    documentClient.openResourceFile(officeRef).catch((cause: unknown) =>
      showToast({
        variant: 'error',
        title: i18nT('document.open_failed'),
        description: errorMessage(cause),
      }),
    );
  };
  return (
    <EmptyState
      className="min-h-0 flex-1"
      icon={Presentation}
      title={title}
      description={
        <>
          {i18nT('document.powerpoint_presentation_read_only')}

          {!supported && (
            <span className="mx-auto mt-2 block max-w-md">
              {i18nT('document.you_can_open_the')}
            </span>
          )}
        </>
      }
      action={
        <div className="grid justify-items-center gap-3">
          {exporting ? (
            <div
              role="status"
              className="flex flex-col items-center gap-1 text-ui-subhead text-ink-2"
            >
              <Spinner size="lg" />
              <span>{progressText(progress, opening)}</span>
              {!opening && (
                <span className="text-ui-subhead">
                  {i18nT('document.already_carried_out')} {elapsed} {i18nT('document.seconds')}
                </span>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2">
              {supported && (
                <Button size="sm" onClick={run}>
                  <FileDown aria-hidden />
                  {i18nT('document.export_to_pdf_preview')}
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={openExternally}>
                <ExternalLink aria-hidden />
                {i18nT('document.open_externally')}
              </Button>
            </div>
          )}
          {error && <ErrorText className="max-w-md">{error}</ErrorText>}
        </div>
      }
    />
  );
}

export function OfficeExportBanner({
  exported,
  officeRef,
  onExported,
}: Omit<OfficePromptProps, 'title'> & { exported: OfficeExportInfo }) {
  const { supported, exporting, opening, error, run, progress } = useOfficeExport(
    officeRef,
    onExported,
  );
  if (!exported.stale) {
    if (!supported) return null;
    return (
      <div className="flex shrink-0 items-center justify-end gap-2 px-2 pt-1 text-ui-subhead">
        {error && <ErrorText>{error}</ErrorText>}
        <Button size="sm" variant="ghost" onClick={run} disabled={exporting}>
          {exporting ? <Spinner /> : <RefreshCw aria-hidden />}
          {exporting ? progressText(progress, opening) : i18nT('document.re_export')}
        </Button>
      </div>
    );
  }
  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1 text-ui-subhead text-ink-2"
    >
      <span>
        {i18nT('document.exported')} {exported.title}
      </span>
      <span className="text-ink">{i18nT('document.the_source_file_has')}</span>
      {supported ? (
        <Button size="sm" variant="ghost" onClick={run} disabled={exporting}>
          {exporting ? <Spinner /> : <RefreshCw aria-hidden />}
          {exporting ? progressText(progress, opening) : i18nT('document.re_export')}
        </Button>
      ) : (
        <span>{i18nT('document.the_current_platform_does_2')}</span>
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </div>
  );
}
