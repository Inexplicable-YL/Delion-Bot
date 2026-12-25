import { expect, it } from 'vitest';
import {
  CapabilityChanges,
  PublicationRevision,
} from '../../../../../../src/core/agent/turn/assembly/capabilities/revision';
it('revokes leases immediately on connector replacement without reviving a prior revision', () => {
  const changes = new CapabilityChanges();
  const publication = new PublicationRevision();
  const first = publication.current(changes.signal);
  expect(publication.current(changes.signal)).toBe(first);
  changes.advance();
  expect(first.aborted).toBe(true);
  const next = publication.current(changes.signal);
  expect(next.aborted).toBe(false);
  publication.replace();
  expect(next.aborted).toBe(true);
  expect(changes.signal().aborted).toBe(false);
  expect(publication.current(changes.signal).aborted).toBe(false);
});
