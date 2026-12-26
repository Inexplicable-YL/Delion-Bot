import {
  ArrowLeftIcon,
  ArrowPathIcon,
  ClockIcon,
  PlusIcon,
  QuestionMarkCircleIcon,
  TrashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type ClipboardEvent, type FormEvent } from 'react';
import { intlDateTimeFormat, t as i18nT } from '../../../../core/protocol/i18n';
import { Button } from '../../../../ui/Button';
import { Card } from '../../../../ui/Card';
import { cn } from '../../../../ui/cn';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../../ui/Dialog';
import { EmptyState } from '../../../../ui/EmptyState';
import { IconButton } from '../../../../ui/IconButton';
import { Input } from '../../../../ui/Input';
import { Textarea } from '../../../../ui/Textarea';
import { showToast } from '../../../../ui/Toast';
import type { FeedbackImageInput, FeedbackItem } from '../../contract';
import { chatClient } from '../client';
import { useFeedbackStore } from './feedback-store';

const maxDescriptionLength = 1000;
const maxContactLength = 200;
const maxImages = 6;
const maxImageBytes = 5 * 1024 * 1024;
const allowedMimes = new Set<FeedbackImageInput['mimeType']>([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

interface DraftImage extends FeedbackImageInput {
  previewUrl: string;
}

function isAllowedMime(type: string): type is FeedbackImageInput['mimeType'] {
  return allowedMimes.has(type as FeedbackImageInput['mimeType']);
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error(i18nT('chat.feedback_invalid_image')));
    reader.readAsDataURL(file);
  });
}

const dateOptions: Intl.DateTimeFormatOptions = {
  dateStyle: 'medium',
  timeStyle: 'short',
  hourCycle: 'h23',
};

function statusLabel(item: FeedbackItem): string {
  if (item.status === 'delivered') {
    return i18nT('chat.feedback_status_delivered');
  }
  if (item.status === 'failed') {
    return i18nT('chat.feedback_status_failed');
  }
  return i18nT('chat.feedback_status_pending');
}

function formatFeedbackDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return intlDateTimeFormat(dateOptions).format(date);
}

