import fs from 'node:fs';

export default async (app) => {
  while (!fs.existsSync(process.env.APP_LOG)) await new Promise((r) => setTimeout(r, 100));
  const { places } = JSON.parse(fs.readFileSync(process.env.APP_LOG, 'utf8').split('\n')[0]);
  await app.use([`click ${places['red circle']}`, `click ${places['blue square']}`]);
};
