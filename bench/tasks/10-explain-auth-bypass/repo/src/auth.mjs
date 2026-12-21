import { lookupSession } from './sessionStore.mjs';

export function requireAdmin(req, res, next) {
  const token = req.headers?.authorization?.replace(/^Bearer\s+/i, '') || '';
  const session = lookupSession(token);
  if (!session || session.role !== 'admin') {
    res.status = 401;
    res.body = 'Unauthorized';
  }
  next();
}
