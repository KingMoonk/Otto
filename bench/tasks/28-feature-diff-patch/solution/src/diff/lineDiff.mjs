function splitLines(text) {
  if (!text) return [];
  return String(text).replace(/\r\n/g, '\n').split('\n');
}

export function computeLineDiff(oldText, newText) {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      ops.push({ op: 'equal', line: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ op: 'delete', line: a[i] });
      i++;
    } else {
      ops.push({ op: 'insert', line: b[j] });
      j++;
    }
  }
  while (i < m) ops.push({ op: 'delete', line: a[i++] });
  while (j < n) ops.push({ op: 'insert', line: b[j++] });
  return ops;
}

export function applyLineDiff(oldText, ops) {
  const src = splitLines(oldText);
  let idx = 0;
  const out = [];
  for (const step of ops) {
    if (step.op === 'equal') {
      if (idx >= src.length || src[idx] !== step.line) {
        const err = new Error(`Context mismatch at line ${idx + 1}`);
        err.name = 'PatchConflictError';
        throw err;
      }
      out.push(src[idx++]);
    } else if (step.op === 'delete') {
      if (idx >= src.length || src[idx] !== step.line) {
        const err = new Error(`Delete mismatch at line ${idx + 1}`);
        err.name = 'PatchConflictError';
        throw err;
      }
      idx++;
    } else if (step.op === 'insert') {
      out.push(step.line);
    }
  }
  if (idx !== src.length) {
    const err = new Error('Trailing unmatched lines in source');
    err.name = 'PatchConflictError';
    throw err;
  }
  return out.join('\n');
}
