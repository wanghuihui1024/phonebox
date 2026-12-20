// Keys that read their on / off state from the computer (mute, screens, phone mic): choosing one drops the state key
// and off action the editor stops showing, which the agent would otherwise still use.
const { test, expect } = require('@playwright/test');

const LAMP = { id: 'lamp', label: 'Lamp', icon: '💡', color: '#6b7280', cmd: 'lamp.exe', toggle: true,
  stateKey: 'lamp-on', offCmd: 'lamp-off.exe', offArgs: '--now' };

async function editor(page) {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.addInitScript((config) => { if (!localStorage.getItem('pb-demo-config')) localStorage.setItem('pb-demo-config', config); },
    JSON.stringify({ rules: [], shortcuts: [LAMP], pages: [{ id: 'one', title: 'One', widgets: [] }] }));
  await page.goto('/settings/#shortcuts');
  await page.locator('#deck .key').first().click();
  await expect(page.locator('#editor input[value="lamp-on"]')).toBeVisible();
}

const leftovers = (page) => page.evaluate(() => ['stateKey', 'offCmd', 'offArgs'].filter((k) => cfg.shortcuts[0][k] != null));

test('picking the screens preset drops the state key and the off action, and the key stays an on / off key', async ({ page }) => {
  await editor(page);
  await page.locator('#editor select:has(option[value="builtin:screens"])').selectOption('builtin:screens');
  expect(await page.evaluate(() => cfg.shortcuts[0].cmd)).toBe('builtin:screens');
  expect(await leftovers(page)).toEqual([]);
  await expect(page.locator('#editor input[value="lamp-on"]')).toHaveCount(0);
  const toggle = page.locator('#editor label.check input[type="checkbox"]').first();
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeDisabled();
});

test('typing an own-state command drops them too, and another command keeps them', async ({ page }) => {
  await editor(page);
  const cmd = page.locator('#editor input.technical-input').first();
  await cmd.fill('other.exe');
  expect(await leftovers(page)).toEqual(['stateKey', 'offCmd', 'offArgs']);
  await cmd.fill('builtin:phone-mic');
  expect(await leftovers(page)).toEqual([]);
});

test('leaving an own-state command brings the on / off controls back at once, typed or picked, and keeps the caret', async ({ page }) => {
  await editor(page);
  const toggle = page.locator('#editor label.check input[type="checkbox"]').first();
  const presets = page.locator('#editor select:has(option[value="builtin:screens"])');
  await presets.selectOption('builtin:phone-mic');
  await expect(toggle).toBeDisabled();
  await presets.selectOption('builtin:lock');
  await expect(toggle).toBeEnabled();
  await expect(page.locator('#keyCmd')).toBeFocused();

  const cmd = page.locator('#keyCmd');
  await cmd.fill('');
  await cmd.pressSequentially('builtin:mute');
  await expect(toggle).toBeDisabled();
  await expect(cmd).toBeFocused();
  await cmd.press('x');
  await expect(toggle).toBeEnabled();
  await expect(page.locator('#keyCmd')).toHaveValue('builtin:mutex');
  await expect(page.locator('#keyCmd')).toBeFocused();
});

test('moving within the own-state set redraws the switch label, and other keys still open their editor', async ({ page }) => {
  await editor(page);
  const label = page.locator('#editor label.check').first();
  const presets = page.locator('#editor select:has(option[value="builtin:screens"])');
  await presets.selectOption('builtin:mute');
  await expect(label).toContainText('muted');
  await presets.selectOption('builtin:screens');
  await expect(label).not.toContainText('muted');
  await expect(page.locator('#editor label.check input[type="checkbox"]').first()).toBeDisabled();
  await expect(page.locator('#keyCmd')).toHaveValue('builtin:screens');
});
