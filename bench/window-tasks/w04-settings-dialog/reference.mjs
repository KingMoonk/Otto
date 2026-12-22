export default async (app) => {
  await app.use(['click "Settings..."']);
  await app.use(['click "Save automatically"', 'fill "Minutes between saves" 10', 'click "OK"'], 'Settings');
};
