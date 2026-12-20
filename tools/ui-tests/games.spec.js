const { test, expect } = require('@playwright/test');

// The Games widget (native since this spec): it draws only what the companion collector pushes
// (/api/push/game every second while playing, /api/push/gamestats for the play-time board) plus the
// computer's own hardware numbers from the agent state. The demo server stores pushed values like the agent.
async function show(page, options = {}) {
  await page.goto('/panel/style.css');
  await page.evaluate((options) => {
    localStorage.clear();
    localStorage.setItem('pb-demo-config', JSON.stringify({
      night: { enabled: false }, rules: [], shortcuts: [],
      pages: [{ id: 'games-page', title: 'Games', widgets: [{ id: 'games', type: 'games', x: 0, y: 0, w: 12, h: 6, options }] }],
    }));
  }, options);
  await page.goto('/panel/');
  await expect(page.locator('[data-id="games-page"] .w-games')).toBeVisible();
}

const push = (page, key, data) => page.evaluate(async ([key, data]) => {
  await fetch('/api/push/' + key, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
}, [key, data]);

const playing = (over = {}) => ({
  on: true, t: Date.now(),
  g: { id: 730, n: 'Counter-Strike 2', exe: 'cs2', store: 'Steam', appid: 730, img: '', icon: '', start: Date.now() - 95000, steamMin: 1200 },
  front: true, fps: 144, ft: 6.9, low1: 120, low01: 100, avg: 140, max: 180, min: 90, api: 'DXGI',
  hist: Array.from({ length: 120 }, (_, i) => 130 + (i % 20)),
  cpu: 12, ram: 3.2, gpu: 55, sec: 95, today: 600,
  week: [{ n: 'Counter-Strike 2', sec: 3600 }], recent: [], background: [],
  ...over,
});

test('without the collector the widget says so instead of staying empty', async ({ page }) => {
  await show(page);
  await expect(page.locator('[data-id="games-page"] .gm-note')).toBeVisible();
});

test('a playing game shows its name, FPS, lows and session time', async ({ page }) => {
  await show(page);
  await push(page, 'game', playing());
  const w = page.locator('[data-id="games-page"] .w-games');
  await expect(w.locator('.gm-name')).toHaveText('Counter-Strike 2');
  await expect(w.locator('.gm-fps')).toHaveText('144');
  await expect(w.locator('.gm-fps')).toHaveClass(/good/);
  await expect(w.locator('.gm-kpi-value').first()).toHaveText('120');
  await expect(w.locator('.gm-timer')).toContainText('1:35');
  await expect(w.locator('.gm-chart canvas')).toBeVisible();
  // painted pixels, not just a sized canvas: a throwing gradient leaves the width set and the chart blank
  await expect.poll(() => w.locator('.gm-canvas').evaluate((cv) => {
    const ctx = cv.getContext('2d');
    if (!ctx || !cv.width) return 0;
    const data = ctx.getImageData(0, 0, cv.width, cv.height).data;
    let painted = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) painted++;
    return painted;
  })).toBeGreaterThan(100);
});

test('a narrow widget switches sections with tabs', async ({ page }) => {
  await page.goto('/panel/style.css');
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('pb-demo-config', JSON.stringify({
      night: { enabled: false }, rules: [], shortcuts: [],
      pages: [{ id: 'games-page', title: 'Games', widgets: [{ id: 'games', type: 'games', x: 0, y: 0, w: 4, h: 6, options: {} }] }],
    }));
  });
  await page.goto('/panel/');
  await push(page, 'game', playing());
  const w = page.locator('[data-id="games-page"] .w-games');
  await expect(w.locator('.gm-name')).toBeVisible();
  await w.locator('.gm-tab', { hasText: 'Play time' }).click();
  await expect(w.locator('.gm-totals')).toBeVisible();
  await w.locator('.gm-tab', { hasText: 'PC' }).click();
  await expect(w.locator('.gm-sys')).toBeVisible();
});

