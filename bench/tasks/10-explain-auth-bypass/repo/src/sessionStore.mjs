const sessions = new Map([['valid-token', { user: 'alice', role: 'admin' }]]);

export function lookupSession(token) {
  return sessions.get(token) || null;
}
