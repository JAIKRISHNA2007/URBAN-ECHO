import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

export async function verifyDashboard({
  owner,
  staff,
  administrator,
  publicKey,
  issueId,
}) {
  const url = 'http://127.0.0.1:54321';
  Object.assign(process.env, {
    VITE_DATA_MODE: 'live',
    VITE_SUPABASE_URL: url,
    VITE_SUPABASE_PUBLISHABLE_KEY: publicKey,
  });
  const server = await createServer({
    envFile: false,
    define: {
      'import.meta.env.VITE_DATA_MODE': JSON.stringify('live'),
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(url),
      'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY':
        JSON.stringify(publicKey),
    },
    server: { host: '127.0.0.1', port: 5173, strictPort: true },
  });
  let browser;
  try {
    // env.ts reads the whole import.meta.env object. Supply the Vite env
    // explicitly before startup via the harness's process environment.
    await server.listen();
    browser = await chromium.launch();
    for (const [actor, path, allowed] of [
      [owner, '/admin/issues', false],
      [staff, '/admin/issues/' + issueId, true],
      [staff, '/admin/staff', false],
      [administrator, '/admin/staff', true],
    ]) {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
      });
      try {
        const { data } = await actor.client.auth.getSession();
        await context.addInitScript((session) => {
          if (location.origin === 'http://127.0.0.1:5173')
            localStorage.setItem('sb-127-auth-token', JSON.stringify(session));
        }, data.session);
        const page = await context.newPage();
        await page.goto('http://127.0.0.1:5173' + path);
        if (!allowed) await expect(page).toHaveURL(/\/403$/);
        else if (actor === staff)
          await expect(
            page.getByRole('heading', { name: /I-[0-9A-F]{12}/ }),
          ).toBeVisible();
        else
          await expect(
            page.getByRole('heading', { name: 'Village members' }),
          ).toBeVisible();
        if (actor === administrator && allowed) {
          const toggle = page.getByRole('button', { name: /^Language:/i });
          await toggle.focus();
          await page.keyboard.press('Enter');
          await expect(page.locator('html')).toHaveAttribute('lang', 'ta');
          await expect(
            page.getByRole('heading', { name: 'கிராம உறுப்பினர்கள்' }),
          ).toBeVisible();
          for (const width of [360, 768, 1280]) {
            await page.setViewportSize({ width, height: 844 });
            await expect
              .poll(() =>
                page.evaluate(
                  () =>
                    document.documentElement.scrollWidth <=
                    document.documentElement.clientWidth,
                ),
              )
              .toBe(true);
          }
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser?.close();
    await server.close();
  }
}
