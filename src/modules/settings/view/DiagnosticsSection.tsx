import { t } from '../../../core/protocol/i18n';
import { SectionHeader } from '../../../ui/SectionHeader';
import { DiagnosticBundles } from './diagnostics/DiagnosticBundles';
import { HealthReport } from './diagnostics/HealthReport';
import { RetentionSettings } from './diagnostics/RetentionSettings';

export function DiagnosticsSection() {
  return (
    <div className="grid gap-10">
      <SectionHeader title={t('settings.diagnostics')} />
      <HealthReport />
      <DiagnosticBundles />
      <RetentionSettings />
    </div>
  );
}