test('the picker opens a background game, and the totals board lists sessions', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await show(page);
  await push(page, 'game', playing({
    background: [{
      g: { id: 413150, n: 'Stardew Valley', exe: 'Stardew Valley', store: 'Steam', appid: 413150, img: '', icon: '', start: Date.now() - 60000, steamMin: null },
      live: { fps: 60, ft: 16.7, low1: 55, low01: 50, avg: 59, max: 61, api: 'DXGI', hist: [60, 60], cpu: 3, ram: 0.8, gpu: 8 },
    }],
  }));
  const w = page.locator('[data-id="games-page"] .w-games');
  await w.locator('.gm-game-chip', { hasText: 'Stardew Valley' }).click();
  await expect(w.locator('.gm-name')).toHaveText('Stardew Valley');
  await expect(w.locator('.gm-fps')).toHaveText('60');

  await push(page, 'gamestats', {
    week: {
      sec: 5400, since: Date.now() - 86400000,
      games: [{ n: 'Counter-Strike 2', sec: 3600, avg: 140, last: Date.now(), img: '', icon: '', ss: [[Date.now() - 3600000, 600, 139]], ssMore: 2 }],
      others: { count: 2, sec: 1800 },
    },
    total: { sec: 5400, since: null, games: [], others: { count: 0, sec: 0 } },
    cur: null,
  });
  await w.locator('.gm-trow', { hasText: 'Counter-Strike 2' }).click();
  await expect(w.locator('.gm-session-row')).toHaveCount(1);
  await expect(w.locator('.gm-sessions')).toContainText('10 min');
});

