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
      <SectionHeader title="存储空间" />
      <CacheUsage />
      {items.length > 0 && <SettingsGroup>{items}</SettingsGroup>}
    </div>
  );
}
