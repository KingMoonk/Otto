function norm(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '');
}

function globToRegExp(pattern) {
  const p = norm(pattern);
  let rx = '^';
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '*') {
      if (p[i + 1] === '*') {
        if (p[i + 2] === '/') {
          rx += '(?:.*/)?';
          i += 2;
        } else {
          rx += '.*';
          i += 1;
        }
      } else {
        rx += '[^/]*';
      }
    } else if (ch === '?') {
      rx += '[^/]';
    } else if (/[.+^$()|[\]{}\\]/.test(ch)) {
      rx += '\\' + ch;
    } else {
      rx += ch;
    }
  }
  rx += '$';
  return new RegExp(rx);
}

export function matchGlob(filePath, pattern) {
  return globToRegExp(pattern).test(norm(filePath));
}

export function filterPaths(paths, patterns) {
  const rules = patterns
    .filter((p) => typeof p === 'string' && p.trim().length > 0)
    .map((raw) => {
      const neg = raw.startsWith('!');
      return { neg, re: globToRegExp(neg ? raw.slice(1) : raw) };
    });

  return paths.filter((p) => {
    const n = norm(p);
    let included = false;
    for (const r of rules) {
      if (r.re.test(n)) included = !r.neg;
    }
    return included;
  });
}
