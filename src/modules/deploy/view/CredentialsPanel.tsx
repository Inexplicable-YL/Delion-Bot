import { ArrowUpRightIcon } from '@heroicons/react/24/outline';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { errorMessage } from '../../../core/protocol/contract';
import { ErrorText } from '../../../ui/Alert';
import { Button } from '../../../ui/Button';
import {
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../ui/Dialog';
import { Field } from '../../../ui/Field';
import { Input } from '../../../ui/Input';
import { SectionHeader } from '../../../ui/SectionHeader';
import { SegmentedControl } from '../../../ui/SegmentedControl';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/Select';
import { SettingRow } from '../../../ui/SettingRow';
import { SettingsGroup } from '../../../ui/SettingsGroup';
import { StatusPill } from '../../../ui/StatusPill';
import {
  edgeoneAreas,
  edgeoneSites,
  providerNames,
  siteProviders,
  type CredentialInput,
  type CredentialStatus,
  type SiteProvider,
} from '../contract';
import { credentialsKey, deployClient, useCredentialStatus } from './client';

const guides: Record<SiteProvider, string> = {
  cloudflare:
    '打开的 Cloudflare 页面已选好 Workers Scripts 编辑和 Account Settings 读取权限，创建后把 API Token 粘贴回来，Account ID 会自动读取。',
  netlify: '在 Netlify 的 Personal access tokens 点 New access token 创建，复制后粘贴回来。',
  vercel:
    '在 Vercel 的 Account Tokens 页面创建 Token。Scope 选团队时不用填 Team ID；选 Full Account 又要发布到团队时，再填团队 Settings › General 里的 Team ID。',
  edgeone:
    '在 Makers 控制台的 API Token 标签页创建。国际站和中国站的 Token 不能混用，先选好下面的站点再打开。',
};

const accountIdPlace =
  'Account ID 在 Cloudflare 控制台 Workers & Pages 页面右侧的 Account Details 里。';
const siteLabels = { global: '国际站', china: '中国站' } as const;
const areaLabels = { global: '全球', overseas: '海外', mainland: '中国大陆' } as const;
const none = 'none';

function useCredentialMutation<T>(run: (input: T) => Promise<CredentialStatus>) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: (next) => cache.setQueryData(credentialsKey, next),
  });
}