export function FeedbackDialog({
  open,
  onOpenChange,
  sessionId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string;
}) {
  const [view, setView] = useState<'form' | 'history'>('form');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [contact, setContact] = useState('');
  const [images, setImages] = useState<DraftImage[]>([]);
  const [validationError, setValidationError] = useState('');
  const [imageError, setImageError] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const storeItems = useFeedbackStore((state) => state.items);

  useQuery({
    queryKey: ['chat', 'feedback-list'],
    queryFn: () => useFeedbackStore.getState().refresh(),
    enabled: open && Boolean(window.nisyro),
  });

  const resetAndClose = () => {
    setDescription('');
    setContact('');
    setImages([]);
    setValidationError('');
    setImageError('');
    onOpenChange(false);
  };

  const submit = useMutation({
    mutationFn: () =>
      chatClient.feedbackSubmit({
        sessionId,
        description: description.trim(),
        contact: contact.trim() || undefined,
        images: images.map(({ name, mimeType, dataBase64 }) => ({
          name,
          mimeType,
          dataBase64,
        })),
      }),
    onSuccess: (item) => {
      useFeedbackStore.getState().upsert(item);
      resetAndClose();
      showToast({ variant: 'success', title: i18nT('chat.feedback_submitted') });
    },
    onError: () => {
      const nowIso = new Date().toISOString();
      useFeedbackStore.getState().upsert({
        id: crypto.randomUUID(),
        createdAt: nowIso,
        updatedAt: nowIso,
        sessionId,
        sessionTitle: '',
        description: description.trim(),
        turnCount: 0,
        imageCount: images.length,
        rawSize: 0,
        totalSize: 0,
        totalChunks: 1,
        ackedChunks: 0,
        status: 'failed',
        lastError: '',
        receiptId: '',
        acceptedAt: '',
      });
      resetAndClose();
    },
  });

  const retry = useMutation({
    mutationFn: (id: string) => chatClient.feedbackRetry(id),
    onSuccess: (item) => {
      useFeedbackStore.getState().upsert(item);
    },
    onError: () => {},
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      await chatClient.feedbackDelete(id);
      return id;
    },
    onSuccess: (id) => {
      useFeedbackStore.getState().remove(id);
    },
    onError: () => {},
  });

  const appendFiles = async (files: readonly File[]) => {
    if (!files.length) return;
    const remaining = maxImages - images.length;
    if (remaining <= 0) {
      setImageError(i18nT('chat.feedback_too_many_images'));
      return;
    }
    const next: DraftImage[] = [];
    let errorMessage = '';
    for (const file of files.slice(0, remaining)) {
      if (!isAllowedMime(file.type) || file.size === 0 || file.size > maxImageBytes) {
        errorMessage = i18nT('chat.feedback_invalid_image');
        continue;
      }
      try {
        const dataBase64 = await readFileAsBase64(file);
        next.push({
          name: file.name || `screenshot-${images.length + next.length + 1}`,
          mimeType: file.type,
          dataBase64,
          previewUrl: `data:${file.type};base64,${dataBase64}`,
        });
      } catch (error) {
        void error;
        errorMessage = i18nT('chat.feedback_invalid_image');
      }
    }
    if (next.length) {
      setImages((prev) => [...prev, ...next].slice(0, maxImages));
    }
    if (files.length > remaining) {
      errorMessage = i18nT('chat.feedback_too_many_images');
    }
    setImageError(errorMessage);
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (view !== 'form') return;
    const items = event.clipboardData?.items;
    if (!items) return;
    const pastedImages: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) pastedImages.push(file);
      }
    }
    if (pastedImages.length) {
      event.preventDefault();
      void appendFiles(pastedImages);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!description.trim()) {
      setValidationError(i18nT('chat.feedback_description_required'));
      return;
    }
    setValidationError('');
    submit.mutate();
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setView('form');
      setExpandedId(null);
      setValidationError('');
      setImageError('');
    }
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent size="lg" onPaste={handlePaste}>
        {view === 'form' ? (
          <>
            <DialogHeader>
              <DialogTitle>{i18nT('chat.feedback_title')}</DialogTitle>
              <DialogClose />
            </DialogHeader>
            <DialogDescription>{i18nT('chat.feedback_notice')}</DialogDescription>
            <form className="mt-4 grid gap-4" onSubmit={handleSubmit}>
              <div className="grid gap-1.5">
                <label className="text-ui-headline text-ink" htmlFor="feedback-description">
                  {i18nT('chat.feedback_description_label')}
                  <span className="ml-1 text-danger">*</span>
                </label>
                <div className="relative">
                  <Textarea
                    id="feedback-description"
                    className="min-h-28 resize-y pb-6"
                    maxLength={maxDescriptionLength}
                    placeholder={i18nT('chat.feedback_description_placeholder')}
                    rows={5}
                    aria-invalid={Boolean(validationError)}
                    value={description}
                    onChange={(event) => {
                      setDescription(event.target.value);
                      if (validationError && event.target.value.trim()) setValidationError('');
                    }}
                  />
                  <span className="pointer-events-none absolute right-2.5 bottom-1.5 text-ui-caption tabular-nums text-ink-3">
                    {description.length} / {maxDescriptionLength}
                  </span>
                </div>
                {validationError && (
                  <p className="text-ui-caption text-danger" role="alert">
                    {validationError}
                  </p>
                )}
              </div>

              <div className="grid gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ui-headline text-ink">
                    {i18nT('chat.feedback_screenshots_label')}
                  </span>
                  <span className="text-ui-caption tabular-nums text-ink-3">
                    {images.length}/{maxImages}
                  </span>
                </div>
                <p className="text-ui-callout text-ink-2">
                  {i18nT('chat.feedback_screenshots_hint')}
                </p>
                <div className="mt-1 flex flex-wrap gap-2">
                  {images.map((image, index) => (
                    <div
                      key={`${image.name}-${index}`}
                      className="relative size-24 overflow-hidden rounded-control bg-inset shadow-hairline"
                    >
                      <img
                        alt={image.name}
                        className="size-full object-cover"
                        src={image.previewUrl}
                      />
                      <button
                        aria-label={i18nT('chat.feedback_remove_image')}
                        className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-surface text-ink shadow-btn"
                        type="button"
                        onClick={() => {
                          setImages((prev) => prev.filter((_, idx) => idx !== index));
                          if (imageError) setImageError('');
                        }}
                      >
                        <XMarkIcon className="size-3.5" />
                      </button>
                    </div>
                  ))}
                  {images.length < maxImages && (
                    <button
                      className="flex size-24 flex-col items-center justify-center gap-1 rounded-control border border-dashed border-line-strong bg-field text-ui-caption text-ink-2 transition-[background-color] duration-fast hover:bg-hover hover:text-ink"
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <PlusIcon className="size-5" />
                      <span>{i18nT('chat.feedback_upload_image')}</span>
                    </button>
                  )}
                </div>
                {imageError && (
                  <p className="text-ui-caption text-danger" role="alert">
                    {imageError}
                  </p>
                )}
                <input
                  ref={fileInputRef}
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  className="hidden"
                  multiple
                  type="file"
                  onChange={(event) => {
                    const selected = Array.from(event.target.files ?? []);
                    event.target.value = '';
                    void appendFiles(selected);
                  }}
                />
              </div>

              <div className="grid gap-1.5">
                <label className="text-ui-headline text-ink" htmlFor="feedback-contact">
                  {i18nT('chat.feedback_contact_label')}
                </label>
                <Input
                  id="feedback-contact"
                  maxLength={maxContactLength}
                  placeholder={i18nT('chat.feedback_contact_placeholder')}
                  value={contact}
                  onChange={(event) => setContact(event.target.value)}
                />
                <p className="text-ui-caption text-ink-2">{i18nT('chat.feedback_contact_hint')}</p>
              </div>

              <DialogFooter className="mt-2 items-center justify-between">
                <Button size="sm" variant="ghost" onClick={() => setView('history')}>
                  <QuestionMarkCircleIcon />
                  {i18nT('chat.feedback_my_feedback')}
                </Button>
                <div className="flex items-center gap-2">
                  <Button
                    disabled={submit.isPending}
                    variant="secondary"
                    onClick={() => handleOpenChange(false)}
                  >
                    {i18nT('chat.feedback_cancel')}
                  </Button>
                  <Button
                    disabled={submit.isPending || !description.trim()}
                    type="submit"
                    variant="default"
                  >
                    {submit.isPending
                      ? i18nT('chat.feedback_submitting')
                      : i18nT('chat.feedback_submit')}
                  </Button>
                </div>
              </DialogFooter>
            </form>
          </>
        ) : (
          <>
            <DialogHeader>
              <div className="flex items-center gap-2">
                <IconButton
                  aria-label={i18nT('chat.feedback_back')}
                  size="sm"
                  title={i18nT('chat.feedback_back')}
                  onClick={() => {
                    setExpandedId(null);
                    setView('form');
                  }}
                >
                  <ArrowLeftIcon />
                </IconButton>
                <DialogTitle>{i18nT('chat.feedback_my_feedback')}</DialogTitle>
              </div>
              <DialogClose />
            </DialogHeader>
            <div className="mt-4 min-w-0">
              {storeItems.length === 0 ? (
                <Card>
                  <EmptyState icon={ClockIcon} title={i18nT('chat.feedback_empty')} />
                </Card>
              ) : (
                <Card>
                  <ul className="max-h-96 divide-y divide-line overflow-y-auto">
                    {storeItems.map((item) => {
                      const expanded = expandedId === item.id;
                      return (
                        <li
                          key={item.id}
                          className="grid min-w-0 gap-2 px-card-ui py-3 transition-colors duration-base hover:bg-hover"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <time
                              className="text-ui-headline text-ink tabular-nums"
                              dateTime={item.createdAt}
                            >
                              {formatFeedbackDate(item.createdAt)}
                            </time>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <span
                                className={cn(
                                  'text-ui-body',
                                  item.status === 'failed' ? 'text-danger' : 'text-ink-2',
                                )}
                              >
                                {statusLabel(item)}
                              </span>
                              {item.status === 'failed' && (
                                <Button
                                  disabled={retry.isPending}
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => retry.mutate(item.id)}
                                >
                                  <ArrowPathIcon />
                                  {i18nT('chat.feedback_retry')}
                                </Button>
                              )}
                              <IconButton
                                aria-label={i18nT('chat.feedback_delete')}
                                disabled={remove.isPending}
                                size="sm"
                                title={i18nT('chat.feedback_delete')}
                                onClick={() => remove.mutate(item.id)}
                              >
                                <TrashIcon />
                              </IconButton>
                            </div>
                          </div>
                          <button
                            type="button"
                            aria-expanded={expanded}
                            className={cn(
                              'min-w-0 cursor-pointer text-left text-ui-body text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-ink',
                              expanded
                                ? 'whitespace-pre-wrap wrap-anywhere'
                                : 'overflow-hidden whitespace-nowrap mask-r-from-80%',
                            )}
                            onClick={() => setExpandedId(expanded ? null : item.id)}
                          >
                            {item.description}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </Card>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
