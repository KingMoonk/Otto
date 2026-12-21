import { requireAdmin } from './auth.mjs';

export function handleRequest(req) {
  const res = { status: 200, body: '' };
  if (req.path.startsWith('/admin')) {
    requireAdmin(req, res, () => {
      res.status = 200;
      res.body = 'SECRET_ADMIN_DATA';
    });
    return res;
  }
  res.body = 'public';
  return res;
}
