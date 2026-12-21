const ROLE_PERMS = {
  admin: ['*'],
  editor: ['docs:read', 'docs:write', 'comments:write'],
  viewer: ['docs:read'],
};

function matchesPerm(pattern, action) {
  if (pattern === '*' || pattern === action) return true;
  if (pattern.endsWith(':*')) {
    const prefix = pattern.slice(0, -1);
    return action.startsWith(prefix);
  }
  return false;
}

export function canAccess(user, action, resource = null) {
  if (!user || !action) return false;
  const denies = Array.isArray(user.deny) ? user.deny : [];
  if (denies.some((p) => matchesPerm(p, action))) return false;

  const allows = [
    ...(ROLE_PERMS[user.role] || []),
    ...(Array.isArray(user.allow) ? user.allow : []),
  ];
  if (allows.some((p) => matchesPerm(p, action))) return true;

  if (
    resource &&
    resource.ownerId &&
    resource.ownerId === user.id &&
    (action === 'docs:write' || action === 'docs:delete')
  ) {
    return true;
  }
  return false;
}
