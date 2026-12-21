function parse(v) {
  const clean = String(v).trim().replace(/^v/, '');
  const noBuild = clean.split('+')[0];
  const dashIdx = noBuild.indexOf('-');
  const coreStr = dashIdx >= 0 ? noBuild.slice(0, dashIdx) : noBuild;
  const preStr = dashIdx >= 0 ? noBuild.slice(dashIdx + 1) : '';
  const core = coreStr.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pre = preStr ? preStr.split('.') : [];
  return { core, pre };
}

function isNumeric(s) {
  return /^\d+$/.test(s);
}

export function compareSemver(a, b) {
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    const diff = (pa.core[i] || 0) - (pb.core[i] || 0);
    if (diff !== 0) return diff;
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;

  const len = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < len; i++) {
    const ai = pa.pre[i];
    const bi = pb.pre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNum = isNumeric(ai);
    const bNum = isNumeric(bi);
    if (aNum && bNum) return Number(ai) - Number(bi);
    if (aNum) return -1;
    if (bNum) return 1;
    return ai < bi ? -1 : 1;
  }
  return 0;
}

export function sortSemver(versions) {
  return [...versions].sort(compareSemver);
}
