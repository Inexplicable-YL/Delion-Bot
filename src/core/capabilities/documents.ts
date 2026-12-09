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
  python: string;
  script: string;
  input: string;
  output: string;
}

export interface DocumentReader {
  skill: string;
  dependency(): SkillDependency;
  verify(): Promise<void>;
  prepare(
    writeInput: (path: string) => Promise<void>,
    sessionId?: string,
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
      'Install the document-reading components in Settings › Skills.',
      '请先在设置 › Skills 安装文档读取组件',
    );
  return current;
}
