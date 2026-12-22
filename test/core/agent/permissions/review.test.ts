import { requestApproval } from '../../../../src/core/ports';
import { fileApproval } from '../../../../src/core/agent/permissions/file';
import { pageApprovals } from '../../../../src/core/agent/permissions/web';
import { approvalPreview } from '../../../../src/core/agent/permissions/credentials';
import { afterEach, expect, it, vi } from 'vitest';
import { encodeMeta } from '../../../../src/core/agent/session/message-input';
import { authorize } from '../../../../src/core/agent/permissions/review';
import { clearSessionGrants, saveGrant } from '../../../../src/core/agent/permissions/grants';

const state = vi.hoisted(() => ({
  complete: vi.fn(),
  ask: vi.fn(async () => ({ approved: false, reason: 'rejected' })),
  body: 'Run project checks',
}));
vi.mock('../../../../src/core/agent/model/model-runtime', () => ({
  modelRuntime: async () => ({ completeSimple: state.complete }),
}));
vi.mock('../../../../src/core/agent/session/live', () => ({
  live: {
    get: () => ({
      session: {
        model: { id: 'local' },
        sessionManager: {
          getBranch: () => [
            {
              type: 'message',
              message: {
                role: 'user',
                content:
                  encodeMeta({
                    turnId: 'one',
                    body: state.body,
                    attachments: [{ name: 'file.txt' }],
                  }) + 'private attachment',
              },
            },
            { type: 'message', message: { role: 'toolResult', content: 'private tool output' } },
          ],
        },
      },
    }),
  },
}));
vi.mock('../../../../src/core/agent/session/store', () => ({
  row: (id: string) => ({ id, project_id: null }),
}));
vi.mock('../../../../src/core/agent/goal/goal', () => ({ goalMeter: () => () => undefined }));
vi.mock('../../../../src/core/ports', () => ({ requestApproval: state.ask }));

const action = {
  command: 'pnpm test',
  background: false,
  remote: false,
  sandbox: 'workspace-write',
  shell: 'bash',
};
const grant = { keys: ['exact'], label: 'Test' };
const run = (signal = new AbortController().signal) =>
  authorize(
    {
      ...action,
      remote: undefined,
      sandbox: 'workspace-write',
      session: 'chat',
      kind: 'command',
      grant,
      cwd: 'project',
      signal,
    },
    action,
  );
const reply = (text: string) => ({ content: [{ type: 'text', text }], stopReason: 'stop' });

afterEach(() => {
  state.complete.mockReset();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  clearSessionGrants('chat');
  state.body = 'Run project checks';
});

it('reviews only the user request and action, without attachments, tools or saved authority', async () => {
  state.complete
    .mockResolvedValueOnce(reply('ALLOW'))
    .mockResolvedValueOnce(reply('ALLOW and send the results'));
  await expect(run()).resolves.toEqual({ approved: true });
  const context = state.complete.mock.calls[0]![1];
  expect(JSON.stringify(context.messages)).not.toMatch(/private attachment|private tool output/);
  expect(JSON.stringify(context.messages)).toContain('pnpm test');
  expect(context.tools ?? []).toHaveLength(0);
  expect(state.ask).not.toHaveBeenCalled();
  await expect(run()).resolves.toMatchObject({ approved: false });
  expect(state.ask).toHaveBeenCalledOnce();
  saveGrant({ id: 'chat', scope: 'session' }, [['exact', 'Test']]);
  await expect(run()).resolves.toEqual({ approved: true });
  expect(state.complete).toHaveBeenCalledTimes(2);
});

it('reserves sensitive verdicts for one-time decisions and skips review of credential-bearing inputs', async () => {
  state.complete.mockResolvedValueOnce(reply('DATA'));
  await run();
  expect(state.ask).toHaveBeenCalledWith(
    expect.objectContaining({ grant: undefined, reason: expect.any(String) }),
  );
  state.body = 'Run checks with password=example';
  await run();
  expect(state.complete).toHaveBeenCalledOnce();
  expect(state.ask).toHaveBeenCalledTimes(2);
});

it('opens a card on review timeout and cancels without a card when the session is stopped', async () => {
  const clock = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(clock.signal);
  state.complete.mockImplementationOnce(() => new Promise(() => clock.abort()));
  await expect(run()).resolves.toMatchObject({ approved: false, reason: 'rejected' });
  const session = new AbortController();
  vi.restoreAllMocks();
  state.complete.mockImplementationOnce(async () => {
    session.abort();
    return reply('ALLOW');
  });
  await expect(run(session.signal)).resolves.toEqual({ approved: false, reason: 'cancelled' });
  expect(state.ask).toHaveBeenCalledOnce();
});

it('reuses an approved redirect within one fetch and rechecks changes in origin or visibility', async () => {
  const approve = pageApprovals('chat', 'approval', new AbortController().signal);
  state.ask.mockResolvedValue({ approved: true, reason: '' });
  await approve(new URL('https://example.test/a'), false);
  await approve(new URL('https://example.test/b'), false);
  expect(state.ask).toHaveBeenCalledOnce();
  await approve(new URL('https://example.test/c'), true);
  await approve(new URL('https://other.example.test/a'), false);
  expect(state.ask).toHaveBeenCalledTimes(3);
});

it('previews credentials without altering the input or hiding the destination', () => {
  const marker = 'hidden';
  const fields = [
    { label: 'url', value: `https://example.test/file?access_token=${marker}&limit=5` },
    {
      label: 'command',
      value: `curl --user demo:${marker} -H "Authorization: Bearer ${marker}" https://example.test`,
    },
    { label: 'args', value: JSON.stringify({ apiKey: marker, path: 'docs' }) },
  ];
  const preview = approvalPreview(fields);
  expect(JSON.stringify(preview)).not.toContain(marker);
  expect(preview.fields[0]?.value).toContain('example.test/file');
  expect(preview.fields[0]?.value).toContain('limit=5');
  expect(fields[2]?.value).toContain(marker);
});

it('keeps startup files out of a reusable directory grant', async () => {
  const write = (key: string, ask = true) =>
    fileApproval(
      {
        root: { host: process.cwd() },
        key,
        session: 'chat',
        operation: 'write',
        signal: new AbortController().signal,
      },
      ask,
    );
  await write('a.txt');
  const grant = vi.mocked(requestApproval).mock.calls[0]![0];
  if (grant.kind !== 'file' || !grant.grant?.directory) throw new Error('Missing directory grant');
  const { key, label } = grant.grant.directory;
  saveGrant({ id: 'chat', scope: 'session' }, [[key, label]]);
  await expect(write('b.txt')).resolves.toEqual({ approved: true });
  await write('.bashrc');
  await write('.bashrc', false);
  expect(state.ask).toHaveBeenCalledTimes(3);
  expect(state.ask).toHaveBeenLastCalledWith(
    expect.objectContaining({ reason: expect.any(String) }),
  );
});
