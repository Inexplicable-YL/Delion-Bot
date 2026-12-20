import { t as i18nT } from '../../../core/protocol/i18n';
import { ChevronDownIcon } from '@heroicons/react/24/outline';
import type { infer as Infer } from 'zod';
import { Button } from '../../../ui/Button';
import { cn } from '../../../ui/cn';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../../ui/DropdownMenu';
import { featuredApps, type account, type app as appSchema, type toolkit } from '../contract';
import { ConnectorAppIcon } from './ConnectorAppIcons';

export function ConnectorAppTile({
  app,
  accounts,
  authorizing,
  busy,
  canAuthorize,
  onAuthorize,
  onDisconnect,
}: {
  app: Infer<typeof appSchema>;
  accounts: Infer<typeof account>[];
  authorizing: boolean;
  busy: boolean;
  canAuthorize: boolean;
  onAuthorize: (slug: Infer<typeof toolkit>) => void;
  onDisconnect: (id: string, label: string) => void;
}) {
  const managed = accounts.filter(
    (item) => !['INITIALIZING', 'INITIATED', 'FAILED', 'EXPIRED'].includes(item.status),
  );
  const active = managed.some((item) => item.status === 'ACTIVE');
  const waiting = !active && authorizing;
  const status = waiting
    ? { text: i18nT('connectors.waiting_for_authorization'), tone: 'text-ink-2' }
    : {
        text: i18nT(featuredApps[app.slug].description),
        tone: 'text-ink-2 in-data-wallpaper:text-ink/90',
      };
  return (
    <div aria-label={app.name} className="flex min-w-0 items-center gap-3 py-2" role="group">
      <ConnectorAppIcon logo={app.logo} />
      <div className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate text-ui-body text-ink">{app.name}</span>
        <span className={cn('truncate text-ui-callout', status.tone)} title={status.text}>
          {status.text}
        </span>
      </div>
      {managed.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              aria-label={i18nT('connectors.manage_account', { value0: app.name })}
              disabled={busy}
              size="sm"
              variant="secondary"
            >
              {i18nT('connectors.management')}

              <ChevronDownIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {managed.map((item, index) => {
              const label =
                item.alias?.trim() || i18nT('connectors.account', { value0: index + 1 });
              return (
                <DropdownMenuItem
                  key={item.id}
                  variant="destructive"
                  onSelect={() => onDisconnect(item.id, label)}
                >
                  {i18nT('connectors.disconnect')}
                  {label}
                </DropdownMenuItem>
              );
            })}
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={!canAuthorize} onSelect={() => onAuthorize(app.slug)}>
              {authorizing
                ? i18nT('connectors.open_authorization_page')
                : active
                  ? i18nT('connectors.connect_other_accounts')
                  : i18nT('connectors.reauthorize')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Button
          disabled={!canAuthorize}
          onClick={() => onAuthorize(app.slug)}
          size="sm"
          variant="secondary"
        >
          {authorizing ? i18nT('connectors.open_authorization_page') : i18nT('connectors.connect')}
        </Button>
      )}
    </div>
  );
}
