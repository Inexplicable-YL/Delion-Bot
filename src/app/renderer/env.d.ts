import type { NisyroApi } from '../preload/api';

declare global {
  interface Window {
    nisyro?: NisyroApi;
  }
}
