// The TrueNAS widget: the demo serves one server, "NAS", with two healthy pools and a boot pool. Show picks the overview
// (uptime, the pools' health, CPU, memory and network) or the pools (space, layout, last scrub), and the widget never
// shows the address, the user or the key.
const { test, expect } = require('@playwright/test');

const config = (widgets, trueNas) => ({
  night: { enabled: false }, rules: [], shortcuts: [], display: { language: 'en' },
  pages: [{ id: 'one', title: 'One', widgets }],
  ...(trueNas ? { trueNas } : {}),
});
const big = (options = {}) => [{ id: 'tn', type: 'truenas', x: 0, y: 0, w: 6, h: 6, options }];

async function open(page, cfg) {
  await page.goto('/panel/');
  await page.evaluate((c) => {
    localStorage.clear();
    localStorage.setItem('pb-demo-config', JSON.stringify(c));
  }, cfg);
  await page.reload();
}

test('the overview shows the server, its uptime, healthy pools and the live figures', async ({ page }) => {
  await open(page, config(big()));
  const card = page.locator('.w-truenas .tn-card');
  await expect(card).toBeVisible();
  await expect(card.locator('.kp-name')).toHaveText('nas');
  await expect(card.locator('.kp-status')).toHaveText('25.04.2.6');
  // 1714065 s read 20 s ago: 19 days and 20 hours
  await expect(card.locator('.kp-info')).toHaveText('Up 19 d 20 h');
  await expect(card.locator('.tn-health')).toHaveClass(/\bok\b/);
  await expect(card.locator('.tn-health')).toHaveText('Pools healthy');
  await expect(card.locator('.tn-meter')).toHaveCount(3);
  await expect(card.locator('.tn-meter.cpu .tn-v')).toHaveText(/^\d+%$/);
  await expect(card.locator('.tn-meter.cpu .tn-s')).toHaveText(/^\d+°$/);
  // 33518276608 total, 7038345216 available: 79 % in use
  await expect(card.locator('.tn-meter.ram .tn-v')).toHaveText('79%');
  await expect(card.locator('.tn-meter.ram .tn-s')).toHaveText('ZFS cache 5.5 GB');
  await expect(card.locator('.tn-meter.net .tn-v')).toHaveText(/^↓ /);
  await expect(card.locator('.tn-meter.net .tn-s')).toHaveText(/^↑ /);
  await expect(page.locator('.w-truenas')).not.toContainText('192.168');
});

test('the pools view shows each pool with its space, layout and last scrub, then the boot pool', async ({ page }) => {
  await open(page, config(big({ show: 'pools' })));
  const pools = page.locator('.w-truenas .tn-pool');
  await expect(pools).toHaveCount(3);
  const tank = pools.nth(0);
  await expect(tank.locator('.tn-pool-name b')).toHaveText('tank');
  await expect(tank.locator('.tn-tag')).toHaveText('ONLINE');
  await expect(tank.locator('.tn-ring > b')).toHaveText('48%');
  await expect(tank.locator('.tn-l1')).toHaveText('10.1 TB of 20.9 TB');
  await expect(tank.locator('.kp-info')).toHaveText('RAIDZ1, 4 disks · Last scrub 12d ago');
  await expect(tank.locator('.st-error')).toHaveCount(0);
  await expect(pools.nth(1).locator('.kp-info')).toHaveText(/^MIRROR, 2 disks · /);
  const boot = pools.nth(2);
  await expect(boot).toHaveClass(/\bsmall\b/);
  await expect(boot.locator('.tn-pool-name b')).toHaveText('Boot pool');
  await expect(boot.locator('.tn-ring > b')).toHaveText('10%');
});

test('a 3 × 2 tile still shows the health and the meters, and the pools', async ({ page }) => {
  await open(page, config([{ id: 'tn', type: 'truenas', x: 0, y: 0, w: 3, h: 2, options: {} }]));
  const card = page.locator('.w-truenas .tn-card');
  await expect(card.locator('.tn-health')).toBeVisible();
  await expect(card.locator('.tn-meter.cpu .tn-v')).toBeVisible();
  await open(page, config([{ id: 'tn', type: 'truenas', x: 0, y: 0, w: 3, h: 2, options: { show: 'pools' } }]));
  await expect(page.locator('.w-truenas .tn-pool').first().locator('.tn-ring')).toBeVisible();
});

test('the alerts view lists the alerts, the most severe first, with their age', async ({ page }) => {
  await open(page, config(big({ show: 'alerts' })));
  const card = page.locator('.w-truenas .tn-card');
  await expect(card.locator('.kp-status')).toHaveText('2');
  const alerts = card.locator('.tn-alert');
  await expect(alerts).toHaveCount(2);
  await expect(alerts.nth(0)).toHaveClass(/\bwarn\b/);
  await expect(alerts.nth(0).locator('.tn-msg')).toHaveText('3 SSH login failures in the last 24 hours');
  await expect(alerts.nth(0).locator('.kp-info')).toHaveText(/^2\s?h\b.*ago$/);
  await expect(alerts.nth(1)).toHaveClass(/\binfo\b/);
});

test('the disks view shows each disk with its pool and temperature, warm ones marked, in the chosen unit', async ({ page }) => {
  await open(page, config(big({ show: 'disks' })));
  const disks = page.locator('.w-truenas .tn-disk');
  await expect(disks).toHaveCount(5);
  await expect(disks.nth(0).locator('.tn-pool-name')).toHaveText('sdatank');
  await expect(disks.nth(0).locator('.kp-info').first()).toHaveText('WDC WD60EFPX · 5.5 TB');
  await expect(disks.nth(0).locator('.tn-temp b')).toHaveText('36°C');
  await expect(disks.nth(0).locator('.tn-temp')).toHaveClass(/\bok\b/);
  await expect(disks.nth(0).locator('.tn-temp .kp-info')).toHaveText('Last hour 35–37°C');
  await expect(disks.nth(2).locator('.tn-temp')).toHaveClass(/\bwarn\b/); // an HDD at 47 °C
  await expect(disks.nth(3).locator('.tn-temp')).toHaveClass(/\bok\b/); // an NVMe drive at 44 °C
  await open(page, { ...config(big({ show: 'disks' })), weather: { unit: 'fahrenheit' } });
  await expect(page.locator('.w-truenas .tn-disk').nth(0).locator('.tn-temp b')).toHaveText('97°F');
  await expect(page.locator('.w-truenas')).not.toContainText('serial');
});

test('a server name that is not there, and the setting off, say so', async ({ page }) => {
  await open(page, config(big({ server: 'Backup' })));
  await expect(page.locator('.w-truenas .empty')).toHaveText('No server with this name');
  await open(page, config(big(), { enabled: false, servers: [{ name: 'NAS' }] }));
  await expect(page.locator('.w-truenas .empty')).toHaveText('Turn on TrueNAS servers in Settings › General');
});

test('the widget is translated', async ({ page }) => {
  await open(page, { ...config(big()), display: { language: 'fr' } });
  const card = page.locator('.w-truenas .tn-card');
  await expect(card.locator('.tn-health')).toHaveText('Pools en bonne santé');
  await expect(card.locator('.tn-meter.ram .tn-k')).toHaveText('Mémoire');
});
