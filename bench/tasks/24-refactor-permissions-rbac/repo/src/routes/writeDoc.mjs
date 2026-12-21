export function handleWriteDoc(user, doc) {
  if (user?.role === 'admin' || user?.role === 'editor') return { status: 200, saved: true };
  return { status: 403 };
}
