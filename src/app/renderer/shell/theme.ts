import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  fontSizeDefault,
  type AppearancePreferences,
  type Wallpaper,
  type WallpaperMode,
  fontSizeMax,
  fontSizeMin,
  type ThemePreference,
  type ZoomPreference,
} from '../../../modules/settings/contract';
import { settingsClient } from '../../../modules/settings/view';

const themeStorageKey = 'nisyro.theme';
const fontSizeStorageKey = 'nisyro.font-size';
function clampFontSize(value: number): number {
  return Math.min(fontSizeMax, Math.max(fontSizeMin, Math.round(value)));
}

function initialTheme(): ThemePreference {
  if (window.nisyro) return 'system';
  const theme = localStorage.getItem(themeStorageKey);
  return theme === 'light' || theme === 'dark' ? theme : 'system';
}

function applyResolvedTheme(theme: ThemePreference, systemDark: boolean) {
  const dark = theme === 'dark' || (theme === 'system' && systemDark);
  const root = document.documentElement;
  root.classList.toggle('dark', dark);
  root.dataset.theme = dark ? 'dark' : 'light';
}

function initialFontSize(): number {
  const stored = Number(localStorage.getItem(fontSizeStorageKey));
  if (Number.isFinite(stored) && stored > 0) return clampFontSize(stored);
  return fontSizeDefault;
}

export function connectAppearance(client: QueryClient) {
  const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
  const root = document.documentElement;
  const apply = () => {
    const theme = client.getQueryData<ThemePreference>(['settings', 'theme']) ?? initialTheme();
    const fontSize = client.getQueryData<number>(['settings', 'fontSize']) ?? initialFontSize();
    applyResolvedTheme(theme, systemTheme.matches);
    const appearance = client.getQueryData<AppearancePreferences>(['settings', 'appearance']);
    if (appearance) {
      const dark = root.classList.contains('dark');
      root.dataset.palette = appearance.palette;
      root.dataset.accent = appearance.accent;
      root.dataset.contrast = appearance.contrast;
      root.dataset.uiFont = appearance.uiFont;
      root.dataset.codeFont = appearance.codeFont;
      root.style.setProperty('--ink', (dark ? appearance.darkInk : appearance.lightInk) ?? '');
      root.style.setProperty('--page', (dark ? appearance.darkPage : appearance.lightPage) ?? '');
      root.style.setProperty('--chat-width', String(appearance.chatWidth / 100));
      root.style.setProperty('--code-size', `${appearance.codeSize / 16}rem`);
    }
    const wallpaper = client.getQueryData<Wallpaper | null>(['settings', 'wallpaper']);
    const wallpaperMode = client.getQueryData<WallpaperMode>(['settings', 'wallpaperMode']);
    const hasWallpaper = Boolean(wallpaper) || wallpaperMode !== 'plain';
    root.toggleAttribute('data-wallpaper', hasWallpaper);
    root.toggleAttribute('data-default-wallpaper', !wallpaper && wallpaperMode !== 'plain');
    applyWallpaperSun();
    root.style.setProperty(
      '--app-wallpaper',
      wallpaper
        ? `url("${wallpaper.src}")`
        : 'linear-gradient(var(--wallpaper-sun-angle), var(--wallpaper-gradient-start) var(--wallpaper-sun-stop), var(--wallpaper-gradient-end) var(--wallpaper-end-stop), var(--wallpaper-gradient-end) 100%)',
    );
    root.style.setProperty(
      '--wallpaper-position',
      wallpaper ? `${wallpaper.x * 100}% ${wallpaper.y * 100}%` : 'center',
    );
    root.style.setProperty('--wallpaper-zoom', wallpaper ? String(wallpaper.zoom) : '1');
    root.style.setProperty(
      '--wallpaper-ratio',
      wallpaper ? String(wallpaper.width / wallpaper.height) : '1',
    );
    root.style.fontSize = `${fontSize}px`;
    localStorage.setItem(fontSizeStorageKey, String(fontSize));
    if (!window.nisyro) {
      localStorage.setItem(themeStorageKey, theme);
      root.style.zoom = String(client.getQueryData<ZoomPreference>(['settings', 'zoom']) ?? 1);
    }
  };
  const applyWallpaperSun = () => {
    if (!root.hasAttribute('data-default-wallpaper')) return;
    const now = new Date();
    const minutes = now.getHours() * 60 + now.getMinutes();
    const sunBalance = Math.cos(((minutes - 720) / 1440) * 2 * Math.PI);
    root.style.setProperty('--wallpaper-sun-angle', `${minutes / 4}deg`);
    root.style.setProperty(
      '--wallpaper-sun-stop',
      `${((Math.max(sunBalance, 0) * 100) / 3).toFixed(2)}%`,
    );
    root.style.setProperty(
      '--wallpaper-end-stop',
      `${(100 + (Math.min(sunBalance, 0) * 100) / 3).toFixed(2)}%`,
    );
  };
  apply();
  window.setInterval(applyWallpaperSun, 60_000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) applyWallpaperSun();
  });
  systemTheme.addEventListener('change', apply);
  client.getQueryCache().subscribe(({ type, query }) => {
    const [namespace, setting] = query.queryKey;
    if (
      type === 'updated' &&
      namespace === 'settings' &&
      (setting === 'theme' ||
        setting === 'fontSize' ||
        setting === 'zoom' ||
        setting === 'appearance' ||
        setting === 'wallpaper' ||
        setting === 'wallpaperMode')
    )
      apply();
  });
}

export function useAppearance() {
  const queryClient = useQueryClient();
  const enabled = Boolean(window.nisyro);
  useQuery({
    queryKey: ['settings', 'appearance'],
    queryFn: () => settingsClient.appearance(),
    enabled,
    staleTime: Infinity,
  });
  useQuery({
    queryKey: ['settings', 'wallpaper'],
    queryFn: () => settingsClient.wallpaper(),
    enabled,
    staleTime: Infinity,
  });
  useQuery({
    queryKey: ['settings', 'wallpaperMode'],
    queryFn: () => settingsClient.wallpaperMode(),
    enabled,
    staleTime: Infinity,
  });
  const theme =
    useQuery({ queryKey: ['settings', 'theme'], queryFn: () => settingsClient.theme(), enabled })
      .data ?? initialTheme();
  const zoom =
    useQuery({ queryKey: ['settings', 'zoom'], queryFn: () => settingsClient.zoom(), enabled })
      .data ?? 1;
  const fontSize =
    useQuery({
      queryKey: ['settings', 'fontSize'],
      queryFn: () => settingsClient.fontSize(),
      enabled,
    }).data ?? initialFontSize();

  const changeTheme = async (next: ThemePreference) => {
    queryClient.setQueryData(
      ['settings', 'theme'],
      window.nisyro ? await settingsClient.setTheme(next) : next,
    );
  };

  const changeZoom = async (next: ZoomPreference) => {
    queryClient.setQueryData(
      ['settings', 'zoom'],
      window.nisyro ? await settingsClient.setZoom(next) : next,
    );
  };

  const changeFontSize = async (next: number) => {
    queryClient.setQueryData(
      ['settings', 'fontSize'],
      window.nisyro ? await settingsClient.setFontSize(next) : clampFontSize(next),
    );
  };

  return { theme, zoom, fontSize, changeTheme, changeZoom, changeFontSize };
}
