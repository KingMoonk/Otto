export function handleReadDoc(user, doc) {
  if (!user) return { status: 403 };
  if (user.role === 'admin' || user.role === 'editor' || user.role === 'viewer') {
    return { status: 200, doc };
  }
  return { status: 403 };
}
