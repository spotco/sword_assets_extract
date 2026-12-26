/**
 * End-to-end headless WebGL browser smoke & real-input verification for:
 *  - /web_level_viewer/ (map extraction & URP visual fixes)
 *  - /web_character_viewer/ (character & animation previewer)
 *  - /demo/ (playable character walking around an extracted map)
 *
 * Usage:
 *   node tests/browser_smoke.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

function loadPlaywright() {
  for (const cand of [
    'playwright-core',
    path.resolve(REPO_ROOT, '../hello_kitty_asset_extract/node_modules/playwright-core'),
  ]) {
    try {
      return require(cand);
    } catch {
      // try next
    }
  }
  throw new Error('playwright-core not found. Install it with `npm i -D playwright-core`.');
}

function findBrowser() {
  const envPath = process.env.CHROME_PATH || process.env.BROWSER_PATH;
  const candidates = [
    envPath,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No Chromium-based browser found on disk.');
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHttp(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function attachErrorCollector(page) {
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err}`));
  page.on('requestfailed', (req) => {
    if (req.failure()?.errorText === 'net::ERR_ABORTED') return;
    errors.push(`requestfailed: ${req.method()} ${req.url()} (${req.failure()?.errorText})`);
  });
  return {
    reset() { errors.length = 0; },
    assertClean(label) {
      assert.equal(errors.length, 0, `[${label}] Browser errors:\n  ${errors.join('\n  ')}`);
    },
  };
}

async function main() {
  const { chromium } = loadPlaywright();
  const outDir = path.join(REPO_ROOT, 'temp', 'smoke_shots');
  fs.mkdirSync(outDir, { recursive: true });

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const srv = spawn(process.env.PYTHON || 'python', [path.join(REPO_ROOT, 'server.py')], {
    cwd: REPO_ROOT,
    env: { ...process.env, PORT: String(port), PYTHONUNBUFFERED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const browser = await chromium.launch({
    executablePath: findBrowser(),
    headless: true,
    args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
  });

  try {
    await waitForHttp(`${baseUrl}/api/characters`);
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errs = attachErrorCollector(page);

    // 1. Verify Level Viewer across the 3 formerly buggy maps
    for (const m of ['stage_alm-os-da00201', 'stage_desert-os-da01201', 'stage_plain-cp-ni00301']) {
      errs.reset();
      await page.goto(`${baseUrl}/web_level_viewer/?map=${m}`, { waitUntil: 'networkidle' });
      await page.waitForFunction(
        () => {
          const sum = document.getElementById('summary')?.textContent || '';
          return sum.includes('tris)') && sum.includes('textures)');
        },
        null,
        { timeout: 10000 },
      );
      const status = await page.textContent('#status');
      assert.ok(status.includes('tiles'), `Unexpected status for ${m}: ${status}`);
      errs.assertClean(`level_viewer:${m}`);
      console.log(`PASS [level_viewer:${m}] ${status}`);
    }

    // 2. Verify Character Viewer
    errs.reset();
    await page.goto(`${baseUrl}/web_character_viewer/?char=hknightspaladinfset01`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__CHAR_VIEWER__?.charData), null, { timeout: 10000 });
    await page.waitForTimeout(300);
    await page.locator('.quick-btn', { hasText: /^walk$/i }).first().click();
    await page.waitForTimeout(250);
    await page.locator('.dir-btn[data-dir="LF"]').click();
    await page.waitForTimeout(200);
    const charInfo = await page.evaluate(() => ({
      slug: window.__CHAR_VIEWER__.charData.slug,
      action: window.__CHAR_VIEWER__.action,
      dir: window.__CHAR_VIEWER__.dir,
      clips: window.__CHAR_VIEWER__.charData.stats.animationCount,
    }));
    assert.equal(charInfo.slug, 'hknightspaladinfset01');
    assert.equal(charInfo.action, 'walk');
    assert.equal(charInfo.dir, 'LF');
    assert.ok(charInfo.clips >= 100);
    errs.assertClean('character_viewer');
    console.log(`PASS [character_viewer] Gloria walk [LF], ${charInfo.clips} clips`);

    // 3. Verify Playable Demo with real WASD movement, jump, attack, and hero/map switch!
    errs.reset();
    await page.goto(`${baseUrl}/demo/`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__DEMO__?.ready), null, { timeout: 15000 });
    await page.waitForTimeout(600);
    await page.locator('.light-pill[data-preset="yassified"]').click();
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(outDir, 'demo_bazaar_yassified.png') });
    await page.locator('.light-pill[data-preset="prettier"]').click();
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(outDir, 'demo_gloria_bazaar_start.png') });

    const startPos = await page.evaluate(() => ({
      x: window.__DEMO__.player.x,
      y: window.__DEMO__.player.y,
      z: window.__DEMO__.player.z,
      hero: window.__DEMO__.charData.displayName,
      map: window.__DEMO__.mapName,
      walkable: window.__DEMO__.walkableTiles.length,
    }));
    assert.equal(startPos.hero, 'Gloria');
    assert.equal(startPos.map, 'stage_alm-os-da00201');
    assert.ok(startPos.walkable > 100);

    // Hold D then W to walk across the Elaman bazaar
    await page.keyboard.down('KeyD');
    await page.waitForTimeout(650);
    await page.screenshot({ path: path.join(outDir, 'demo_gloria_bazaar_walking.png') });
    await page.keyboard.up('KeyD');

    await page.keyboard.down('KeyW');
    await page.waitForTimeout(550);
    await page.keyboard.up('KeyW');

    const movedPos = await page.evaluate(() => ({
      x: window.__DEMO__.player.x,
      z: window.__DEMO__.player.z,
      dir: window.__DEMO__.player.dir,
    }));
    const dist = Math.hypot(movedPos.x - startPos.x, movedPos.z - startPos.z);
    assert.ok(dist > 0.5, `Expected hero to move > 0.5 tiles, moved only ${dist.toFixed(3)}`);

    // Trigger Attack (F) and Jump (Space)
    await page.keyboard.press('KeyF');
    await page.waitForTimeout(220);
    await page.screenshot({ path: path.join(outDir, 'demo_gloria_bazaar_attack.png') });

    await page.keyboard.press('Space');
    await page.waitForTimeout(150);
    const jumping = await page.evaluate(() => window.__DEMO__.player.jumpHeight > 0.05);
    assert.ok(jumping, 'Expected Space to launch hero jump');
    await page.waitForTimeout(500);

    // Switch hero to Beryl (key '1') and switch map to Convallaria Town Square
    await page.keyboard.press('Digit1');
    await page.waitForTimeout(450);
    await page.selectOption('#mapSelect', 'stage_home-os-da00101-002');
    await page.waitForFunction(
      () => window.__DEMO__?.mapName === 'stage_home-os-da00101-002' && document.getElementById('loadingOverlay').hidden,
      null,
      { timeout: 15000 },
    );
    await page.waitForTimeout(500);
    await page.keyboard.down('KeyA');
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(outDir, 'demo_beryl_town_square.png') });
    await page.keyboard.up('KeyA');

    errs.assertClean('playable_demo');
    console.log(`PASS [playable_demo] Gloria moved ${dist.toFixed(2)} tiles on ${startPos.map}, jumped, attacked, switched to Beryl on stage_home-os-da00101-002`);

    // 4. Verify Town RPG Mode (/town/) — animated NPCs, real UI, real dialogue & branching choices!
    errs.reset();
    await page.goto(`${baseUrl}/town/`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__TOWN__?.ready) && document.getElementById('loadingOverlay').hidden, null, { timeout: 15000 });
    await page.waitForTimeout(550);
    // Capture all 3 lighting presets (Standard, Prettier, Fully Yassified)
    for (const preset of ['standard', 'prettier', 'yassified']) {
      await page.locator(`.light-pill[data-preset="${preset}"]`).click();
      await page.waitForTimeout(350);
      await page.screenshot({ path: path.join(outDir, `town_light_${preset}.png`) });
      const activePreset = await page.evaluate(() => window.__TOWN__.lighting.preset);
      assert.equal(activePreset, preset);
    }
    await page.locator('.light-pill[data-preset="prettier"]').click();
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(outDir, 'town_square_overview.png') });

    const townInfo = await page.evaluate(() => ({
      map: window.__TOWN__.mapName,
      hero: window.__TOWN__.player.asset.data.displayName,
      npcNames: window.__TOWN__.npcs.map((n) => n.npcDef.name),
    }));
    assert.equal(townInfo.map, 'stage_home-os-da00101-002');
    assert.ok(townInfo.npcNames.length >= 5, `Expected >= 5 town NPCs, got ${townInfo.npcNames}`);

    // Walk next to Beryl and press E to talk!
    await page.evaluate(() => {
      const beryl = window.__TOWN__.npcs.find((n) => n.npcDef.id === 'beryl');
      window.__TOWN__.player.x = beryl.x + 1.1;
      window.__TOWN__.player.y = beryl.y;
      window.__TOWN__.player.z = beryl.z + 0.5;
    });
    await page.waitForTimeout(250);
    const promptVisible = await page.isVisible('#talkPrompt');
    assert.ok(promptVisible, 'Expected Talk prompt to appear when near Beryl');
    await page.screenshot({ path: path.join(outDir, 'town_near_beryl.png') });

    await page.keyboard.press('KeyE');
    await page.waitForTimeout(150);
    await page.keyboard.press('Space'); // fast-finish typewriter to show choices
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(outDir, 'town_dialogue_beryl_choices.png') });

    const dlgState = await page.evaluate(() => ({
      open: window.__TOWN__.dialogue.open,
      speaker: document.getElementById('dlgSpeaker').textContent,
      text: document.getElementById('dlgText').textContent,
      source: document.getElementById('dlgSource').textContent,
      choiceCount: document.querySelectorAll('.choice-btn').length,
    }));
    assert.equal(dlgState.open, true);
    assert.equal(dlgState.speaker, 'Beryl');
    assert.ok(dlgState.text.includes('experiments'), `Unexpected Beryl line: ${dlgState.text}`);
    assert.ok(dlgState.source.includes('workshop_dialog_text'), `Unexpected source: ${dlgState.source}`);
    assert.ok(dlgState.choiceCount >= 2, 'Expected >= 2 real dialogue choices');

    // Pick choice 1 and advance through to complete Beryl's quest step
    await page.keyboard.press('Digit1');
    await page.waitForTimeout(150);
    await page.keyboard.press('Space'); // finish line 1
    await page.waitForTimeout(100);
    await page.keyboard.press('Space'); // next line 2
    await page.waitForTimeout(100);
    await page.keyboard.press('Space'); // finish line 2
    await page.waitForTimeout(100);
    await page.keyboard.press('Space'); // next line 3 (triggers tested_beryl_potion)
    await page.waitForTimeout(150);
    await page.keyboard.press('Space'); // finish line 3
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(outDir, 'town_dialogue_beryl_excited.png') });
    await page.keyboard.press('Space'); // close dialogue
    await page.waitForTimeout(200);

    const questCountAfter = await page.textContent('#questCount');
    assert.ok(questCountAfter.startsWith('1 /'), `Expected 1 completed quest step, got ${questCountAfter}`);

    // Also talk to the Mysterious Cat!
    await page.evaluate(() => {
      const cat = window.__TOWN__.npcs.find((n) => n.npcDef.id === 'secretcat');
      window.__TOWN__.player.x = cat.x + 1.0;
      window.__TOWN__.player.y = cat.y;
      window.__TOWN__.player.z = cat.z + 0.5;
    });
    await page.waitForTimeout(200);
    await page.keyboard.press('KeyE');
    await page.waitForTimeout(150);
    await page.keyboard.press('Space');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(outDir, 'town_dialogue_cat.png') });
    const catText = await page.textContent('#dlgText');
    assert.ok(catText.includes('fish'), `Unexpected Cat line: ${catText}`);

    errs.assertClean('town_rpg');
    console.log(`PASS [town_rpg] ${townInfo.npcNames.length} NPCs (${townInfo.npcNames.join(', ')}), real UI & real dialogues verified, quest=${questCountAfter}`);
    console.log(`Screenshots saved to ${outDir}`);
  } finally {
    await browser.close();
    srv.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
