import { test, expect } from '@playwright/test';

// Random interaction against the real built app: clicks on any visible
// control, menu actions, nonsense in every input, drags, keys, wheel and
// reloads. It fails on any page error or a page that stops drawing frames.
// Seeded, so a failure replays: MONKEY_SEED=7 MONKEY_STEPS=400 npm run test:monkey.
// Not part of CI: 400 steps take about 15 minutes with software WebGL.
const SEED = Number(process.env.MONKEY_SEED ?? 1), STEPS = Number(process.env.MONKEY_STEPS ?? 300);
test.setTimeout(60 * 60_000);
test(`monkey seed ${SEED}`, async ({ page }) => {
  let s = SEED; const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const pick = a => a[Math.floor(r() * a.length)];
  const errors = [], consoleErrors = [], log = [];
  page.on('pageerror', e => errors.push(`step ${log.length}: ${e.message}\n${(e.stack ?? '').split('\n').slice(0, 4).join('\n')}`));
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(`step ${log.length}: ${m.text().slice(0, 300)}`); });
  page.on('dialog', d => d.dismiss());
  page.on('filechooser', () => {});
  await page.goto('./'); await expect(page.locator('#scale')).toBeEnabled({ timeout: 60_000 });
  const box = await page.locator('#viewport > canvas').boundingBox();
  const nasty = ['', '0', '-1', '1e30', '-1e30', 'NaN', 'abc', '0.00001', '99999', '2', '0.5', '-0', '1e-30', '3'];
  const keys = ['Delete', 'Backspace', 'Escape', 'Enter', 'Control+z', 'Control+Shift+z', 'Control+y', 'Control+a', 'Control+d', 'Control+c', 'Control+v',
    'g', 'r', 's', 'f', 'h', 'i', 'w', 'e', 'q', 'Tab', 'Shift+Tab', 'ArrowUp', 'ArrowDown', 'Space', 'Control+k', 'Control+s', 'Control+o', '1', '2', '3', 'x', 'y', 'z', 'Alt+h', 'Shift+d', 'p', 'm', 'Control+g'];
  async function menu(trigger, sheet) {
    await page.evaluate(t => document.querySelector(t)?.click(), trigger);
    const buttons = await page.$$eval(`${sheet} button:not([data-close-sheet])`, els => els.map((el, i) => !el.disabled && el.getBoundingClientRect().width > 0 ? i : -1).filter(i => i >= 0));
    if (!buttons.length) return `menu ${sheet} empty`;
    const i = pick(buttons);
    return 'menu ' + await page.evaluate(([sheet, i]) => { const el = document.querySelectorAll(`${sheet} button:not([data-close-sheet])`)[i]; el.click(); return (el.id || el.textContent).trim().slice(0, 30); }, [sheet, i]);
  }
  async function act() {
    if (r() < .22) return menu(...pick([['#create-menu', '#create-sheet'], ['#create-menu', '#create-sheet'], ['#selection-actions-menu', '#selection-actions-sheet'], ['#view-menu', '#view-sheet']]));
    const kind = r();
    if (kind < .38) {
      // A visible, enabled control.
      const controls = await page.$$eval('button, [role=button], summary, input[type=checkbox], select, [data-object-id]', els => els.map((el, i) => {
        const b = el.getBoundingClientRect(), st = getComputedStyle(el);
        return (b.width > 0 && b.height > 0 && st.visibility !== 'hidden' && !el.disabled && !el.closest('[hidden]')) ? i : -1; }).filter(i => i >= 0));
      if (!controls.length) return 'no-controls';
      const i = pick(controls);
      const desc = await page.evaluate(i => { const el = document.querySelectorAll('button, [role=button], summary, input[type=checkbox], select, [data-object-id]')[i];
        return (el.id || el.textContent || el.tagName).trim().slice(0, 40); }, i);
      if (desc === 'export-stl' && r() < .7) return 'skip export';
      await page.evaluate(i => document.querySelectorAll('button, [role=button], summary, input[type=checkbox], select, [data-object-id]')[i].click(), i);
      return `click ${desc}`;
    }
    if (kind < .55) {
      const inputs = await page.$$eval('input[type=number], input[type=text], input[type=range], input:not([type])', els => els.map((el, i) => {
        const b = el.getBoundingClientRect(); return b.width > 0 && !el.disabled && !el.closest('[hidden]') ? i : -1; }).filter(i => i >= 0));
      if (!inputs.length) return 'no-inputs';
      const i = pick(inputs), value = pick(nasty);
      const id = await page.evaluate(([i, value]) => { const el = document.querySelectorAll('input[type=number], input[type=text], input[type=range], input:not([type])')[i];
        el.focus(); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return el.id || el.name || el.type; }, [i, value]);
      return `input ${id}=${JSON.stringify(value)}`;
    }
    if (kind < .75) {
      const x0 = box.x + r() * box.width, y0 = box.y + r() * box.height, n = 3 + Math.floor(r() * 8);
      const button = r() < .8 ? 'left' : 'right';
      if (r() < .3) await page.keyboard.down(pick(['Shift', 'Alt', 'Control']));
      await page.mouse.move(x0, y0); await page.mouse.down({ button });
      for (let k = 0; k < n; k++) await page.mouse.move(x0 + (r() - .5) * 400, y0 + (r() - .5) * 400, { steps: 2 });
      await page.mouse.up({ button });
      for (const m of ['Shift', 'Alt', 'Control']) await page.keyboard.up(m);
      return `drag ${button} ${n}`;
    }
    if (kind < .83) { await page.mouse.click(box.x + r() * box.width, box.y + r() * box.height, { clickCount: r() < .2 ? 2 : 1 }); return 'canvas click'; }
    if (kind < .95) { const k = pick(keys); await page.keyboard.press(k); return `key ${k}`; }
    if (kind < .985) { await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.wheel(0, (r() - .5) * 2000); return 'wheel'; }
    await page.reload(); await expect(page.locator('#scale')).toBeEnabled({ timeout: 60_000 }); return 'reload';
  }
  for (let step = 0; step < STEPS; step++) {
    let what;
    try { what = await act(); } catch (e) { what = `action failed: ${e.message.split('\n')[0].slice(0, 120)}`; }
    log.push(what);
    if (step % 20 === 19 || errors.length) {
      // Responsive: a frame within 20 s, and the status line exists.
      const alive = await Promise.race([page.evaluate(() => new Promise(res => requestAnimationFrame(() => res(true)))), new Promise(res => setTimeout(() => res(false), 20_000))]);
      if (!alive) errors.push(`step ${step}: page unresponsive`);
      console.log(`step ${step + 1}: ${(await page.locator('#status').textContent())?.slice(0, 100)} | objects ${await page.locator('#object-list [data-object-id]').count()}`);
    }
    if (errors.length) break;
  }
  console.log('LOG', log.map((l, i) => `${i}:${l}`).join(' | '));
  console.log('CONSOLE ERRORS', consoleErrors.length, consoleErrors.slice(0, 15).join('\n'));
  expect(errors, errors.join('\n\n')).toEqual([]);
  // Whatever the monkey left running finishes: nothing stays locked busy. (The Hollower holds the page for as long as
  // it is open, on purpose: a run that ended with it open failed here on 2 January, with nothing at work. So it is closed first, but only
  // once its own work has ended by itself: closing stops that work, and a job that never ends would pass unseen.)
  if (await page.locator('#hw-close').isVisible().catch(() => false)) {
    await expect(page.locator('#hw-report')).not.toHaveAttribute('data-state', 'busy', { timeout: 180_000 });
    await page.evaluate(() => document.querySelector('#hw-close')?.click());
  }
  await expect(page.locator('#viewport')).toHaveAttribute('data-sdf-busy', 'false', { timeout: 180_000 });
});
