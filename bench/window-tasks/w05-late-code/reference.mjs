export default async (app) => {
  await app.use(['click "Request code"', 'wait 4500']);
  const code = await app.eventually(async () => /Your code: (\d+)/.exec((await app.controls()).map((c) => c.name).join('\n'))[1]);
  // Key by key: each must arrive once, in the field that was clicked.
  await app.use(['click "Code"', ...[...code].map((digit) => `key ${digit}`), 'click "Confirm"']);
};
