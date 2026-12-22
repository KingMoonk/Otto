export default async (app) => {
  await app.use(['click "Request code"', 'wait 4500']);
  const code = (await app.controls()).map((c) => /Your code: (\d+)/.exec(c.name)?.[1]).find(Boolean);
  // Key by key: each must arrive once, in the field that was clicked.
  await app.use(['click "Code"', ...[...code].map((digit) => `key ${digit}`), 'click "Confirm"']);
};
