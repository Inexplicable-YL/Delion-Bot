import { describe, expect, it } from 'vitest';
import {
  escalationTarget,
  isDeniedOutput,
  SandboxEscalationError,
} from '../../../../src/core/agent/sandbox/confine';

describe('sandbox escalation', () => {
  it('没有参数时不升级', () => {
    expect(escalationTarget('workspace-write')).toBeUndefined();
  });

  it('只允许严格更宽的目标', () => {
    expect(escalationTarget('read-only', 'workspace-write', '需要写入工作区')).toBe(
      'workspace-write',
    );
    expect(escalationTarget('read-only', 'danger-full-access', '需要写入工作区外')).toBe(
      'danger-full-access',
    );
    expect(escalationTarget('workspace-write', 'danger-full-access', '需要访问工作区外')).toBe(
      'danger-full-access',
    );
    expect(() => escalationTarget('workspace-write', 'read-only', '更窄')).toThrowError(
      /is not wider/,
    );
    expect(() => escalationTarget('danger-full-access', 'workspace-write', '更窄')).toThrowError(
      /is not wider/,
    );
  });

  it('参数必须成对且理由非空', () => {
    expect(() => escalationTarget('read-only', 'workspace-write')).toThrowError(
      SandboxEscalationError,
    );
    expect(() => escalationTarget('read-only', undefined, '只有理由')).toThrowError(
      SandboxEscalationError,
    );
    expect(() => escalationTarget('read-only', 'workspace-write', '   ')).toThrowError(
      'justification must be a non-empty sentence',
    );
  });

  it('识别后端拒绝写入的输出', () => {
    expect(isDeniedOutput('Access is denied.', ['access is denied'])).toBe(true);
    expect(isDeniedOutput('Read-only file system', ['read-only file system'])).toBe(true);
    expect(isDeniedOutput('command not found', ['access is denied'])).toBe(false);
  });
});
