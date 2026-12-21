import { canAccess } from '../security/policy.mjs';

export function handleReadDoc(user, doc) {
  return canAccess(user, 'docs:read', doc) ? { status: 200, doc } : { status: 403 };
}
