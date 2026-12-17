import { join } from 'node:path';
import { LocalizedError } from '../errors';
import { hostPorts } from '../ports';
import type { SkillDependency } from '../protocol/capabilities';

export function documentJobsDirectory(sessionId?: string) {
  const root = join(hostPorts().paths.temp(), 'delion-document-reading');
  return sessionId ? join(root, sessionId) : root;
}

export interface PreparedDocument {
  jobId: string;
  content: string;
  characters: number;
  images: string[];
}

export interface DocumentReader {
  skill: string;
  dependency(): SkillDependency;
  verify(): Promise<void>;
  prepare(
    writeInput: (path: string) => Promise<void>,
    sessionId?: string,
    signal?: AbortSignal,
  ): Promise<PreparedDocument>;
}

let reader: DocumentReader | null = null;

export function registerDocumentReader(next: DocumentReader): void {
  reader = next;
}

export function documentReader(): DocumentReader | null {
  return reader;
}

export function readyDocumentReader(): DocumentReader {
  const current = reader;
  if (current?.dependency().status !== 'ready')
    throw new LocalizedError(
      'Configure the MinerU token for document reading in Settings › Skills.',
      '请先在 设置 › 技能 配置文档读取的 MinerU Token',
    );
  return current;
}
