import { expect, test } from '@playwright/test';

test('foundation browser loads without contacting the private AI worker or either model provider', async ({
  page,
}) => {
  const privateRequests: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (
      url.pathname.split('/').includes('ai-worker') ||
      ['api.groq.com', 'generativelanguage.googleapis.com'].includes(
        url.hostname,
      )
    )
      privateRequests.push(url.origin + url.pathname);
  });
  await page.goto('/');
  await expect(
    page.getByRole('heading', {
      name: 'The common application shell is ready.',
    }),
  ).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(privateRequests).toEqual([]);
});
