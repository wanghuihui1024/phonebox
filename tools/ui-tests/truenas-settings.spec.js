// The TrueNAS servers card in Settings: the first Test only reads the server's certificate (the page shows and pins it),
// the second goes with the user and the key to that certificate; a changed certificate is pinned only on the user's
// press, the saved key is never sent back to the page, and a server's live error says which kind it is.
const { test, expect } = require('@playwright/test');

const OLD = 'a'.repeat(64), NEW = 'b'.repeat(64);

const config = (servers) => ({
  display: { language: 'en', theme: 'default' },
  pages: [],
  trueNas: { enabled: true, servers },
});

async function open(page, cfg) {
  await page.goto('/panel/style.css');
  await page.evaluate((c) => localStorage.setItem('pb-demo-config', JSON.stringify(c)), cfg);
  await page.goto('/settings/#general');
  await page.evaluate(() => {
    const real = window.fetch;
    window.__tests = [];
    window.__answer = null;
    window.__live = { enabled: true, servers: [] };
    const json = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
    window.fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/truenas/test')) { window.__tests.push(JSON.parse(init.body)); return json(window.__answer); }
      if (url.endsWith('/api/truenas')) return json(window.__live);
      return real(input, init);
    };
  });
}

const row = (page) => page.locator('#truenasServers .truenas-server').first();
const testButton = (page) => row(page).getByRole('button', { name: 'Test', exact: true });

test('the first Test reads the certificate, and the second sends the user and the key to it', async ({ page }) => {
  await open(page, config([{ name: 'NAS', host: '192.168.1.20', port: 443, username: 'phonebox' }]));
  await expect(row(page).locator('code')).toHaveText('not read yet, press Test');
  await row(page).locator('input[type="password"]').fill('1-secret');
  await page.evaluate((fp) => { window.__answer = { ok: false, errorKind: 'unpinned', fingerprint: fp }; }, OLD);
  await testButton(page).click();
  await expect(row(page).locator('.truenas-state')).toHaveText(/^Certificate read and shown below; nothing else was sent/);
  await expect(row(page).locator('code')).toHaveText(OLD);
  await page.evaluate(() => { window.__answer = { ok: true, errorKind: null, fingerprint: null, hostname: 'nas', version: '25.04.2.6' }; });
  await testButton(page).click();
  await expect(row(page).locator('.truenas-state')).toHaveText('Connected: nas, TrueNAS 25.04.2.6. Save to keep the certificate.');
  const sent = await page.evaluate(() => window.__tests);
  expect(sent.map((s) => s.fingerprint ?? null)).toEqual([null, OLD]);
  expect(sent[1]).toMatchObject({ host: '192.168.1.20', port: 443, username: 'phonebox', apiKey: '1-secret' });
});

test('a changed certificate is pinned only on the press, which does not test again', async ({ page }) => {
  await open(page, config([{ name: 'NAS', host: '192.168.1.20', port: 443, username: 'phonebox', fingerprint: OLD, apiKeySet: true }]));
  await page.evaluate((fp) => { window.__answer = { ok: false, errorKind: 'pinChanged', fingerprint: fp }; }, NEW);
  await testButton(page).click();
  await expect(row(page).locator('.truenas-state')).toHaveText(/^The server presented a different certificate than the pinned one/);
  await expect(row(page).locator('code')).toHaveText(OLD);
  const repin = row(page).getByRole('button', { name: 'Pin the new certificate' });
  await repin.click();
  await expect(row(page).locator('code')).toHaveText(NEW);
  await expect(row(page).locator('.truenas-state')).toHaveText('New certificate pinned. Save, then press Test to check it.');
  await expect(repin).toBeHidden();
  expect(await page.evaluate(() => window.__tests.length)).toBe(1);
});

test('the saved key is never on the page, and Test sends none for it', async ({ page }) => {
  await open(page, config([{ name: 'NAS', host: '192.168.1.20', port: 443, username: 'phonebox', fingerprint: OLD, apiKeySet: true }]));
  const key = row(page).locator('input[type="password"]');
  await expect(key).toHaveValue('');
  await expect(key).toHaveAttribute('placeholder', '••••••••');
  await expect(row(page).getByRole('button', { name: 'Remove the saved key' })).toBeVisible();
  await page.evaluate(() => { window.__answer = { ok: true, errorKind: null, hostname: 'nas', version: '25.04.2.6' }; });
  await testButton(page).click();
  await expect(row(page).locator('.truenas-state')).toHaveText(/^Connected: nas/);
  const sent = await page.evaluate(() => window.__tests[0]);
  expect(sent).not.toHaveProperty('apiKey'); // left out: the agent uses the saved key, with the saved pin only
  expect(sent).not.toHaveProperty('apiKeySet');
});

test('a test error says which kind it is', async ({ page }) => {
  await open(page, config([{ name: 'NAS', host: '192.168.1.20', port: 443, username: 'phonebox', fingerprint: OLD, apiKeySet: true }]));
  await page.evaluate(() => { window.__answer = { ok: false, errorKind: 'role' }; });
  await testButton(page).click();
  await expect(row(page).locator('.truenas-state')).toHaveText(/^The key's user may not read this/);
});

test("the server's live state shows under its row, a refused connection as a network error", async ({ page }) => {
  await open(page, config([{ name: 'NAS', host: '192.168.1.20', port: 443, username: 'phonebox', fingerprint: OLD, apiKeySet: true }]));
  await page.evaluate(() => { window.__live = { enabled: true, servers: [{ name: 'NAS', state: 'error', errorKind: 'refused' }] }; });
  await expect(row(page).locator('.truenas-state')).toHaveText(/^The server could not be reached/, { timeout: 8000 });
  await page.evaluate(() => { window.__live = { enabled: true, servers: [{ name: 'NAS', state: 'connected', errorKind: null }] }; });
  await expect(row(page).locator('.truenas-state')).toHaveText('Connected', { timeout: 8000 });
});

test('at most four servers', async ({ page }) => {
  await open(page, config([1, 2, 3].map((n) => ({ name: 'NAS ' + n, host: '192.168.1.' + n, port: 443, username: 'u' }))));
  await page.locator('#truenasAdd').click();
  await expect(page.locator('#truenasServers .truenas-server')).toHaveCount(4);
  await expect(page.locator('#truenasAdd')).toBeDisabled();
  await expect(page.locator('#truenasServers .truenas-server').last().locator('input[type="number"]')).toHaveValue('443');
});
