export default async (app) => {
  await app.use(['click "Tomas Berg"', 'click "Remove"']);
  await app.use(['click "Yes"'], 'Remove member');
};
