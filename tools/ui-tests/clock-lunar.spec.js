const { test, expect } = require('@playwright/test');

test.use({ timezoneId: 'UTC' });

// The lunar date sits beside the date, in the long stretch of its width that would otherwise stand empty, and the day's
// 宜 / 忌 go on two lines of their own under it, above the weather. The lunar date comes from Intl's Chinese calendar;
// the 建除 value and the works it suits are worked out in panel/lunar.js (2026-12-17 is a 除 day: 丑 day counted from
// the 子 month of 大雪).
async function mountClock(page, iso, options = {}) {
  await page.clock.install({ time: new Date(iso) });
  await page.goto('/panel/');
  await page.clock.setFixedTime(new Date(iso));
  await page.evaluate(async (options) => {
    await import('/panel/main.js');
    const { W } = await import('/panel/registry.js');
    const box = document.createElement('section');
    box.id = 'clock-fixture';
    box.style.cssText = 'position: fixed; left: 0; top: 0; width: 400px; height: 200px';
    document.body.append(box);
    const widget = W.clock.create(box, { o: { status: false, weather: false, ...options }, page: { id: 'fixture' }, w: { id: 'clock' } });
    window.tickClock = () => widget.update('tick');
    window.tickClock();
  }, options);
  return page.locator('#clock-fixture');
}

test('the clock shows the lunar date beside the date, the 宜 / 忌 on lines under it', async ({ page }) => {
  const box = await mountClock(page, '2026-12-17T03:00:00Z');
  await expect(box.locator('.date .d-date')).toContainText('December');
  const line = box.locator('.date .d-lunar');
  await expect(line).toContainText('农历丙午年冬月初九');
  await expect(line).toContainText('除日');
  // the almanac is no longer part of the date line
  await expect(line).not.toContainText('宜');
  const yi = box.locator('.almanac .al-yi');
  const ji = box.locator('.almanac .al-ji');
  // a line each, with all three of the day's works
  await expect(yi).toContainText('宜 疗病·扫舍·除服');
  await expect(ji).toContainText('忌 出行·嫁娶·求财');
  expect(await yi.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(await ji.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(await line.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test('the 宜 / 忌 rows sit between the lunar date and the weather', async ({ page }) => {
  const box = await mountClock(page, '2026-12-17T03:00:00Z', { weather: true });
  const order = await box.evaluate((el) => {
    const seen = [...el.querySelectorAll('.date, .almanac, .wx')];
    return seen.map((n) => (n.classList.contains('date') ? 'date' : n.classList.contains('almanac') ? 'almanac' : 'wx'));
  });
  expect(order).toEqual(['date', 'almanac', 'wx']);
  const kids = await box.evaluate((el) => [...el.children].map((n) => n.className));
  expect(kids.indexOf('almanac')).toBe(kids.indexOf('date') + 1);
  expect(kids.indexOf('wx')).toBe(kids.indexOf('almanac') + 1);
});

test('the almanac follows the day', async ({ page }) => {
  const box = await mountClock(page, '2026-12-17T03:00:00Z');
  await page.clock.setFixedTime(new Date('2026-12-18T03:00:00Z'));
  await page.evaluate(() => window.tickClock());
  const line = box.locator('.date .d-lunar');
  await expect(line).toContainText('冬月初十');
  await expect(line).toContainText('满日');
  await expect(box.locator('.almanac .al-yi')).toContainText('宜');
  await expect(box.locator('.almanac .al-ji')).toContainText('忌');
});

test('Lunar date and almanac off leaves the date alone', async ({ page }) => {
  const box = await mountClock(page, '2026-12-17T03:00:00Z', { lunar: false });
  await expect(box.locator('.d-lunar')).toHaveCount(0);
  await expect(box.locator('.almanac')).toHaveCount(0);
  await expect(box.locator('.date')).not.toContainText('农历');
});
