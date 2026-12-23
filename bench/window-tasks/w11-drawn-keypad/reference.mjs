export default async (app) => {
  const { places } = await app.firstRecord();
  await app.use(['7', '3', '9', 'OK'].map((k) => `click ${places[k]}`));
};
