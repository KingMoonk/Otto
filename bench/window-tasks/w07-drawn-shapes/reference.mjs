export default async (app) => {
  const { places } = await app.firstRecord();
  await app.use([`click ${places['red circle']}`, `click ${places['blue square']}`]);
};
