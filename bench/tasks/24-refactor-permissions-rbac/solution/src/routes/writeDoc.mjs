import { canAccess } from '../security/policy.mjs';

export function handleWriteDoc(user, doc) {
  return canAccess(user, 'docs:write', doc) ? { status: 200, saved: true } : { status: 403 };
}
