import fs from 'node:fs';

export default async (app) => {
  await app.use(['click "Storage"']);
  const free = (await app.controls()).map((c) => /^Free: (\d+) GB/.exec(c.name)?.[1]).find(Boolean);
  fs.writeFileSync('answer.txt', free);
};
