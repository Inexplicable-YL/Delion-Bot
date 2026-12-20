import { t as i18nT } from '../../../core/protocol/i18n';
import type { ViewDefinition } from '../../../app/module';
import { CacheUsage } from './CacheUsage';
import { SectionHeader } from '../../../ui/SectionHeader';
import { SettingsGroup } from '../../../ui/SettingsGroup';

export function StorageSection({ views }: { views: ViewDefinition[] }) {
  const items = views.flatMap(({ settings }, index) => {
    const Storage = settings?.storage;
    return Storage ? [<Storage key={index} />] : [];
  });
  return (
    <div className="grid gap-10">
      <SectionHeader title={i18nT('settings.storage_space')} />
      <CacheUsage />
      {items.length > 0 && <SettingsGroup>{items}</SettingsGroup>}
    </div>
  );
}
