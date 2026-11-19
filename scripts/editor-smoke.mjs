// Drives the editor GUI in headless Chrome like a user would: Hub → new project → menus →
// hierarchy keyboard navigation → inspector → animation recording → tabs → close project.
// Usage: node scripts/editor-smoke.mjs
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const port = 7795;
const out = resolve('.tk-cache/editor');
const projects = resolve('.tk-cache/editor-projects');
const dataDir = resolve('.tk-cache/editor-data');
for (const d of [out, projects, dataDir]) {
  rmSync(d, { recursive: true, force: true });
  mkdirSync(d, { recursive: true });
}
const host = spawn(process.execPath, ['dist/cli.mjs', 'serve', '--port', String(port), '--projects', projects, '--no-autosave'], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, TK_DATA_DIR: dataDir } });
await new Promise((ok) => host.stderr.on('data', (d) => String(d).includes('engine host') && ok()));
const exe = process.env.TK_BROWSER ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((p) => { try { return statSync(p).isFile(); } catch { return false; } });
const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.setViewport({ width: 1600, height: 950 });
let fails = 0;
const check = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fails++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const state = async () => (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
const clickText = async (sel, text) => {
  const ok = await page.evaluate((s, t) => {
    const el = [...document.querySelectorAll(s)].find((e) => e.textContent.trim() === t);
    if (!el) return false;
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    el.click();
    return true;
  }, sel, text);
  if (!ok) throw new Error(`no ${sel} "${text}"`);
};
const hover = async (sel, text) => {
  const h = await page.evaluateHandle((s, t) => [...document.querySelectorAll(s)].find((e) => e.textContent.trim() === t), sel, text);
  await h.asElement().hover();
};
const shot = (name) => page.screenshot({ path: `${out}/${name}.png` });

try {
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
  await page.waitForSelector('.hub', { timeout: 15000 });
  check(true, 'no project open → the Hub is shown (project handling is separate from the editor)');
  await shot('01-hub');

  await clickText('.hub-head .btn', 'New project');
  await page.waitForSelector('.hub-new input');
  // the default is the forest sample; this test needs the plain starter scene
  await page.evaluate(() => [...document.querySelectorAll('.hub-tpl')].find((e) => e.querySelector('b')?.textContent === '3D Website')?.click());
  await page.focus('.hub-new input');
  await page.keyboard.down('Control');
  await page.keyboard.press('a');
  await page.keyboard.up('Control');
  await page.keyboard.type('Smoke Test');
  await shot('02-hub-new');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.editor .trow', { timeout: 20000 });
  check(true, 'New project created from the Hub opens the editor');
  await wait(1200);
  await shot('03-editor');

  const userSelect = await page.evaluate(() => getComputedStyle(document.body).userSelect || getComputedStyle(document.body).webkitUserSelect);
  check(userSelect === 'none', `editor chrome text is not selectable (user-select: ${userSelect})`);

  // Menu bar: GameObject ▸ 3D Object ▸ Torus
  await clickText('.mb-item', 'GameObject');
  await page.waitForSelector('.popup .mi');
  await hover('.popup .mi-label', '3D Object');
  await wait(300);
  await page.waitForFunction(() => [...document.querySelectorAll('.popup .mi-label')].some((e) => e.textContent === 'Torus'));
  await shot('04-menu');
  await clickText('.popup .mi', 'Torus');
  await page.waitForFunction(() => document.querySelector('.insp-name')?.value === 'Torus', { timeout: 5000 });
  check(true, 'GameObject ▸ 3D Object ▸ Torus creates and selects the object');

  // keyboard-only menu: Alt+G, arrows, Enter → Create Empty
  await page.mouse.click(800, 500);
  await page.keyboard.down('Alt');
  await page.keyboard.press('g');
  await page.keyboard.up('Alt');
  await page.waitForSelector('.popup .menu');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.insp-name')?.value === 'GameObject', { timeout: 5000 });
  check(true, 'menus are keyboard navigable (Alt+G, ↓, Enter → Create Empty)');

  // Hierarchy keyboard navigation + F2 rename
  await page.click('.tree .trow.sel');
  await page.keyboard.press('ArrowUp');
  await wait(150);
  const after = await page.$eval('.insp-name', (e) => e.value);
  check(after === 'Torus', `↑ in the Hierarchy moves the selection (now ${after})`);
  await page.keyboard.press('F2');
  await page.waitForSelector('.trow-edit');
  await page.keyboard.type('Ring Of Fire');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.insp-name')?.value === 'Ring Of Fire', { timeout: 5000 });
  check(true, 'F2 renames inline in the Hierarchy');

  // Inspector: type into Position X
  const posX = await page.$('.fold .vec .axis input');
  await posX.click({ clickCount: 3 });
  await posX.type('2.5');
  await page.keyboard.press('Enter');
  await wait(400);
  let st = await state();
  const torus = st.project.scenes[0].objects.find((o) => o.name === 'Ring Of Fire');
  check(torus?.transform.position[0] === 2.5, 'Inspector edits reach the engine');

  // Ctrl+Z undo
  await page.click('.tree .trow.sel');
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  await wait(400);
  st = await state();
  const ring = st.project.scenes[0].objects.find((o) => o.name === 'Ring Of Fire');
  check(!!ring && ring.transform.position[0] !== 2.5 && st.history.redo.length === 1, `Ctrl+Z undoes exactly one step (redo stack ${st.history.redo.length}: ${st.history.redo.join(', ')})`);

  // Animation window: Ctrl+6, create clip, record, change a value → keyframe
  await page.keyboard.down('Control');
  await page.keyboard.press('6');
  await page.keyboard.up('Control');
  await page.waitForSelector('.anim-empty .btn.primary');
  if (process.env.TK_DEBUG) console.log('after ctrl+6', (await state()).project.scenes[0].objects.map((o) => o.name).join(','));
  await page.click('.anim-empty .btn.primary');
  await page.waitForSelector('.modal input');
  if (process.env.TK_DEBUG) await shot('dbg-modal');
  await page.keyboard.press('Enter');
  await wait(500);
  if (process.env.TK_DEBUG) {
    const d = await state();
    console.log('after enter', d.project.scenes[0].objects.map((o) => o.name).join(','), 'clips', d.project.animations.length, 'undo', d.history.undo.join('|'));
    await shot('dbg-after');
  }
  await page.waitForSelector('.anim .ruler', { timeout: 5000 });
  check(true, 'Animation window creates a clip through a styled dialog (no browser prompt)');
  await page.click('.ibtn.rec');
  await page.evaluate(() => {
    const r = document.querySelector('.ruler').getBoundingClientRect();
    return r;
  });
  const ruler = await page.$('.ruler');
  const rb = await ruler.boundingBox();
  await page.mouse.click(rb.x + rb.width * 0.4, rb.y + 10);
  await wait(200);
  const px = await page.$('.fold .vec .axis input');
  await px.click({ clickCount: 3 });
  await px.type('3');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.lane-prop .kf').length >= 1, { timeout: 5000 });
  st = await state();
  const tr = st.project.animations[0]?.tracks.find((t) => t.property === 'position');
  check(!!tr && tr.keyframes.length >= 1, `record mode turned an Inspector edit into a keyframe at t=${tr?.keyframes[0]?.time}`);
  const tinted = await page.$('.prop.is-rec');
  check(!!tinted, 'animated fields are tinted red while recording (Unity style)');
  await shot('05-animation');
  await page.click('.ibtn.rec');

  // the Add Property popup
  await clickText('.anim-add .btn', 'Add Property');
  await page.waitForSelector('.popup .mi');
  await shot('06-add-property');
  await page.keyboard.press('Escape');

  for (const [tab, sel, file] of [['Game', '.view.game canvas', '07-game'], ['Website', '.website', '08-website'], ['UI Canvas', '.uicanvas', '09-uicanvas']]) {
    await clickText('.dtab span', tab);
    await page.waitForSelector(sel, { timeout: 10000 });
    await wait(1800);
    await shot(file);
    check(true, `${tab} panel renders`);
  }
  for (const tab of ['Project', 'Console']) {
    await clickText('.dtab span', tab);
    await wait(500);
  }
  await clickText('.dtab span', 'Project');
  await wait(400);
  await shot('10-project');
  await clickText('.dtab span', 'Scene');
  await wait(300);

  // Build Settings window
  await page.keyboard.down('Control');
  await page.keyboard.down('Shift');
  await page.keyboard.press('B');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Control');
  await page.waitForSelector('.buildwin');
  await shot('11-build-settings');
  check(true, 'Ctrl+Shift+B opens Build Settings');
  await page.keyboard.press('Escape');
  await wait(200);

  // ───── Scene-view brushes: sculpt, paint, trees on a terrain; GPU instancer paint ─────
  const command = (method, args) => fetch(`http://127.0.0.1:${port}/api/command`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method, args }) }).then((r) => r.json());
  const data = (op, body) => fetch(`http://127.0.0.1:${port}/api/data/${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  // hide the starter objects so the strokes land on the terrain
  for (const o of (await state()).project.scenes[0].objects) if (!o.components.some((c) => ['camera', 'light'].includes(c.type))) await command('updateObject', { objectId: o.id, visible: false });
  await command('createObject', { id: 'brush-terrain', name: 'Brush Terrain', components: [{ type: 'terrain', props: { size: [60, 60], height: 1, resolution: 96, flattenRadius: 0, layers: [{ name: 'Grass', color: '#4d6b3a' }, { name: 'Rock', color: '#8a8a82' }], trees: [{ type: 'plant', plant: 'pine' }] } }] });
  await command('createObject', { id: 'brush-rocks', name: 'Brush Rocks', components: [{ type: 'instancer', props: { mode: 'painted', prototypes: [{ type: 'plant', plant: 'rock' }] } }] });
  const selectRow = async (name) => {
    const row = await page.evaluateHandle((n) => [...document.querySelectorAll('.tree .trow')].find((e) => e.querySelector('.trow-l')?.textContent.trim() === n), name);
    await row.asElement().click();
    await wait(200);
    // the first real click after a closed window can be swallowed in headless Chrome: fall back to a synthetic press
    if (await page.evaluate((n) => document.querySelector('.insp-name')?.value !== n, name)) await page.evaluate((el) => el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })), row);
    await page.waitForFunction((n) => document.querySelector('.insp-name')?.value === n, { timeout: 5000 }, name);
  };
  const view = async () => (await page.$('.view:not(.game) canvas')).boundingBox();
  // the framed terrain covers about x 0.3-0.7, y 0.45-0.58 of the Scene view
  const stroke = async (fy0 = 0.5, fy1 = 0.54) => {
    const v = await view();
    await page.mouse.move(v.x + v.width * 0.4, v.y + v.height * fy0);
    await page.mouse.down();
    for (let i = 1; i <= 16; i++) {
      await page.mouse.move(v.x + v.width * (0.4 + 0.2 * (i / 16)), v.y + v.height * (fy0 + (fy1 - fy0) * (i / 16)));
      await wait(30);
    }
    await page.mouse.up();
  };
  const tool = async (title) => {
    await page.click(`.brushbtn[title="${title}"]`);
    await page.waitForSelector(`.brushbtn.on[title="${title}"]`, { timeout: 3000 });
  };
  const until = async (fn, ms = 8000) => {
    const t0 = Date.now();
    for (;;) {
      const v = await fn();
      if (v || Date.now() - t0 > ms) return v;
      await wait(150);
    }
  };
  await wait(600);
  await selectRow('Brush Terrain');
  // frame the terrain so the strokes land on it
  await page.click('.ibtn[title="Frame selected (F)"]');
  await wait(600);
  const before = (await data('terrainInfo', { objectId: 'brush-terrain' })).result;
  await tool('Sculpt');
  check(await page.$eval('.brushtools', (e) => e.textContent.includes('Brush Size')), 'terrain Inspector shows the Sculpt tool settings');
  await stroke();
  const sculpted = await until(async () => {
    const i = (await data('terrainInfo', { objectId: 'brush-terrain' })).result;
    return i.sculpted && i.maxHeight > before.maxHeight + 0.2 ? i : null;
  });
  check(!!sculpted, `sculpt brush stroke in the Scene view raised the terrain (max ${before.maxHeight.toFixed(2)} → ${sculpted?.maxHeight.toFixed(2)} m)`);
  st = await state();
  check(st.history.undo[st.history.undo.length - 1]?.startsWith('sculpt terrain'), `one stroke = one undo step (${st.history.undo[st.history.undo.length - 1]})`);
  await shot('14-sculpt');

  await tool('Paint');
  await page.evaluate(() => [...document.querySelectorAll('.protorow')][1]?.click());
  await stroke(0.48, 0.52);
  const painted = await until(async () => (await state()).project.scenes[0].objects.find((o) => o.id === 'brush-terrain')?.components[0].props.splatData);
  check(!!painted, 'paint brush wrote a splatmap (texture layer 2)');

  await tool('Trees');
  await stroke(0.5, 0.56);
  const trees = await until(async () => {
    const i = (await data('terrainInfo', { objectId: 'brush-terrain' })).result;
    return i.trees > 0 ? i.trees : 0;
  });
  check(trees > 0, `tree brush placed ${trees} trees`);
  await wait(500);
  await shot('15-trees');

  await selectRow('Brush Rocks');
  await tool('Paint');
  await stroke(0.47, 0.55);
  const rocks = await until(async () => {
    const i = (await data('instancesInfo', { objectId: 'brush-rocks' })).result;
    return i.count > 0 ? i.count : 0;
  });
  check(rocks > 0, `GPU instancer brush painted ${rocks} instances on the surface`);
  await page.keyboard.press('Escape');
  await wait(300);
  check(!(await page.$('.brushbtn.on')), 'Esc leaves the brush tool');
  // undo the instancer stroke
  await page.click('.tree .trow.sel');
  await page.keyboard.down('Control');
  await page.keyboard.press('z');
  await page.keyboard.up('Control');
  const undone = await until(async () => ((await data('instancesInfo', { objectId: 'brush-rocks' })).result.count === 0 ? true : null), 4000);
  check(!!undone, 'Ctrl+Z removes the painted instances');
  await shot('16-instancer');

  // Close project → save dialog → Hub
  await clickText('.mb-item', 'File');
  await page.waitForSelector('.popup .mi');
  await clickText('.popup .mi', 'Close Project');
  await page.waitForSelector('.modal');
  await shot('12-save-dialog');
  await clickText('.modal .btn', 'Save');
  await page.waitForSelector('.hub', { timeout: 10000 });
  await page.waitForSelector('.hub-tr:not(.head)', { timeout: 5000 }).catch(() => undefined);
  await shot('13-hub-after');
  const listed = await page.$$eval('.hub-tr:not(.head) b', (els) => els.map((e) => e.textContent));
  check(listed.includes('Smoke Test'), `closing returns to the Hub, which lists recent projects (${listed.join(', ')})`);
  check(errors.length === 0, `no console errors (${errors.slice(0, 4).join(' | ')})`);
} catch (e) {
  fails++;
  console.log('FAIL ', e.message);
  if (errors.length) console.log('      console errors:', errors.slice(0, 6).join(' | '));
  await shot('failure');
} finally {
  await browser.close();
  host.kill();
}
console.log(fails ? `${fails} failed` : 'editor smoke passed', `screenshots: ${out}`);
process.exit(fails ? 1 : 0);
