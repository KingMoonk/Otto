import fs from 'node:fs';

export default async (app) => {
  await app.use(['click "Storage"']);
  const free = await app.eventually(async () => /^Free: (\d+) GB/m.exec((await app.controls()).map((c) => c.name).join('\n'))[1]);
  fs.writeFileSync('answer.txt', free);
};
