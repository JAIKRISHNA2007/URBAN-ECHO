import { expect, test } from '@playwright/test';
for (const width of [360, 390, 768, 1280]) {
  test(
    'signed-out admin deep link is protected at ' + width + 'px',
    async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/admin/issues');
      await expect(page).toHaveURL(/\/403$/);
      await expect(
        page.getByRole('heading', { name: 'Access denied' }),
      ).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
    },
  );
}
