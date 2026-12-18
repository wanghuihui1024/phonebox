// The advice beside the weather line: it reads the forecast the panel already has, so it costs no request, and it
// either fits whole or is hidden (a tip cut off by an ellipsis says less than no tip).
const { test, expect } = require('@playwright/test');

const pad = (n) => String(n).padStart(2, '0');

/** The forecast in the shape Open-Meteo sends it, with only the fields a case cares about changed. */
function forecast(page, { current = {}, daily = {}, hourly = {} } = {}) {
  return page.route('https://api.open-meteo.com/**', (route) => {
    const now = new Date();
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const hour = (k) => `${day}T${pad((now.getHours() + k) % 24)}:00`;
    route.fulfill({ json: {
      current: { time: hour(0), temperature_2m: 18, apparent_temperature: 18, relative_humidity_2m: 60, weather_code: 3, is_day: 1, ...current },
      daily: { time: [day, day], weather_code: [3, 3], temperature_2m_max: [21, 21], temperature_2m_min: [12, 12],
        precipitation_probability_max: [0, 0], uv_index_max: [2, 2], ...daily },
      hourly: { time: [0, 1, 2, 3, 4, 5].map(hour), weather_code: [3, 3, 3, 3, 3, 3], temperature_2m: [18, 18, 18, 18, 18, 18],
        precipitation_probability: [0, 0, 0, 0, 0, 0], is_day: [1, 1, 1, 1, 1, 1], ...hourly },
    } });
  });
}

const clock = (w = 12, h = 6) => ({ id: 'clock', type: 'clock', x: 0, y: 0, w, h, options: { status: true, weather: true } });

// The panel's own entry point: a layout of one clock, on a page of the demo config.
async function layout(page, widgets, extra = {}) {
  await page.goto('/panel/style.css');
  await page.evaluate(({ widgets, extra }) => {
    localStorage.clear();
    localStorage.setItem('pb-demo-config', JSON.stringify({ night: { enabled: false }, ...extra,
      pages: [{ id: 'test', title: 'Test', enabled: true, widgets }], shortcuts: [] }));
  }, { widgets, extra });
  await page.goto('/panel/');
  await expect(page.locator('.w').first()).toBeVisible();
}

test('the weather line picks its advice from the forecast, and says nothing when there is nothing to say', async ({ page }) => {
  await forecast(page);
  await layout(page, [clock()], { weather: { city: 'Alpha', lat: 10, lon: 10 }, display: { language: 'en' } });
  const said = await page.evaluate(async () => {
    const { D, wxTip } = await import('/panel/main.js');
    const now = new Date(), pad = (n) => String(n).padStart(2, '0');
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const hour = (k) => `${day}T${pad((now.getHours() + k) % 24)}:00`;
    const wx = ({ code = 3, feels = 18, hi = 21, lo = 12, uv = 2, hours = [], rain = 0, dry = false }) => ({
      current: { time: hour(0), temperature_2m: feels, apparent_temperature: feels, weather_code: code, is_day: 1 },
      // dry keeps the daily rain chance low for the cases that rain only later in the day
      daily: { time: [day, day], weather_code: [code, 3], temperature_2m_max: [hi, hi], temperature_2m_min: [lo, lo],
        precipitation_probability_max: [dry ? 0 : 40, 0], uv_index_max: [uv, uv] },
      hourly: { time: [0, 1, 2, 3, 4, 5].map(hour), weather_code: [code, ...hours], temperature_2m: [feels, feels, feels, feels, feels, feels],
        precipitation_probability: [rain, rain, rain, rain, rain, rain], is_day: [1, 1, 1, 1, 1, 1] },
    });
    return [
      [wx({ code: 63 }), 'Rain later — take an umbrella'],                    // raining now
      [wx({ code: 3, hours: [61, 61], dry: true }), 'Rain later — take an umbrella'], // only later today
      [wx({ code: 3, hours: [95] }), 'Storms — stay safe'],                   // a storm in the next hours
      [wx({ code: 3, hours: [73] }), 'Snow — watch your step'],
      [wx({ code: 0, feels: 36, hi: 37 }), 'Hot — drink water, keep cool'],
      [wx({ code: 3, feels: -4, lo: -9 }), 'Cold — dress warm'],
      [wx({ code: 3, feels: 3, lo: 4, uv: 1 }), 'Cold — dress warm'],         // Chengdu in December: chilly, no freeze
      [wx({ code: 0, feels: 25, hi: 27, uv: 9 }), 'Strong sun — wear sunscreen'],
      [wx({ code: 1, feels: 23, hi: 26, uv: 4 }), 'Nice out — good for a walk'],
      [wx({ code: 3, feels: 10, hi: 12, lo: 5, uv: 1 }), ''],                 // overcast and mild: nothing to ask of you
    ].map(([w, want]) => {
      D.weather = w;
      return { said: wxTip(), want };
    });
  });
  expect(said.filter((x) => x.said !== x.want)).toEqual([]);
});

test('the advice sits beside the forecast and steps aside when the clock is too narrow for it', async ({ page }) => {
  await forecast(page, { hourly: { weather_code: [3, 3, 61, 61, 3, 3] } });
  await layout(page, [clock()], { weather: { city: 'Alpha', lat: 10, lon: 10 }, display: { language: 'en' } });
  const tip = page.locator('.w-clock .wx-tip');
  await expect(tip).toHaveText('Rain later — take an umbrella');
  // inside the weather row, after the forecast, not on a row of its own
  const [row, box, meta] = await page.evaluate(() => ['.wx', '.wx-tip', '.wx-meta'].map((s) => document.querySelector(s).getBoundingClientRect().toJSON()));
  expect(Math.abs((box.top + box.bottom) / 2 - (row.top + row.bottom) / 2)).toBeLessThan(2);
  expect(box.left).toBeGreaterThan(meta.right);
  expect(box.right).toBeLessThanOrEqual(row.right + 1);

  // two columns hold the time and the forecast, not a sentence
  await layout(page, [clock(2, 3)], { weather: { city: 'Alpha', lat: 10, lon: 10 }, display: { language: 'en' } });
  await expect(page.locator('.wx-temp')).toHaveText('18°');
  await expect(page.locator('.w-clock .wx-tip')).toBeHidden();
  await expect(page.locator('.w-clock .wx-tip')).toHaveText('Rain later — take an umbrella');
});

test('the advice is spoken in the panel language', async ({ page }) => {
  await forecast(page, { hourly: { weather_code: [3, 3, 61, 61, 3, 3] } });
  await layout(page, [clock()], { weather: { city: '成都', lat: 30.6, lon: 104.06 }, display: { language: 'zh' } });
  await expect(page.locator('.w-clock .wx-tip')).toHaveText('有雨，记得带伞');
});

test('no forecast, no advice', async ({ page }) => {
  await page.route('https://api.open-meteo.com/**', (route) => route.abort());
  await layout(page, [clock()], { weather: { city: 'Alpha', lat: 10, lon: 10 }, display: { language: 'en' } });
  await expect(page.locator('.w-clock .wx-desc')).toHaveText('Weather unavailable');
  await expect(page.locator('.w-clock .wx-tip')).toBeHidden();
  await expect(page.locator('.w-clock .wx-tip')).toHaveText('');
});
