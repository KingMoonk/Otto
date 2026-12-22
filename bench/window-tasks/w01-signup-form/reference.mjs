export default async (app) => {
  await app.use(['fill "Full name" Ada Lovelace', 'fill "Email" ada@example.org', 'fill "Country" Canada', 'click "Yearly plan"', 'click "Send me the newsletter"', 'click "Register"']);
};
