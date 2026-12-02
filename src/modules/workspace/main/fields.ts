import { z } from 'zod';

export const idSchema = z.string().uuid();
export const nameSchema = z.string().trim().min(1).max(200);
export const entryColumns =
  'id, parent_id AS parentId, name, kind, remote_id AS remoteId, updated_at AS updatedAt';
