function tokenize(src) {
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '(' || ch === ')' || ch === ',') { tokens.push({ type: ch, value: ch }); i++; continue; }
    const two = src.slice(i, i + 2);
    if (two === '!=' || two === '<=' || two === '>=') { tokens.push({ type: 'op', value: two }); i += 2; continue; }
    if (ch === '=' || ch === '<' || ch === '>') { tokens.push({ type: 'op', value: ch }); i++; continue; }
    if (ch === "'") {
      let s = '';
      i++;
      while (i < src.length) {
        if (src[i] === "'" && src[i + 1] === "'") { s += "'"; i += 2; continue; }
        if (src[i] === "'") { i++; break; }
        s += src[i++];
      }
      tokens.push({ type: 'str', value: s });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '-' && /[0-9]/.test(src[i + 1] || ''))) {
      let n = ch;
      i++;
      while (i < src.length && /[0-9.]/.test(src[i])) n += src[i++];
      tokens.push({ type: 'num', value: Number(n) });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let id = '';
      while (i < src.length && /[A-Za-z0-9_.]/.test(src[i])) id += src[i++];
      const up = id.toUpperCase();
      if (up === 'AND' || up === 'OR' || up === 'NOT' || up === 'IN' || up === 'LIKE') {
        tokens.push({ type: up, value: up });
      } else if (up === 'TRUE' || up === 'FALSE') {
        tokens.push({ type: 'bool', value: up === 'TRUE' });
      } else if (up === 'NULL') {
        tokens.push({ type: 'null', value: null });
      } else {
        tokens.push({ type: 'ident', value: id });
      }
      continue;
    }
    throw new Error(`Unexpected character in WHERE: ${ch}`);
  }
  return tokens;
}

function matchLike(val, pattern) {
  if (val === null || val === undefined || pattern === null || pattern === undefined) return false;
  let rx = '^';
  for (const ch of String(pattern)) {
    if (ch === '%') rx += '.*';
    else if (ch === '_') rx += '.';
    else if (/[.+^$()|[\]{}\\]/.test(ch)) rx += '\\' + ch;
    else rx += ch;
  }
  rx += '$';
  return new RegExp(rx, 'i').test(String(val));
}

export function evaluateWhere(expr, row) {
  const tokens = tokenize(String(expr));
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  function readVal(tok) {
    if (!tok) throw new Error('Unexpected end of WHERE expression');
    if (tok.type === 'str' || tok.type === 'num' || tok.type === 'bool' || tok.type === 'null') return tok.value;
    if (tok.type === 'ident') return row[tok.value] ?? null;
    throw new Error(`Unexpected token: ${tok.type}`);
  }

  function parseOr() {
    let left = parseAnd();
    while (peek()?.type === 'OR') {
      next();
      const right = parseAnd();
      left = Boolean(left || right);
    }
    return left;
  }

  function parseAnd() {
    let left = parseNot();
    while (peek()?.type === 'AND') {
      next();
      const right = parseNot();
      left = Boolean(left && right);
    }
    return left;
  }

  function parseNot() {
    if (peek()?.type === 'NOT') {
      next();
      return !parseNot();
    }
    return parsePrimary();
  }

  function parsePrimary() {
    if (peek()?.type === '(') {
      next();
      const val = parseOr();
      if (next()?.type !== ')') throw new Error('Expected )');
      return val;
    }
    const lhs = readVal(next());
    const op = peek();
    if (!op) return Boolean(lhs);
    if (op.type === 'IN') {
      next();
      if (next()?.type !== '(') throw new Error('Expected ( after IN');
      const list = [];
      if (peek()?.type !== ')') {
        list.push(readVal(next()));
        while (peek()?.type === ',') {
          next();
          list.push(readVal(next()));
        }
      }
      if (next()?.type !== ')') throw new Error('Expected ) after IN list');
      return list.includes(lhs);
    }
    if (op.type === 'LIKE') {
      next();
      const pat = readVal(next());
      return matchLike(lhs, pat);
    }
    if (op.type === 'op') {
      next();
      const rhs = readVal(next());
      if (op.value === '=') return lhs === rhs;
      if (op.value === '!=') return lhs !== rhs;
      if (lhs === null || rhs === null || lhs === undefined || rhs === undefined) return false;
      if (op.value === '<') return lhs < rhs;
      if (op.value === '<=') return lhs <= rhs;
      if (op.value === '>') return lhs > rhs;
      if (op.value === '>=') return lhs >= rhs;
    }
    return Boolean(lhs);
  }

  return Boolean(parseOr());
}
