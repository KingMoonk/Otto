export function compareSemver(a, b) {
  const [aCore, aPre = ''] = String(a).replace(/^v/, '').split('-');
  const [bCore, bPre = ''] = String(b).replace(/^v/, '').split('-');
  const aNums = aCore.split('.').map(Number);
  const bNums = bCore.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (aNums[i] !== bNums[i]) return aNums[i] - bNums[i];
  }
  return aPre.localeCompare(bPre);
}

export function sortSemver(versions) {
  return [...versions].sort(compareSemver);
}
