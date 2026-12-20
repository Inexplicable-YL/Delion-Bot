import { t as i18nT } from '../../../../core/protocol/i18n';
import { create } from 'zustand';
import {
  parseRemoteNodeId,
  relocateWorkspacePath,
  type DocumentContent,
} from '../../../workspace/contract';
import { useWorkspaceStore } from '../../../workspace/view';
import { remotesClient } from '../../../remotes/view';
import { documentClient } from '../client';
import { readDocument } from '../tab/document-content';
import type { DocumentDraft } from '../tab/DocumentHost';
import { errorMessage } from '../../../../core/protocol/contract';

type Store = {
  drafts: Record<string, DocumentDraft>;
  acquire: (key: string, force?: boolean, initialContent?: DocumentContent) => Promise<void>;
  release: (key: string) => Promise<boolean>;
  edit: (key: string, text: string, undoRedo?: true) => void;
  save: (key: string) => Promise<boolean>;
  relocatePaths: (from: string, to: string) => void;
  loading: Record<string, Promise<void>>;
  saving: Record<string, Promise<boolean>>;
  scheduledSaves: Record<string, ReturnType<typeof setTimeout>>;
  refcounts: Record<string, number>;
};

type HandleTable = 'loading' | 'saving' | 'scheduledSaves' | 'refcounts';

export const useDocumentDrafts = create<Store>((set, get) => {
  const setHandle = <Table extends HandleTable>(
    table: Table,
    key: string,
    value: Store[Table][string] | undefined,
  ) =>
    set((state) => {
      const rest = Object.fromEntries(
        Object.entries(state[table]).filter(([name]) => name !== key),
      );
      return { [table]: value === undefined ? rest : { ...rest, [key]: value } } as Partial<Store>;
    });

  return {
    drafts: {},
    loading: {},
    saving: {},
    scheduledSaves: {},
    refcounts: {},
    relocatePaths: (from, to) => {
      const drafts: Record<string, DocumentDraft> = {};
      for (const [key, draft] of Object.entries(get().drafts)) {
        const next = relocateWorkspacePath(key, from, to);
        drafts[next] =
          next === key
            ? draft
            : {
                ...draft,
                content: {
                  ...draft.content,
                  title: next.split(next.startsWith('/') ? '/' : /[\\/]/).at(-1)!,
                },
              };
      }
      set({ drafts });
    },
    acquire: async (key, force = false, initialContent) => {
      if (!force) setHandle('refcounts', key, (get().refcounts[key] ?? 0) + 1);
      if (!window.nisyro || (!force && get().drafts[key])) return;
      if (force && get().drafts[key]?.saving) {
        const pending = get().saving[key];
        if (!pending || !(await pending)) return;
      }
      const pending = get().loading[key];
      if (pending) return pending;
      const started = get().drafts[key];
      const loadDraft = (content: DocumentContent) => {
        const current = get().drafts[key];
        if (
          started &&
          current &&
          (current.text !== started.text ||
            current.content.revision !== started.content.revision ||
            current.saving)
        )
          return;
        set((s) => ({
          drafts: {
            ...s.drafts,
            [key]: {
              content,
              text: content.text ?? '',
              saved: content.text ?? '',
              saving: false,
              error: null,
            },
          },
        }));
      };
      if (initialContent) {
        loadDraft(initialContent);
        return;
      }
      const work = readDocument({ entryId: key }, useWorkspaceStore.getState().workspace.entries)
        .then(({ content }) => loadDraft(content))
        .finally(() => setHandle('loading', key, undefined));
      setHandle('loading', key, work);
      return work;
    },
    release: async (key) => {
      const refs = get().refcounts[key] ?? 0;
      if (refs > 1) {
        setHandle('refcounts', key, refs - 1);
        return true;
      }
      setHandle('refcounts', key, undefined);
      const timer = get().scheduledSaves[key];
      if (timer) {
        clearTimeout(timer);
        setHandle('scheduledSaves', key, undefined);
      }
      const draft = get().drafts[key];
      if (!draft) return true;
      if (draft.saving || draft.text !== draft.saved) {
        if (!(await get().save(key))) return false;
      }
      const current = get().drafts[key];
      if (!current || current.saving || current.text !== current.saved) return false;
      if (key in get().refcounts) return true;
      set((state) => {
        const drafts = { ...state.drafts };
        delete drafts[key];
        return { drafts };
      });
      return true;
    },
    edit: (key, text, undoRedo) => {
      if (!get().drafts[key]) return;
      set((s) => ({
        drafts: { ...s.drafts, [key]: { ...s.drafts[key]!, text, undoRedo, error: null } },
      }));
      clearTimeout(get().scheduledSaves[key]);
      setHandle(
        'scheduledSaves',
        key,
        setTimeout(() => {
          setHandle('scheduledSaves', key, undefined);
          void get().save(key);
        }, 600),
      );
    },
    save: (key) => {
      const existing = get().saving[key];
      if (existing) return existing;
      const timer = get().scheduledSaves[key];
      if (timer) {
        clearTimeout(timer);
        setHandle('scheduledSaves', key, undefined);
      }
      const task = (async (): Promise<boolean> => {
        while (true) {
          const draft = get().drafts[key];
          if (!draft) return true;
          if (draft.text === draft.saved) return true;
          if (!window.nisyro) return false;
          if (!draft.content.revision) {
            const message = i18nT('document.there_is_no_saved');
            set((s) => ({
              drafts: s.drafts[key]
                ? { ...s.drafts, [key]: { ...s.drafts[key]!, saving: false, error: message } }
                : s.drafts,
            }));
            return false;
          }
          const text = draft.text;
          set((s) => ({
            drafts: s.drafts[key]
              ? { ...s.drafts, [key]: { ...s.drafts[key]!, saving: true } }
              : s.drafts,
          }));
          try {
            const remote = parseRemoteNodeId(key);
            const revision = remote
              ? await remotesClient.saveDocument({
                  ...remote,
                  text,
                  revision: draft.content.revision,
                })
              : await documentClient.saveNote({
                  id: key,
                  text,
                  revision: draft.content.revision,
                  ...(draft.undoRedo && { undoRedo: draft.undoRedo }),
                });
            set((s) => {
              const current = s.drafts[key];
              if (!current) return s;
              return {
                drafts: {
                  ...s.drafts,
                  [key]: {
                    ...current,
                    saved: text,
                    content: { ...current.content, revision },
                    saving: false,
                    error: null,
                  },
                },
              };
            });
          } catch (error) {
            set((s) => ({
              drafts: s.drafts[key]
                ? {
                    ...s.drafts,
                    [key]: { ...s.drafts[key]!, saving: false, error: errorMessage(error) },
                  }
                : s.drafts,
            }));
            return false;
          }
        }
      })();
      setHandle('saving', key, task);
      const settle = () => {
        if (get().saving[key] === task) setHandle('saving', key, undefined);
      };
      void task.then(settle, settle);
      return task;
    },
  };
});
