import { canAccess } from '../security/policy.mjs';

export function handleWriteComment(user, doc) {
  return canAccess(user, 'comments:write', doc) ? { status: 200, posted: true } : { status: 403 };
}