test('a pushed cover from an unknown host is never loaded, an approved one is', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  // the approved cover comes from a fixture, never the real Steam servers: the test must not depend on them
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
  await page.route('https://shared.akamai.steamstatic.com/**', (route) => route.fulfill({ contentType: 'image/png', body: png }));
  const requested = [];
  page.on('request', (req) => requested.push(req.url()));
  await show(page, { covers: true });
  const w = page.locator('[data-id="games-page"] .w-games');
  await push(page, 'game', playing({
    g: { id: 730, n: 'Counter-Strike 2', exe: 'cs2', store: 'Steam', appid: 730, img: 'https://unrelated.example/730.jpg', icon: '', start: Date.now() - 95000, steamMin: null },
  }));
  await expect(w.locator('.gm-name')).toHaveText('Counter-Strike 2');
  await page.waitForTimeout(400);
  expect(requested.filter((u) => u.includes('unrelated.example'))).toEqual([]);
  await expect(w.locator('.gm-cover .gm-art')).toHaveCount(0);
  await push(page, 'game', playing({
    g: { id: 730, n: 'Counter-Strike 2', exe: 'cs2', store: 'Steam', appid: 730, img: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/730/header.jpg', icon: '', start: Date.now() - 95000, steamMin: null },
  }));
  await expect(w.locator('.gm-cover .gm-art')).toHaveAttribute('src', 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/730/header.jpg');
  await expect(w.locator('.gm-cover')).toHaveClass(/has-art/);
  expect(requested.filter((u) => u.includes('shared.akamai.steamstatic.com'))).not.toHaveLength(0);
});

test('a non-Steam game shows the collector total and a tidy name', async ({ page }) => {
  await show(page);
  await push(page, 'game', playing({
    g: { id: '11111111-1111-1111-1111-111111111111', n: 'FortniteClient-Win64-Shipping', exe: 'FortniteClient-Win64-Shipping', store: 'Epic', appid: null, img: '', icon: '', start: Date.now() - 60000, steamMin: null },
  }));
  await push(page, 'gamestats', {
    week: { sec: 45000, since: null, games: [], others: { count: 0, sec: 0 } },
    total: { sec: 45000, since: null, games: [{ n: 'FortniteClient', sec: 45000, avg: 90, last: Date.now(), img: '', icon: '', ss: [], ssMore: 0 }], others: { count: 0, sec: 0 } },
    cur: null,
  });
  const w = page.locator('[data-id="games-page"] .w-games');
  await expect(w.locator('.gm-name')).toHaveText('FortniteClient');
  await expect(w.locator('.gm-id .gm-sub', { hasText: 'Total' })).toContainText('12 h');
});

test('idle shows the last session, and hardware/covers options hide their sections', async ({ page }) => {
  await show(page, { hardware: false, covers: false });
  const start = Date.now() - 1800000;
  await push(page, 'game', {
    on: false, t: Date.now(), err: '', today: 3600,
    week: [{ n: 'Stardew Valley', sec: 1800 }],
    recent: [{ n: 'Stardew Valley', start, sec: 1800, avg: 59, low1: 40, img: '', icon: '' }],
    last: { n: 'Stardew Valley', exe: 'Stardew Valley', appid: 413150, store: 'Steam', start, end: start + 1800000, sec: 1800, avg: 59, low1: 40, img: '' },
    lastIcon: '',
  });
  const w = page.locator('[data-id="games-page"] .w-games');
  await expect(w.locator('.gm-name')).toHaveText('Stardew Valley');
  await expect(w.locator('.gm-today')).toContainText('1 h');
  await expect(w.locator('.gm-sys')).toHaveCount(0);
  await expect(w.locator('.gm-cover')).toBeVisible();
});

test('the pictures stay through the repaint of every pc sample, and a new game gets its own', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const dot = (fill) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"><rect width="16" height="9" fill="${fill}"/></svg>`);
  const start = Date.now() - 1800000;
  const idle = (n, icon, today) => ({
    on: false, t: Date.now(), err: '', today, week: [], recent: [],
    last: { n, exe: n, appid: null, store: '', start, end: start + 1800000, sec: 1800, avg: 59, low1: 40, img: '' }, lastIcon: icon,
  });
  await show(page);
  await push(page, 'gamestats', {
    week: { sec: 1800, since: null, games: [{ n: 'Stardew Valley', sec: 1800, avg: 59, last: start, img: '', icon: dot('green'), ss: [] }], others: { count: 0, sec: 0 } },
    total: { sec: 0, since: null, games: [], others: { count: 0, sec: 0 } }, cur: null,
  });
  await push(page, 'game', idle('Stardew Valley', dot('green'), 3600));
  const w = page.locator('[data-id="games-page"] .w-games');
  await expect(w.locator('.gm-cover')).toHaveClass(/has-art/);
  await expect(w.locator('.gm-cover .gm-art')).toHaveCSS('opacity', '1');

  // a new picture fades in from nothing over the initials: look at every frame while the widget repaints
  await w.evaluate((el) => {
    window.__dim = 0; window.__frames = 0;
    const look = () => {
      const img = el.querySelector('.gm-cover .gm-art');
      window.__frames++;
      if (!img || !img.complete || getComputedStyle(img).opacity !== '1') window.__dim++;
      window.__look = requestAnimationFrame(look);
    };
    look();
    for (const img of el.querySelectorAll('.gm-art')) img.__kept = true;
  });
  for (const minutes of [61, 62, 63]) {
    await push(page, 'game', idle('Stardew Valley', dot('green'), minutes * 60));
    await expect(w.locator('.gm-today')).toContainText(`1 h 0${minutes - 60} min`);
    await page.waitForTimeout(350);
  }
  const seen = await page.evaluate(() => { cancelAnimationFrame(window.__look); return { dim: window.__dim, frames: window.__frames }; });
  expect(seen.frames).toBeGreaterThan(10);
  expect(seen.dim).toBe(0);
  // the play-time board's thumbnail is the same element too
  expect(await w.locator('.gm-art').evaluateAll((all) => all.map((img) => img.__kept === true))).toEqual([true, true]);

  // another game starts: its own picture, which stays while the FPS change every second, and after the game ends
  const celeste = (fps) => playing({ t: Date.now(), fps, g: { id: 504230, n: 'Celeste', exe: 'Celeste', store: '', appid: null, img: '', icon: dot('red'), start: Date.now() - 5000, steamMin: null } });
  await push(page, 'game', celeste(60));
  await expect(w.locator('.gm-name')).toHaveText('Celeste');
  await expect(w.locator('.gm-cover .gm-art')).toHaveAttribute('src', dot('red'));
  await expect(w.locator('.gm-cover')).toHaveClass(/has-art/);
  await w.locator('.gm-cover .gm-art').evaluate((img) => { img.__kept = 'celeste'; });
  for (const fps of [61, 62, 63]) {
    await push(page, 'game', celeste(fps));
    await expect(w.locator('.gm-fps')).toHaveText(String(fps));
    expect(await w.locator('.gm-cover .gm-art').evaluate((img) => img.__kept)).toBe('celeste');
  }
  await push(page, 'game', idle('Celeste', dot('red'), 3600));
  await expect(w.locator('.gm-timer')).toHaveCount(0);
  expect(await w.locator('.gm-cover .gm-art').evaluate((img) => img.__kept)).toBe('celeste');
});

test('a game that only draws in the background does not blow up the last session\'s cover', async ({ page }) => {
  await page.setViewportSize({ width: 914, height: 411 });
  await show(page);
  const start = Date.now() - 1800000;
  const recent = [{ n: 'Stardew Valley', start, sec: 1800, avg: 59, low1: 40, img: '', icon: '' }];
  // the background hint is the longest line of the column, which is as wide as its content
  await push(page, 'game', playing({ front: false, sec: null, recent }));
  const w = page.locator('[data-id="games-page"] .w-games');
  await expect(w.locator('.gm-warn')).toBeVisible();
  await expect(w.locator('.gm-name')).toHaveText('Stardew Valley');
  expect((await w.locator('.gm-cover').boundingBox()).width).toBeLessThan(200);
  // so the lines below the cover still fit the widget
  await expect(w.locator('.gm-today')).toBeInViewport({ ratio: 1 });
});
