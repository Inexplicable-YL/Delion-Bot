import { expect, it, vi } from 'vitest';
import {
  closeHelper,
  helperStates,
  setConnectorForTesting,
} from '../../../../src/core/remote/helper';
import { remotesModule } from '../../../../src/modules/remotes';
import * as api from '../../../../src/modules/remotes/main/api';

it('starts saved connections without opening a project and reports failures independently', async () => {
  const saved = ['lab', 'build'].map((host) => ({
    id: host,
    host,
    label: host,
    port: null,
    keyPath: null,
    createdAt: '2026-01-01T00:00:00Z',
  }));
  const list = vi.spyOn(api, 'listRemotes').mockReturnValue(saved);
  const pending = Promise.withResolvers<never>();
  setConnectorForTesting(async ({ host }) => {
    if (host === 'lab') throw new Error('offline');
    return pending.promise;
  });
  try {
    remotesModule.start?.();
    await vi.waitFor(() =>
      expect(helperStates()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ destination: 'lab', state: 'unavailable' }),
          expect.objectContaining({ destination: 'build', state: 'connecting' }),
        ]),
      ),
    );
  } finally {
    closeHelper();
    pending.reject(new Error('closed'));
    setConnectorForTesting(null);
    list.mockRestore();
  }
});
