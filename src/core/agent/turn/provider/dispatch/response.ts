import type { ProviderResponse } from '@earendil-works/pi-ai';
import { types } from 'node:util';
const maxHeaders = 256;
const maxHeaderBytes = 128 * 1024;
function own(headers: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(headers, name);
  return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}
export function snapshotResponse(value: ProviderResponse): ProviderResponse | undefined {
  if (!value || typeof value !== 'object' || types.isProxy(value)) return;
  const status = own(value, 'status');
  if (typeof status !== 'number' || !Number.isInteger(status) || status < 100 || status > 599)
    return;
  const source = own(value, 'headers');
  const headers: Record<string, string> = Object.create(null);
  if (source && typeof source === 'object' && !types.isProxy(source)) {
    let count = 0;
    let remaining = maxHeaderBytes;
    for (const key of Object.keys(source)) {
      if (++count > maxHeaders) break;
      if (key.length > 128 || !/^[a-z0-9_-]+$/i.test(key)) continue;
      const item = own(source, key);
      if (typeof item !== 'string' || item.length > remaining || /[\n\r]/.test(item)) continue;
      remaining -= item.length;
      const name = key.toLowerCase();
      if (headers[name] !== undefined) {
        if (name === 'x-should-retry' && item.toLowerCase().trim() === 'false')
          headers[name] = 'false';
        continue;
      }
      headers[name] = item;
    }
  }
  return { status, headers };
}
export type RetryBarrier = 'account' | 'throttle' | 'provider' | 'unverified';
export function retryBarrier(response: ProviderResponse): RetryBarrier | undefined {
  switch (response.status) {
    case 401:
    case 403:
    case 407:
      return 'account';
    case 429:
      return 'throttle';
  }
  if (response.headers['x-should-retry']?.trim().toLowerCase() === 'false') return 'provider';
}
export class ResponseHistory {
  private received = 0;
  private invalid = 0;
  private interim = 0;
  private success = 0;
  private redirects = 0;
  private rejected = 0;
  private failed = 0;
  private last?: ProviderResponse;
  private barrier?: RetryBarrier;
  record(input: ProviderResponse) {
    this.received++;
    const response = snapshotResponse(input);
    if (!response) {
      this.invalid++;
      this.barrier ??= 'unverified';
      return;
    }
    const status = response.status;
    if (status < 200) {
      this.interim++;
      return;
    }
    this.last = response;
    if (status < 300) this.success++;
    else if (status < 400) this.redirects++;
    else if (status < 500) this.rejected++;
    else this.failed++;
    this.barrier ??= retryBarrier(response);
    return response;
  }
  get current() {
    return this.last;
  }
  get retryBlocked() {
    return this.barrier !== undefined;
  }
  snapshot() {
    return {
      received: this.received,
      interim: this.interim,
      invalid: this.invalid,
      success: this.success,
      redirects: this.redirects,
      rejected: this.rejected,
      failed: this.failed,
      barrier: this.barrier,
      finalStatus: this.last?.status,
    };
  }
}
