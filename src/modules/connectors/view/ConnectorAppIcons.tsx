import { t as i18nT } from '../../../core/protocol/i18n';
import { cn } from '../../../ui/cn';
import { useConnectorAccounts, useConnectorCatalog } from './use-connector-accounts';

const appIconSizes = {
  xs: { frame: 'size-4 rounded-full', logo: 'size-3' },
  sm: { frame: 'size-badge rounded-full', logo: 'size-3.5' },
  md: { frame: 'size-10 rounded-control', logo: 'size-6' },
};

export function ConnectorAppIcon({
  logo,
  size = 'md',
}: {
  logo: string;
  size?: keyof typeof appIconSizes;
}) {
  const dimensions = appIconSizes[size];
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid shrink-0 place-items-center border border-line bg-on-media',
        dimensions.frame,
      )}
    >
      <img alt="" className={cn('object-contain', dimensions.logo)} loading="lazy" src={logo} />
    </span>
  );
}

export function ConnectedAppIcons() {
  const { accounts } = useConnectorAccounts();
  const active = new Set(
    accounts.data
      ?.filter((account) => account.status === 'ACTIVE')
      .map((account) => account.toolkit.slug),
  );
  const catalog = useConnectorCatalog(active.size > 0);
  const connected = catalog.data?.filter((app) => active.has(app.slug)) ?? [];
  if (connected.length === 0) return null;

  const names = connected.map((app) => app.name).join('、');
  return (
    <span className="flex shrink-0 items-center -space-x-1.5" title={names}>
      <span className="sr-only">
        {i18nT('connectors.connected_app')} {names}
      </span>
      {connected.slice(0, 3).map((app) => (
        <ConnectorAppIcon key={app.slug} logo={app.logo} size="sm" />
      ))}
    </span>
  );
}
