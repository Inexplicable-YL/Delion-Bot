import { t as i18nT } from '../../../../core/protocol/i18n';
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
      showToast({ variant: 'success', title: i18nT('settings.saved') });
    },
    onError: (cause) =>
      showToast({
        variant: 'error',
        title: i18nT('settings.save_failed'),
        description: errorMessage(cause),
      }),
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
            {save.isPending ? i18nT('settings.saving') : i18nT('settings.save')}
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
    enabled: Boolean(window.nisyro),
  });
  const key = ['settings', 'personalization'];
  const profile = useQuery({
    queryKey: key,
    queryFn: () => settingsClient.personalization(),
    enabled: Boolean(window.nisyro),
  });
  const [summaryDraft, setSummaryDraft] = useState<string | null>(null);
  const saveProfile = async (patch: Partial<Personalization>) => {
    queryClient.setQueryData(key, await settingsClient.setPersonalization(patch));
  };
  const update = useMutation({
    mutationFn: saveProfile,
    onError: (cause) =>
      showToast({
        variant: 'error',
        title: i18nT('settings.save_failed'),
        description: errorMessage(cause),
      }),
  });
  const refresh = () => {
    void queryClient
      .invalidateQueries({ queryKey: ['settings', 'commands'] })
      .then(() => setConfirmId(null));
  };

  const remove = async (id: string) => {
    if (!window.nisyro) return;
    setBusy(true);
    try {
      await chatClient.deleteCommand(id);
      refresh();
    } catch (cause) {
      showToast({
        variant: 'error',
        title: i18nT('settings.delete_failed'),
        description: errorMessage(cause),
      });
    }
    setBusy(false);
  };

  return (
    <div className="grid gap-10">
      <SectionHeader title={i18nT('settings.personalization')} />
      {!window.nisyro ? (
        <p className="text-ui-body text-ink-2">{i18nT('settings.command_configuration_is_only')}</p>
      ) : (
        <>
          <div>
            <SavedText
              settingId="instruction"
              title={i18nT('settings.custom_instructions')}
              description={i18nT('settings.sent_to_the_model_2')}
              placeholder={i18nT('settings.for_example_give_the')}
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
            title={i18nT('settings.about_you')}
            description={i18nT('settings.sent_to_the_model')}
            placeholder={i18nT('settings.tell_the_agent_your')}
            value={profile.data?.about}
            onSave={(about) => saveProfile({ about })}
          />
          {profile.error && <ErrorText>{errorMessage(profile.error)}</ErrorText>}
          {profile.data && (
            <SettingsGroup title={i18nT('settings.memory')}>
              <SettingRow
                settingId="use-memory"
                title={i18nT('settings.use_memory')}
                description={i18nT('settings.provide_a_memory_summary')}
              >
                <Switch
                  label={i18nT('settings.use_memory')}
                  checked={profile.data.useMemory}
                  disabled={update.isPending}
                  onChange={(useMemory) => update.mutate({ useMemory })}
                />
              </SettingRow>
              <SettingRow
                settingId="auto-memory"
                title={i18nT('settings.automatically_organize_memories')}
                description={i18nT('settings.after_a_successful_reply')}
              >
                <Switch
                  label={i18nT('settings.automatically_organize_memories')}
                  checked={profile.data.useMemory && profile.data.autoMemory}
                  disabled={!profile.data.useMemory || update.isPending}
                  onChange={(autoMemory) => update.mutate({ autoMemory })}
                />
              </SettingRow>
              <ModelSetting
                title={i18nT('settings.memory_model')}
                settingId="memory-model"
                fallback={i18nT('settings.follow_default_model')}
                description={i18nT('settings.it_will_be_used')}
                value={profile.data.memoryModel}
                disabled={update.isPending}
                onChange={(memoryModel) => update.mutate({ memoryModel })}
              />
              <SettingRow
                settingId="memory-summary"
                title={i18nT('settings.memory_summary')}
                description={i18nT('settings.view_modify_or_clear')}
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
                  {i18nT('settings.management')}
                </Button>
                <Dialog
                  open={summaryDraft !== null}
                  onOpenChange={(open) => {
                    if (!open) setSummaryDraft(null);
                  }}
                >
                  <DialogContent size="xl">
                    <DialogHeader>
                      <DialogTitle>{i18nT('settings.memory_summary')}</DialogTitle>
                      <DialogClose />
                    </DialogHeader>
                    <DialogDescription>
                      {i18nT('settings.after_modification_save_it')}
                    </DialogDescription>
                    <textarea
                      className={`${textAreaStyle} mt-4`}
                      aria-label={i18nT('settings.memory_summary')}
                      rows={12}
                      maxLength={2000}
                      value={summaryDraft ?? ''}
                      disabled={update.isPending}
                      placeholder={i18nT('settings.no_memory_digest_has')}
                      onChange={(event) => setSummaryDraft(event.target.value)}
                    />
                    <DialogFooter>
                      <Button variant="secondary" onClick={() => setSummaryDraft(null)}>
                        {i18nT('settings.cancel')}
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
                        {update.isPending ? i18nT('settings.saving') : i18nT('settings.save')}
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
                  {i18nT('settings.new_command')}
                </Button>
              }
              description={i18nT('settings.enter_name_to_trigger')}
              title={i18nT('settings.shortcut_command')}
              settingId="quick-commands"
            >
              {commands?.length === 0 && (
                <p className="py-3.5 text-ui-body text-ink-2">
                  {i18nT('settings.there_are_no_shortcuts')}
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
                          aria-label={i18nT('settings.edit_3', { value0: command.name })}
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
                              {i18nT('settings.confirm_deletion')}
                            </Button>
                            <Button onClick={() => setConfirmId(null)} size="sm" variant="ghost">
                              {i18nT('settings.cancel')}
                            </Button>
                          </>
                        ) : (
                          <Button
                            aria-label={i18nT('settings.delete', { value0: command.name })}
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
    if (!window.nisyro || busy) return;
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
          {editing.mode === 'create'
            ? i18nT('settings.new_command')
            : i18nT('settings.edit_2', { value0: editing.command.name })}
        </DialogTitle>
        <DialogDescription>
          {i18nT('settings.instructions_are_reusable_question')}
          {name || i18nT('settings.name')}
          {i18nT('settings.trigger')}
        </DialogDescription>
        <form
          className="mt-4 grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Field label={i18nT('settings.name')}>
            <div className="flex items-center gap-1">
              <Input
                autoComplete="off"
                onChange={(event) => setName(event.target.value)}
                placeholder={i18nT('settings.weekly_report')}
                required
                value={name}
              />
            </div>
          </Field>
          <Field label={i18nT('settings.command_content')}>
            <textarea
              className={textAreaStyle}
              maxLength={2000}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder={i18nT('settings.help_me_summarize_unread')}
              required
              rows={4}
              value={prompt}
            />
          </Field>
          {error && <ErrorText>{error}</ErrorText>}
          <div className="flex items-center justify-end gap-2">
            <Button disabled={busy} onClick={onClose} variant="ghost">
              {i18nT('settings.cancel')}
            </Button>
            <Button disabled={busy} type="submit">
              {busy ? i18nT('settings.processing') : i18nT('settings.save')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
