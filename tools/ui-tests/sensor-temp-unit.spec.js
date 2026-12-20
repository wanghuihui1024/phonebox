const { test, expect } = require('@playwright/test');

// The computer's sensor temperatures follow Settings › General › Weather › Temperature unit (#2035).
async function show(page, weather) {
  await page.goto('/panel/style.css');
  await page.evaluate((weather) => {
    localStorage.clear();
    localStorage.setItem('pb-demo-config', JSON.stringify({ night: { enabled: false }, shortcuts: [], ...(weather ? { weather } : {}),
      pages: [{ id: 'temps', title: 'Temps', widgets: [
        { id: 't', type: 'stat', x: 0, y: 0, w: 3, h: 2, options: { metric: 'cputemp' } },
        { id: 'g', type: 'gauge', x: 3, y: 0, w: 2, h: 3, options: { metric: 'cputemp' } }] }] }));
  }, weather);
  await page.goto('/panel/');
  await expect(page.locator('.w-stat .t-label')).toHaveText('CPU TEMP');
}

// what the panel draws for a CPU at 22.2 °C drawing 40 W, through the same helpers the widgets use
const sample = (page) => page.evaluate(async () => {
  const m = await import('/panel/main.js');
  const s = { pc: { cpuTemp: 22.2, cpuPower: 40 } };
  return { tile: m.metricText(m.METRICS.cputemp, s), sensors: m.cpuSensors(s.pc), hot: m.METRICS.cputemp.hot, max: m.METRICS.cputemp.max(s) };
});

test('CPU temperature stays in °C by default', async ({ page }) => {
  await show(page, null);
  await expect(page.locator('.w-stat .t-val small')).toHaveText('°C');
  await expect(page.locator('.w-gauge .g-val small')).toHaveText('°C');
  // the demo CPU runs between 52 and 68 °C
  const shown = Number(await page.locator('.w-stat .t-val b').textContent());
  expect(shown).toBeGreaterThanOrEqual(52);
  expect(shown).toBeLessThanOrEqual(68);
  expect(await sample(page)).toEqual({ tile: ['22', '°C'], sensors: '22°C · 40 W', hot: [75, 85], max: 100 });
});

test('CPU temperature follows the Fahrenheit setting in the tile, the gauge and the sensor line', async ({ page }) => {
  await show(page, { unit: 'fahrenheit' });
  await expect(page.locator('.w-stat .t-val small')).toHaveText('°F');
  await expect(page.locator('.w-gauge .g-val small')).toHaveText('°F');
  // 52-68 °C is 125.6-154.4 °F
  const shown = Number(await page.locator('.w-stat .t-val b').textContent());
  expect(shown).toBeGreaterThanOrEqual(125);
  expect(shown).toBeLessThanOrEqual(155);
  // scale and warning thresholds stay in °C, next to a history kept in °C: only the drawn number changes
  expect(await sample(page)).toEqual({ tile: ['72', '°F'], sensors: '72°F · 40 W', hot: [75, 85], max: 100 });
});
