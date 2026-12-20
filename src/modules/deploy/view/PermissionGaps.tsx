import { t as i18nT } from '../../../core/protocol/i18n';
import { Callout } from '../../../ui/Alert';
import { StatusPill } from '../../../ui/StatusPill';
import type { SavedCredential } from '../contract';

export function PermissionGaps({ result }: { result: SavedCredential }) {
  if (!result.gaps.length) return null;
  return (
    <Callout ref={(node) => node?.scrollIntoView({ block: 'nearest' })} role="status" tone="info">
      <p>{i18nT('deploy.saved_after_adding_the')}</p>
      <ul className="mt-2 grid gap-2">
        {result.gaps.map((gap) => (
          <li className="grid gap-0.5" key={gap.name}>
            <span className="flex flex-wrap items-center gap-2 font-semibold">
              {i18nT(gap.name)}
              <StatusPill size="sm" tone={gap.required ? 'red' : 'neutral'}>
                {i18nT(gap.need)}
              </StatusPill>
            </span>
            <span>{i18nT(gap.why)}</span>
          </li>
        ))}
      </ul>
    </Callout>
  );
}
