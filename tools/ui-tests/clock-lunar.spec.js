const { test, expect } = require('@playwright/test');

test.use({ timezoneId: 'UTC' });

// The clock's date line leaves a long stretch of its width empty, so the lunar date and the day's 宜 / 忌 sit beside it
// rather than under the clock. The lunar date comes from Intl's Chinese calendar; the 建除 value and the works it suits
// are worked out in panel/lunar.js (2026-12-17 is a 除 day: 丑 day counted from the 子 month of 大雪).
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

test('the clock shows the lunar date and the day\'s 宜 / 忌 beside the date', async ({ page }) => {
  const box = await mountClock(page, '2026-12-17T03:00:00Z');
  await expect(box.locator('.date .d-date')).toContainText('December');
  // a narrow box gets the shorter line (two works each) rather than one cut off with an ellipsis
  const line = box.locator('.date .d-lunar');
  await expect(line).toContainText('农历丙午年冬月初九');
  await expect(line).toContainText('除日');
  await expect(line).toContainText('宜 疗病');
  await expect(line).toContainText('忌 出行');
  expect(await line.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test('the almanac follows the day', async ({ page }) => {
  const box = await mountClock(page, '2026-12-17T03:00:00Z');
  await page.clock.setFixedTime(new Date('2026-12-18T03:00:00Z'));
  await page.evaluate(() => window.tickClock());
  const line = box.locator('.date .d-lunar');
  await expect(line).toContainText('冬月初十');
  await expect(line).toContainText('满日');
});

test('Lunar date and almanac off leaves the date alone', async ({ page }) => {
  const box = await mountClock(page, '2026-12-17T03:00:00Z', { lunar: false });
  await expect(box.locator('.d-lunar')).toHaveCount(0);
  await expect(box.locator('.date')).not.toContainText('农历');
});