export function CredentialsPanel() {
  const status = useCredentialStatus();
  const [editing, setEditing] = useState<SiteProvider | null>(null);
  const [removing, setRemoving] = useState<SiteProvider | null>(null);
  const setDefault = useCredentialMutation((provider: SiteProvider | null) =>
    deployClient.setDefault(provider),
  );
  const remove = useCredentialMutation((provider: SiteProvider) =>
    deployClient.removeCredential(provider),
  );
  const data = status.data;
  const configured = data ? siteProviders.filter((provider) => data.configured[provider]) : [];
  return (
    <div className="grid gap-8">
      <SectionHeader title="网站发布" />
      <p className="text-ui-callout text-ink-2">
        凭据经系统钥匙串加密后只保存在这台电脑上，只在填写验证和发布时由应用直接发给对应平台，不会交给模型，也不会写进对话或日志。
      </p>
      {status.error && <ErrorText>{errorMessage(status.error)}</ErrorText>}
      {data && (
        <>
          <SettingsGroup settingId="sites-default" title="默认平台">
            <SettingRow
              description="Agent 发布时没有指定平台就用这里的。只有一个平台有凭据时会直接用它。"
              settingId="sites-default-provider"
              title="默认发布到"
            >
              <Select
                disabled={!configured.length || setDefault.isPending}
                onValueChange={(next) =>
                  setDefault.mutate(next === none ? null : (next as SiteProvider))
                }
                value={data.defaultProvider ?? none}
              >
                <SelectTrigger aria-label="默认发布平台" className="w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={none}>不指定</SelectItem>
                  {configured.map((provider) => (
                    <SelectItem key={provider} value={provider}>
                      {providerNames[provider]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {setDefault.error && <ErrorText>{errorMessage(setDefault.error)}</ErrorText>}
            </SettingRow>
          </SettingsGroup>
          <SettingsGroup settingId="sites-credentials" title="平台凭据">
            {siteProviders.map((provider) => (
              <SettingRow
                description={guides[provider]}
                key={provider}
                settingId={`sites-credential-${provider}`}
                title={
                  <span className="flex items-center gap-2">
                    {providerNames[provider]}
                    <StatusPill size="sm" tone={data.configured[provider] ? 'green' : 'neutral'}>
                      {data.configured[provider] ? '已保存' : '未配置'}
                    </StatusPill>
                  </span>
                }
              >
                <div className="flex gap-2">
                  <Button onClick={() => setEditing(provider)} size="sm" variant="secondary">
                    {data.configured[provider] ? '更换' : '添加'}
                  </Button>
                  {data.configured[provider] && (
                    <Button onClick={() => setRemoving(provider)} size="sm" variant="ghost">
                      移除
                    </Button>
                  )}
                </div>
              </SettingRow>
            ))}
          </SettingsGroup>
        </>
      )}
      {editing && <CredentialDialog onClose={() => setEditing(null)} provider={editing} />}
      <ConfirmDialog
        busy={remove.isPending}
        confirmLabel="移除"
        description={
          removing
            ? `这台电脑上保存的 ${providerNames[removing]} 凭据会被删除。已经发布的网站不受影响，但之后无法从这里更新或删除它们，直到重新添加凭据。`
            : ''
        }
        destructive
        error={remove.error ? errorMessage(remove.error) : null}
        onConfirm={() =>
          removing && remove.mutate(removing, { onSuccess: () => setRemoving(null) })
        }
        onOpenChange={(open) => !open && !remove.isPending && setRemoving(null)}
        open={removing !== null}
        title="移除凭据？"
      />
    </div>
  );
}

function CredentialDialog({ provider, onClose }: { provider: SiteProvider; onClose: () => void }) {
  const name = providerNames[provider];
  const [token, setToken] = useState('');
  const [extra, setExtra] = useState('');
  const [site, setSite] = useState<(typeof edgeoneSites)[number]>('global');
  const [area, setArea] = useState<(typeof edgeoneAreas)[number]>('global');
  const save = useCredentialMutation((input: CredentialInput) =>
    deployClient.saveCredential(input),
  );
  const open = useMutation({ mutationFn: () => deployClient.openTokenPage({ provider, site }) });
  const lookup = useMutation({
    mutationFn: (apiToken: string) => deployClient.cloudflareAccounts(apiToken),
  });
  const findAccounts = (value: string) => {
    const apiToken = value.trim();
    if (provider !== 'cloudflare' || !apiToken) return;
    if (apiToken === lookup.variables && !lookup.isError) return;
    lookup.mutate(apiToken, {
      onSuccess: (accounts) =>
        setExtra((current) =>
          accounts.length === 1
            ? accounts[0]!.id
            : accounts.length && !accounts.some((account) => account.id === current.trim())
              ? ''
              : current,
        ),
    });
  };
  const current = lookup.variables === token.trim();
  const accounts = current ? lookup.data : undefined;
  const accountHint = !current
    ? '粘贴 API Token 后会自动读取。'
    : lookup.isPending
      ? '正在读取 Cloudflare 账号…'
      : lookup.error
        ? `没能自动读取账号（${errorMessage(lookup.error)}），请手动填写。${accountIdPlace}`
        : accounts?.length === 1
          ? `已读出账号「${accounts[0]!.name}」并填好 Account ID。`
          : accounts?.length
            ? `这个 Token 能访问 ${accounts.length} 个账号，选要发布到的那个。`
            : `这个 Token 读不到任何账号，请手动填写。${accountIdPlace}`;
  const input = (): CredentialInput => {
    if (provider === 'cloudflare') return { provider, apiToken: token, accountId: extra };
    if (provider === 'vercel') return { provider, token, teamId: extra || undefined };
    if (provider === 'edgeone') return { provider, token, site, area };
    return { provider, token };
  };
  const ready = token.trim() && (provider !== 'cloudflare' || extra.trim());
  const reset = () => save.isError && save.reset();
  return (
    <Dialog onOpenChange={(open) => !open && !save.isPending && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>配置 {name}</DialogTitle>
          <DialogClose aria-label={`关闭 ${name} 配置`} disabled={save.isPending} />
        </DialogHeader>
        <DialogDescription>
          {guides[provider]}
          <Button
            className="mt-1 flex w-fit px-0"
            onClick={() => open.mutate()}
            size="sm"
            type="button"
            variant="link"
          >
            前往 {name} {provider === 'edgeone' && siteLabels[site]}创建 Token
            <ArrowUpRightIcon />
          </Button>
        </DialogDescription>
        {open.error && <ErrorText>{errorMessage(open.error)}</ErrorText>}
        <form
          className="mt-4 grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!save.isPending && ready) save.mutate(input(), { onSuccess: onClose });
          }}
        >
          <Field label="API Token">
            <Input
              aria-label={`${name} API Token`}
              autoComplete="off"
              autoFocus
              disabled={save.isPending}
              type="password"
              value={token}
              onBlur={() => findAccounts(token)}
              onChange={(event) => {
                setToken(event.target.value);
                reset();
                if ((event.nativeEvent as InputEvent).inputType === 'insertFromPaste')
                  findAccounts(event.target.value);
              }}
            />
          </Field>
          {provider === 'cloudflare' && (
            <Field hint={accountHint} label="Account ID">
              {accounts && accounts.length > 1 ? (
                <Select
                  disabled={save.isPending}
                  onValueChange={(next) => {
                    setExtra(next);
                    reset();
                  }}
                  value={extra}
                >
                  <SelectTrigger aria-label="Cloudflare 账号" className="w-full">
                    <SelectValue placeholder="选择账号" />
                  </SelectTrigger>
                  <SelectContent>
                    {accounts.map((account) => (
                      <SelectItem key={account.id} value={account.id}>
                        {account.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  aria-label="Cloudflare Account ID"
                  autoComplete="off"
                  disabled={save.isPending}
                  value={extra}
                  onChange={(event) => {
                    setExtra(event.target.value);
                    reset();
                  }}
                />
              )}
            </Field>
          )}
          {provider === 'vercel' && (
            <Field hint="个人账号留空。" label="Team ID（可选）">
              <Input
                aria-label="Vercel Team ID"
                autoComplete="off"
                disabled={save.isPending}
                value={extra}
                onChange={(event) => {
                  setExtra(event.target.value);
                  reset();
                }}
              />
            </Field>
          )}
          {provider === 'edgeone' && (
            <>
              <div className="grid gap-2 text-ui-body">
                <span>站点</span>
                <SegmentedControl
                  aria-label="EdgeOne 站点"
                  labels={siteLabels}
                  onChange={(next) => {
                    setSite(next);
                    reset();
                  }}
                  options={edgeoneSites}
                  value={site}
                />
              </div>
              <div className="grid gap-2 text-ui-body">
                <span>加速区域</span>
                <SegmentedControl
                  aria-label="EdgeOne 加速区域"
                  labels={areaLabels}
                  onChange={setArea}
                  options={edgeoneAreas}
                  value={area}
                />
                <span className="text-ui-subhead text-ink-2">
                  新建项目时使用。区域含中国大陆时，默认域名只能用临时链接访问，长期访问需要绑定已备案的自定义域名。
                </span>
              </div>
            </>
          )}
          {save.error && <ErrorText>{errorMessage(save.error)}</ErrorText>}
          <DialogFooter className="mt-0">
            <Button disabled={save.isPending} onClick={onClose} type="button" variant="secondary">
              取消
            </Button>
            <Button disabled={save.isPending || !ready} type="submit" variant="accent">
              {save.isPending ? '正在验证…' : '验证并保存'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
