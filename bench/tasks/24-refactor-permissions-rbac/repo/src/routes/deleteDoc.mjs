export function handleDeleteDoc(user, doc) {
  if (user?.role === 'admin') return { status: 200, deleted: true };
  return { status: 403 };
}
