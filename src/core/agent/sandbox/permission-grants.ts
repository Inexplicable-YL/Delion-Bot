import type { ApprovalGrant } from '../../ports';

export function canRememberFileApproval(
  action: 'create' | 'write' | 'edit' | 'mkdir' | 'delete',
  external: boolean,
) {
  return external ? action === 'create' || action === 'mkdir' : action !== 'delete';
}

export function grantCoversRequest(saved: ReadonlyMap<string, string>, grant: ApprovalGrant) {
  return (
    grant.keys.every((key) => saved.has(key)) ||
    (grant.directory !== undefined && saved.has(grant.directory.key))
  );
}
