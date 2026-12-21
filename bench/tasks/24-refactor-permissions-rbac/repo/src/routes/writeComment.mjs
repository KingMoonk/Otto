export function handleWriteComment(user, doc) {
  if (user?.role === 'admin' || user?.role === 'editor') return { status: 200, posted: true };
  return { status: 403 };
}
