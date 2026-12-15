import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CommandLineIcon as Terminal,
  PencilIcon as Pencil,
  PlusIcon as Plus,
  TrashIcon as Trash2,
} from '@heroicons/react/24/outline';
import { agentClient, chatClient } from '../client';
import { Button } from '../../../../ui/Button';
import { Input } from '../../../../ui/Input';
import type { ChatCommandView } from '../../../../core/protocol/agent';
import { SectionHeader } from '../../../../ui/SectionHeader';
import { SettingsGroup, SettingsGroupLabel } from '../../../../ui/SettingsGroup';
import { settingsClient } from '../client';
import { showToast } from '../../../../ui/Toast';
import { ErrorText } from '../../../../ui/Alert';
import {
  Dialog,
  DialogClose,
  DialogHeader,
  DialogFooter,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '../../../../ui/Dialog';
import { Field } from '../../../../ui/Field';
import { errorMessage } from '../../../../core/protocol/contract';

import type { Personalization } from '../../../../core/protocol/session-preferences';
import { Switch } from '../../../../ui/Switch';
import { SettingRow } from '../../../../ui/SettingRow';
import { ModelSetting } from './ConversationSection';

const textAreaStyle =
  'min-h-28 w-full resize-none rounded-control bg-field px-4 py-3 text-ui-body text-ink shadow-hairline outline-none transition-[background-color,box-shadow] duration-base placeholder:text-ink-2 hover:shadow-hairline-strong focus:bg-surface focus:shadow-focus disabled:opacity-50';

function SavedText({
  settingId,
  title,
  description,
  placeholder,
  value,
  onSave,
}: {
  settingId: string;
  title: string;
  description: string;
  placeholder: string;
  value: string | undefined;
  onSave: (next: string) => Promise<void>;
}) {
  const [edited, setEdited] = useState<string | null>(null);
  const draft = edited ?? value ?? '';
  const save = useMutation({
    mutationFn: onSave,
    onSuccess: () => {
      setEdited(null);
      showToast({ variant: 'success', title: '已保存' });
    },
    onError: (cause) =>
      showToast({ variant: 'error', title: '保存失败', description: errorMessage(cause) }),
  });
  return (
    <div className="grid gap-2" data-setting-id={settingId}>
      <SettingsGroupLabel
        title={title}
        description={description}
        action={
          <Button
            size="sm"
            variant="secondary"
            className="in-data-wallpaper:enabled:bg-ink in-data-wallpaper:enabled:text-canvas in-data-wallpaper:enabled:hover:opacity-90 in-data-wallpaper:disabled:wallpaper-panel in-data-wallpaper:disabled:text-ink-2 in-data-wallpaper:disabled:shadow-hairline-strong in-data-wallpaper:disabled:opacity-100"
            disabled={value === undefined || save.isPending || draft === value}
            onClick={() => save.mutate(draft)}
          >
            {save.isPending ? '保存中…' : '保存'}
          </Button>
        }
      />
      <textarea
        aria-label={title}
        className={`${textAreaStyle} in-data-wallpaper:wallpaper-panel in-data-wallpaper:not-focus:shadow-hairline-strong in-data-wallpaper:focus:bg-(--wallpaper-panel)`}
        disabled={value === undefined || save.isPending}
        maxLength={2000}
        onChange={(event) => setEdited(event.target.value)}
        placeholder={placeholder}
        rows={5}
        value={draft}
      />
    </div>
  );
}

type EditState = { mode: 'create' } | { mode: 'edit'; command: ChatCommandView } | null;

export function CommandsSection() {
  const queryClient = useQueryClient();
  const commandList = useQuery({
    queryKey: ['settings', 'commands'],
    queryFn: () => agentClient['list-commands']({}),
  });
  const commands = commandList.data;
  const [dialog, setDialog] = useState<EditState>(null);
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const instructionQuery = useQuery({
    queryKey: ['settings', 'instruction'],
    queryFn: () => settingsClient.instruction(),
    enabled: Boolean(window.delionBot),
  });
  const key = ['settings', 'personalization'];
  const profile = useQuery({
    queryKey: key,
    queryFn: () => settingsClient.personalization(),
    enabled: Boolean(window.delionBot),
  });
  const [summaryDraft, setSummaryDraft] = useState<string | null>(null);
  const saveProfile = async (patch: Partial<Personalization>) => {
    queryClient.setQueryData(key, await settingsClient.setPersonalization(patch));
  };
  const update = useMutation({
    mutationFn: saveProfile,
    onError: (cause) =>
      showToast({ variant: 'error', title: '保存失败', description: errorMessage(cause) }),
  });
  const refresh = () => {
    void queryClient
      .invalidateQueries({ queryKey: ['settings', 'commands'] })
      .then(() => setConfirmId(null));
  };

  const remove = async (id: string) => {
    if (!window.delionBot) return;
    setBusy(true);
    try {
      await chatClient.deleteCommand(id);
      refresh();
    } catch (cause) {
      showToast({ variant: 'error', title: '删除失败', description: errorMessage(cause) });
    }
    setBusy(false);
  };

  return (
    <div className="grid gap-10">
      <SectionHeader title="个性化" />
      {!window.delionBot ? (
        <p className="text-ui-body text-ink-2">指令配置仅在桌面端可用。</p>
      ) : (
        <>
          <div>
            <SavedText
              settingId="instruction"
              title="自定义指令"
              description="随每次对话发送给模型，留空则不发送。"
              placeholder="例如，回答先给结论再给依据，涉及日期时使用北京时间。"
              value={instructionQuery.data}
              onSave={async (next) => {
                queryClient.setQueryData(
                  ['settings', 'instruction'],
                  await settingsClient.setInstruction(next),
                );
              }}
            />
            {instructionQuery.error && (
              <ErrorText>{errorMessage(instructionQuery.error)}</ErrorText>
            )}
          </div>
          <SavedText
            settingId="about-you"
            title="关于你"
            description="作为背景信息随对话发送给模型，独立于下方的记忆开关。"
            placeholder="告诉 Agent 你的背景和长期偏好…"
            value={profile.data?.about}
            onSave={(about) => saveProfile({ about })}
          />
          {profile.error && <ErrorText>{errorMessage(profile.error)}</ErrorText>}
          {profile.data && (
            <SettingsGroup title="记忆">
              <SettingRow
                settingId="use-memory"
                title="使用记忆"
                description="在回答时提供记忆摘要。关闭后也会暂停自动整理。"
              >
                <Switch
                  label="使用记忆"
                  checked={profile.data.useMemory}
                  disabled={update.isPending}
                  onChange={(useMemory) => update.mutate({ useMemory })}
                />
              </SettingRow>
              <SettingRow
                settingId="auto-memory"
                title="自动整理记忆"
                description="成功回复后，将你发的消息正文和已有摘要交给记忆模型，只提取明确要求长期遵守的跨项目偏好。每次会额外调用模型，可能产生费用。"
              >
                <Switch
                  label="自动整理记忆"
                  checked={profile.data.useMemory && profile.data.autoMemory}
                  disabled={!profile.data.useMemory || update.isPending}
                  onChange={(autoMemory) => update.mutate({ autoMemory })}
                />
              </SettingRow>
              <ModelSetting
                title="记忆模型"
                settingId="memory-model"
                fallback="跟随默认模型"
                description="从下一次整理开始使用，已有记忆会保留。"
                value={profile.data.memoryModel}
                disabled={update.isPending}
                onChange={(memoryModel) => update.mutate({ memoryModel })}
              />
              <SettingRow
                settingId="memory-summary"
                title="记忆摘要"
                description="查看、修改或清空保存在此设备上的长期记忆。"
              >
                <Button
                  size="sm"
                  variant="secondary"
                  aria-haspopup="dialog"
                  onClick={() => {
                    setSummaryDraft(profile.data.summary);
                    void profile.refetch().then(({ data }) => {
                      if (data)
                        setSummaryDraft((current) =>
                          current === profile.data.summary ? data.summary : current,
                        );
                    });
                  }}
                >
                  管理
                </Button>
                <Dialog
                  open={summaryDraft !== null}
                  onOpenChange={(open) => {
                    if (!open) setSummaryDraft(null);
                  }}
                >
                  <DialogContent size="xl">
                    <DialogHeader>
                      <DialogTitle>记忆摘要</DialogTitle>
                      <DialogClose />
                    </DialogHeader>
                    <DialogDescription>
                      修改后保存即可在对话中使用。清空并保存会删除摘要。
                    </DialogDescription>
                    <textarea
                      className={`${textAreaStyle} mt-4`}
                      aria-label="记忆摘要"
                      rows={12}
                      maxLength={2000}
                      value={summaryDraft ?? ''}
                      disabled={update.isPending}
                      placeholder="尚未生成记忆摘要"
                      onChange={(event) => setSummaryDraft(event.target.value)}
                    />
                    <DialogFooter>
                      <Button variant="secondary" onClick={() => setSummaryDraft(null)}>
                        取消
                      </Button>
                      <Button
                        variant="accent"
                        disabled={update.isPending || summaryDraft === profile.data.summary}
                        onClick={() => {
                          if (summaryDraft !== null)
                            update.mutate(
                              { summary: summaryDraft },
                              { onSuccess: () => setSummaryDraft(null) },
                            );
                        }}
                      >
                        {update.isPending ? '保存中…' : '保存'}
                      </Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
              </SettingRow>
            </SettingsGroup>
          )}
          <div className="grid gap-2">
            <SettingsGroup
              action={
                <Button onClick={() => setDialog({ mode: 'create' })} size="sm" variant="secondary">
                  <Plus />
                  新建指令
                </Button>
              }
              description="输入 / 名称手动触发，仅该轮生效。"
              title="快捷指令"
              settingId="quick-commands"
            >
              {commands?.length === 0 && (
                <p className="py-3.5 text-ui-body text-ink-2">
                  还没有快捷指令，例如「周报」：汇总本周日程与未读邮件。
                </p>
              )}
              {commands && commands.length > 0 && (
                <ul className="grid">
                  {commands.map((command) => (
                    <li
                      className="flex items-center justify-between gap-4 border-b py-3 last:border-0"
                      key={command.id}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="grid size-8 shrink-0 place-items-center rounded-card bg-fill">
                          <Terminal className="size-4 text-ink-2" />
                        </span>
                        <div className="grid min-w-0 gap-0.5">
                          <span className="truncate text-ui-body">/{command.name}</span>
                          <span
                            className="truncate text-ui-subhead text-ink-2"
                            title={command.prompt}
                          >
                            {command.prompt}
                          </span>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Button
                          aria-label={`编辑 ${command.name}`}
                          onClick={() => setDialog({ mode: 'edit', command })}
                          size="icon-sm"
                          variant="ghost"
                        >
                          <Pencil />
                        </Button>
                        {confirmId === command.id ? (
                          <>
                            <Button
                              disabled={busy}
                              onClick={() => void remove(command.id)}
                              size="sm"
                              variant="destructive"
                            >
                              确认删除
                            </Button>
                            <Button onClick={() => setConfirmId(null)} size="sm" variant="ghost">
                              取消
                            </Button>
                          </>
                        ) : (
                          <Button
                            aria-label={`删除 ${command.name}`}
                            disabled={busy}
                            onClick={() => setConfirmId(command.id)}
                            size="icon-sm"
                            variant="ghost"
                          >
                            <Trash2 />
                          </Button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </SettingsGroup>
            {commandList.error && <ErrorText>{errorMessage(commandList.error)}</ErrorText>}
          </div>
          {dialog && (
            <CommandFormDialog editing={dialog} onClose={() => setDialog(null)} onSaved={refresh} />
          )}
        </>
      )}
    </div>
  );
}

function CommandFormDialog({
  editing,
  onClose,
  onSaved,
}: {
  editing: Exclude<EditState, null>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(editing.mode === 'edit' ? editing.command.name : '');
  const [prompt, setPrompt] = useState(editing.mode === 'edit' ? editing.command.prompt : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!window.delionBot || busy) return;
    setBusy(true);
    setError(null);
    const id = editing.mode === 'edit' ? editing.command.id : undefined;
    try {
      await chatClient.saveCommand({
        id,
        name,
        prompt,
      });
      onSaved();
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
    }
    setBusy(false);
  };

  return (
    <Dialog onOpenChange={(open) => !open && !busy && onClose()} open>
      <DialogContent>
        <DialogTitle>
          {editing.mode === 'create' ? '新建指令' : `编辑 /${editing.command.name}`}
        </DialogTitle>
        <DialogDescription>
          指令是可复用的提问模板。保存后在助手输入框输入 /{name || '名称'} 触发。
        </DialogDescription>
        <form
          className="mt-4 grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Field label="名称">
            <div className="flex items-center gap-1">
              <Input
                autoComplete="off"
                onChange={(event) => setName(event.target.value)}
                placeholder="周报"
                required
                value={name}
              />
            </div>
          </Field>
          <Field label="指令内容">
            <textarea
              className={textAreaStyle}
              maxLength={2000}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="每周帮我汇总未读邮件"
              required
              rows={4}
              value={prompt}
            />
          </Field>
          {error && <ErrorText>{error}</ErrorText>}
          <div className="flex items-center justify-end gap-2">
            <Button disabled={busy} onClick={onClose} variant="ghost">
              取消
            </Button>
            <Button disabled={busy} type="submit">
              {busy ? '处理中…' : '保存'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
