import { createHash } from 'node:crypto';
import type { TextCounter } from '../../core/ports';

type Encoding = 'o200k_base' | 'cl100k_base';
const chunkSize = 16_384;
const boundaryWindow = 1024;
const maxDistinctChunks = 32;
const cacheEntries = 8192;

function encodingFor(modelId: string): Encoding {
  return /(?:^|\/)(?:gpt-3\.5-turbo|gpt-35-turbo|gpt-4)(?:$|-(?:turbo|vision|32k|0[0-9]{3}|1[0-9]{3})(?:-|$))/i.test(
    modelId,
  )
    ? 'cl100k_base'
    : 'o200k_base';
}

export class BpeCounter implements TextCounter {
  private readonly counts = new Map<string, number>();

  constructor(
    readonly encoding: Encoding,
    private readonly tokenize: (text: string) => number,
  ) {}

  count(text: string) {
    let tokens = 0;
    let start = 0;
    const distinct =
      text.length > (chunkSize - boundaryWindow) * maxDistinctChunks
        ? new Set<string>()
        : undefined;
    while (start < text.length) {
      let end = Math.min(start + chunkSize, text.length);
      if (end < text.length) {
        const offset = end - boundaryWindow;
        const tail = text.slice(offset, end);
        const line = tail.lastIndexOf('\n');
        const space = tail.lastIndexOf(' ');
        if (line >= 0) end = offset + line + 1;
        else if (space > 0 && /\S/.test(tail[space - 1]!) && /\S/.test(text[offset + space + 1]!))
          end = offset + space;
        else if (/[\ud800-\udbff]/.test(text[end - 1]!)) end--;
        else if (/\d/.test(text[end]!)) {
          let digits = end;
          while (digits > start && /\d/.test(text[digits - 1]!)) digits--;
          end -= (end - digits) % 3;
        }
      }
      const piece = text.slice(start, end);
      const key =
        piece.length <= 64
          ? 's' + piece
          : 'h' + createHash('sha256').update(piece, 'utf16le').digest('base64');
      if (distinct && distinct.add(key).size > maxDistinctChunks) break;
      const known = this.counts.get(key);
      if (known !== undefined) {
        tokens += known;
        this.counts.delete(key);
        this.counts.set(key, known);
      } else {
        let count: number;
        try {
          count = this.tokenize(piece);
        } catch {
          count = 0;
        }
        if (Number.isSafeInteger(count) && count > 0) {
          if (this.counts.size >= cacheEntries)
            this.counts.delete(this.counts.keys().next().value!);
          this.counts.set(key, count);
          tokens += count;
        } else tokens += Buffer.byteLength(piece);
      }
      start = end;
    }
    return tokens + Buffer.byteLength(text.slice(start));
  }
}

export class Tokenizer {
  private readonly ready = new Map<Encoding, TextCounter>();
  private readonly loading = new Map<Encoding, Promise<void>>();

  counter(modelId = '') {
    return this.ready.get(encodingFor(modelId));
  }

  prepare(modelId: string) {
    const encoding = encodingFor(modelId);
    const loading = this.loading.get(encoding);
    if (loading) return loading;
    const module =
      encoding === 'o200k_base'
        ? import('gpt-tokenizer/encoding/o200k_base')
        : import('gpt-tokenizer/encoding/cl100k_base');
    const pending = module
      .then(({ countTokens, setMergeCacheSize }) => {
        setMergeCacheSize(4096);
        const options = { disallowedSpecial: new Set<string>() };
        this.ready.set(encoding, new BpeCounter(encoding, (text) => countTokens(text, options)));
      })
      .catch((error: unknown) => {
        this.loading.delete(encoding);
        console.warn('Unable to load tokenizer', encoding, error);
      });
    this.loading.set(encoding, pending);
    return pending;
  }
}
