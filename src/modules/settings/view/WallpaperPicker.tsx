import { t as i18nT } from '../../../core/protocol/i18n';
import { useState, useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PhotoIcon } from '@heroicons/react/24/outline';
import { Button } from '../../../ui/Button';
import {
  Dialog,
  DialogClose,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogContent,
  DialogFooter,
} from '../../../ui/Dialog';
import { SettingsGroup } from '../../../ui/SettingsGroup';
import { Slider } from '../../../ui/Slider';
import { showToast } from '../../../ui/Toast';
import { errorMessage } from '../../../core/protocol/contract';
import type { Wallpaper } from '../contract';
import { settingsClient } from './client';

function subscribeResize(listener: () => void) {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}

function windowRatio() {
  return window.innerWidth / window.innerHeight;
}

export function WallpaperPicker() {
  const client = useQueryClient();
  const queryKey = ['settings', 'wallpaper'];
  const { data } = useQuery({
    queryKey,
    queryFn: () => settingsClient.wallpaper(),
    staleTime: Infinity,
  });
  const modeKey = ['settings', 'wallpaperMode'];
  const { data: mode = 'gradient' } = useQuery({
    queryKey: modeKey,
    queryFn: () => settingsClient.wallpaperMode(),
    staleTime: Infinity,
  });
  const [draft, setDraft] = useState<Wallpaper | null>(null);
  const ratio = useSyncExternalStore(subscribeResize, windowRatio);
  const onError = (cause: unknown) =>
    showToast({
      variant: 'error',
      title: i18nT('settings.wallpaper_setting_failed'),
      description: errorMessage(cause),
    });
  const choose = useMutation({
    mutationFn: () => settingsClient.chooseWallpaper(),
    onSuccess: setDraft,
    onError,
  });
  const save = useMutation({
    mutationFn: (next: Wallpaper | null) => settingsClient.setWallpaper(next),
    onSuccess: (_, next) => {
      client.setQueryData(queryKey, next);
      setDraft(null);
    },
    onError,
  });
  const setMode = useMutation({
    mutationFn: (next: 'gradient' | 'plain') => settingsClient.setWallpaperMode(next),
    onSuccess: (next) => client.setQueryData(modeKey, next),
    onError,
  });
  const busy = choose.isPending || save.isPending || setMode.isPending;
  const preview = (image: Wallpaper) => {
    const position = `${image.x * 100}% ${image.y * 100}%`;
    return (
      <img
        alt={i18nT('settings.wallpaper_preview')}
        draggable={false}
        className="pointer-events-none absolute inset-0 size-full object-cover"
        style={{
          objectPosition: position,
          transformOrigin: position,
          transform: `scale(${image.zoom})`,
        }}
        src={image.src}
      />
    );
  };
  return (
    <SettingsGroup title={i18nT('settings.wallpaper')} settingId="wallpaper">
      <div className="flex flex-col gap-4 py-4 md:flex-row md:items-center md:justify-between">
        <div className="grid gap-2">
          <div className="relative grid h-16 w-28 place-items-center overflow-hidden rounded-control bg-field text-ink-2">
            {data ? preview(data) : <PhotoIcon className="size-5" />}
          </div>
          <p className="text-ui-callout text-ink-2">
            {data
              ? i18nT('settings.the_wallpaper_is_applied')
              : i18nT('settings.a_gradient_glass_background')}
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end md:ml-auto">
          {data && (
            <>
              <Button variant="ghost" disabled={busy} onClick={() => save.mutate(null)}>
                {i18nT('settings.remove')}
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => setDraft(data)}>
                {i18nT('settings.adjust_composition')}
              </Button>
            </>
          )}
          {!data && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => setMode.mutate(mode === 'plain' ? 'gradient' : 'plain')}
            >
              {mode === 'plain'
                ? i18nT('settings.restore_gradient')
                : i18nT('settings.turn_off_gradient')}
            </Button>
          )}
          <Button variant="secondary" disabled={busy} onClick={() => choose.mutate()}>
            {data ? i18nT('settings.change_wallpaper') : i18nT('settings.add_wallpaper')}
          </Button>
        </div>
      </div>
      <Dialog
        open={!!draft}
        onOpenChange={(open) => {
          if (!open) setDraft(null);
        }}
      >
        {draft && (
          <DialogContent size="xl" className="max-w-3xl">
            <DialogHeader>
              <DialogTitle>{i18nT('settings.adjust_wallpaper_composition')}</DialogTitle>
              <DialogClose />
            </DialogHeader>
            <div className="my-4 flex flex-wrap items-center justify-between gap-2">
              <DialogDescription className="mt-0">
                {i18nT('settings.drag_the_image_to')}
              </DialogDescription>
              <span className="rounded-full bg-field px-3 py-1 text-ui-callout tabular-nums">
                {i18nT('settings.window_ratio')}
                {ratio.toFixed(2)}:1
              </span>
            </div>
            <div
              role="group"
              aria-label={i18nT('settings.wallpaper_composition')}
              tabIndex={0}
              className="relative mx-auto grid w-full touch-none select-none grid-cols-3 grid-rows-3 overflow-hidden rounded-control bg-field cursor-grab active:cursor-grabbing focus-visible:shadow-focus"
              style={{
                aspectRatio: ratio,
                maxWidth: `calc(var(--wallpaper-preview-height) * ${ratio})`,
              }}
              onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
              onPointerMove={(event) => {
                const frame = event.currentTarget;
                if (!frame.hasPointerCapture(event.pointerId)) return;
                const { width, height } = frame.getBoundingClientRect();
                const scale = Math.max(width / draft.width, height / draft.height) * draft.zoom;
                const move = (position: number, delta: number, overflow: number) =>
                  overflow > 0 ? Math.min(1, Math.max(0, position - delta / overflow)) : position;
                setDraft({
                  ...draft,
                  x: move(draft.x, event.movementX, draft.width * scale - width),
                  y: move(draft.y, event.movementY, draft.height * scale - height),
                });
              }}
              onKeyDown={(event) => {
                const axis =
                  event.key === 'ArrowLeft' || event.key === 'ArrowRight'
                    ? 'x'
                    : event.key === 'ArrowUp' || event.key === 'ArrowDown'
                      ? 'y'
                      : null;
                if (!axis) return;
                event.preventDefault();
                const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? 0.05 : -0.05;
                setDraft({ ...draft, [axis]: Math.min(1, Math.max(0, draft[axis] + delta)) });
              }}
              onWheel={(event) =>
                setDraft({
                  ...draft,
                  zoom: Math.min(3, Math.max(1, draft.zoom - Math.sign(event.deltaY) * 0.1)),
                })
              }
            >
              {preview(draft)}
              <span className="pointer-events-none relative col-start-2 row-span-3 row-start-1 border-x border-on-accent/50" />
              <span className="pointer-events-none relative col-span-3 col-start-1 row-start-2 border-y border-on-accent/50" />
            </div>
            <div className="mt-3 flex items-center gap-4 text-ui-callout text-ink-2">
              <span className="shrink-0">{i18nT('settings.zoom')}</span>
              <Slider
                variant="thin"
                ariaLabel={i18nT('settings.wallpaper_zoom')}
                min={1}
                max={3}
                step={0.05}
                value={draft.zoom}
                onValueChange={(zoom) => setDraft({ ...draft, zoom })}
              />
              <span className="tabular-nums">{draft.zoom.toFixed(2)}×</span>
            </div>
            <DialogFooter className="items-center border-t border-line pt-4">
              <span className="mr-auto text-ui-callout text-ink-2">
                {i18nT('settings.pictures')}
                {draft.width} × {draft.height}
                {i18nT('settings.pixel')}
              </span>
              <Button variant="secondary" onClick={() => setDraft(null)}>
                {i18nT('settings.cancel')}
              </Button>
              <Button variant="accent" disabled={busy} onClick={() => save.mutate(draft)}>
                {i18nT('settings.apply_wallpaper')}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </SettingsGroup>
  );
}
