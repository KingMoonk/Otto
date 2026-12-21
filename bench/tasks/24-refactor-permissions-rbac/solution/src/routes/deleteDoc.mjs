import { canAccess } from '../security/policy.mjs';

export function handleDeleteDoc(user, doc) {
  return canAccess(user, 'docs:delete', doc) ? { status: 200, deleted: true } : { status: 403 };
}
