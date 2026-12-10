#!/usr/bin/env node
// 技能特效目检：开一局 → 直接塞一组技能 → 绕圈打几秒 → 截图。
//
// 用途：领域层单测保证「逻辑对」，这个脚本保证「画出来了」——环绕物 / 区域 / 召唤物 /
// 预警圈 / 光束 / 冲击环都能在截图里看到，技能条也在。
//
// 用法:
//   node tools/dev/play-skill.mjs [--dir game/build/web-mobile] [--port 8768]
//        [--out game/verify-skill] [--width 750] [--height 1334] [--play 6]
//        [--skills chaohuan,chaochi,chaolei,zhuiyu] [--seed 7]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const opt = {
    dir: path.join(ROOT, 'game/build/web-mobile'),
    port: 8768,
    out: path.join(ROOT, 'game/verify-skill'),
    width: 750,
    height: 1334,
    play: 6,
    skills: 'chaohuan,chaochi,chaolei,zhuiyu,chaolingzhaohuan,ningchao',
    seed: 7,
    chrome: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir') opt.dir = path.resolve(argv[++i]);
    else if (a === '--port') opt.port = Number(argv[++i]);
    else if (a === '--out') opt.out = path.resolve(argv[++i]);
    else if (a === '--width') opt.width = Number(argv[++i]);
    else if (a === '--height') opt.height = Number(argv[++i]);
    else if (a === '--play') opt.play = Number(argv[++i]);
    else if (a === '--skills') opt.skills = argv[++i];
    else if (a === '--seed') opt.seed = Number(argv[++i]);
    else if (a === '--chrome') opt.chrome = argv[++i];
  }
  return opt;
}
const opt = parseArgs(process.argv.slice(2));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.bin': 'application/octet-stream',
};

function startServer() {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    const rel = urlPath === '/' ? '/index.html' : urlPath;
    const file = path.join(opt.dir, rel);
    if (!file.startsWith(opt.dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(opt.port, '127.0.0.1', () => resolve(server));
  });
}

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xiyi-skill-'));
const chrome = spawn(opt.chrome, [
  '--headless=new',
  '--remote-debugging-port=0',
  `--user-data-dir=${userDataDir}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  `--window-size=${opt.width},${opt.height}`,
  'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });
let chromeErr = '';
chrome.stderr.on('data', (d) => (chromeErr += d.toString()));

async function getWsUrl() {
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  for (let i = 0; i < 100; i++) {
    if (fs.existsSync(portFile)) {
      const [port] = fs.readFileSync(portFile, 'utf8').trim().split('\n');
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        const page = list.find((t) => t.type === 'page');
        if (page) return page.webSocketDebuggerUrl;
      } catch { /* 还没起来 */ }
    }
    await sleep(100);
  }
  throw new Error('Chrome 调试端口没起来:\n' + chromeErr.slice(-800));
}

const logs = [];
const exceptions = [];
function cdp(ws) {
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled') {
      logs.push(`[${msg.params.type}] ${(msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')}`);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      exceptions.push(`${d.text} ${d.exception?.description ?? ''}`.trim());
    }
  });
  return (method, params = {}) => new Promise((resolve, reject) => {
    const myId = ++id;
    pending.set(myId, { resolve, reject });
    ws.send(JSON.stringify({ id: myId, method, params }));
  });
}

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? '  — ' + detail : ''}`);
}

let server = null;
let exitCode = 0;
try {
  server = await startServer();
  const ws = new WebSocket(await getWsUrl());
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  const send = cdp(ws);
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: opt.width, height: opt.height, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${opt.port}/index.html` });

  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`页面内执行失败: ${r.exceptionDetails.text}`);
    return r.result?.value;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    const file = `${opt.out}-${name}.png`;
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    console.log(`  截图 ${path.relative(ROOT, file)}`);
  };

  let readyText = null;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    readyText = await evalJs(`(() => { const el = document.querySelector('#xiyi-ready'); return el ? el.textContent : null; })()`);
    if (readyText) break;
    await sleep(250);
  }
  if (!readyText) throw new Error('60s 内没等到 #xiyi-ready');
  const boot = JSON.parse(readyText);
  check('启动就绪', boot.ready === true, boot.error || '');

  await evalJs(`window.__xiyi.start('axi', 'layer1', ${opt.seed})`);
  await sleep(500);
  const ids = opt.skills.split(',').map((s) => s.trim()).filter(Boolean);
  // 直接给技能（跳过三选一）：等级 3，够看清特效
  await evalJs(`(() => {
    const w = window.__xiyi.game.getWorld();
    const ids = ${JSON.stringify(ids)};
    for (const id of ids) {
      const row = w.cfg.get('skill', id);
      if (!row) continue;
      w.skills.apply({ kind: 'new', id, name: row.name, rarity: row.rarity, icon: row.icon, text: '', tag: '' });
      w.skills.apply({ kind: 'upgrade', id, name: row.name, rarity: row.rarity, icon: row.icon, text: '', tag: '' });
      w.skills.apply({ kind: 'upgrade', id, name: row.name, rarity: row.rarity, icon: row.icon, text: '', tag: '' });
    }
    w.stats.level = 18;
    return w.skills.actives.length;
  })()`);
  const sk0 = await evalJs('window.__xiyi.skill()');
  check('技能已注入', sk0.actives.length + sk0.passives.length === ids.length, `主动 ${sk0.actives.length} 被动 ${sk0.passives.length}`);

  // 绕圈打 play 秒
  const baseX = Math.round(opt.width / 2);
  const baseY = Math.round(opt.height * 0.78);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: baseX, y: baseY, button: 'left', buttons: 1, clickCount: 1 });
  const t0 = Date.now();
  let maxFx = 0;
  let maxZones = 0;
  let maxSummons = 0;
  while (Date.now() - t0 < opt.play * 1000) {
    const th = ((Date.now() - t0) / 4000) * Math.PI * 2;
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: baseX + Math.round(90 * Math.cos(th)),
      y: baseY + Math.round(90 * Math.sin(th)),
      button: 'left',
      buttons: 1,
    });
    await sleep(120);
    const s = await evalJs('window.__xiyi.snapshot()');
    if (!s || s.state !== 'battle') break;
    if (s.skill && s.skill.pending) {
      // 自然升级弹三选一：点第一张
      const taps = await evalJs('window.__xiyi.taps()');
      const hit = taps.find((t) => t.id === 'lv-card-0');
      if (hit) {
        const css = { x: Math.round((hit.x * opt.width) / 750), y: Math.round(opt.height - (hit.y * opt.height) / 1334) };
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: css.x, y: css.y, button: 'left', buttons: 1, clickCount: 1 });
        await sleep(60);
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: css.x, y: css.y, button: 'left', buttons: 0, clickCount: 1 });
      }
      continue;
    }
    maxFx = Math.max(maxFx, s.view ? s.view.skillFx : 0);
    maxZones = Math.max(maxZones, s.skill.zones);
    maxSummons = Math.max(maxSummons, s.skill.summons);
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: baseX, y: baseY, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(200);

  const s = await evalJs('window.__xiyi.snapshot()');
  check('技能特效节点在场上', maxFx > 0, `同屏最多 ${maxFx} 个常驻特效`);
  check('区域 / 召唤物生成过', maxZones > 0 || maxSummons > 0, `区域 ${maxZones} 召唤 ${maxSummons}`);
  check('战斗在推进', s.time > 1, `time=${s.time} 击杀 ${s.stats.kills}`);
  check('控制台无异常', exceptions.length === 0, exceptions.join(' | '));
  await shot('fx');

  const fail = checks.filter((c) => !c.ok).length;
  console.log(`\n=== 结论：${checks.length - fail}/${checks.length} 通过 ===`);
  if (fail) exitCode = 1;
} catch (e) {
  console.error('✗ 自测中断:', e.message);
  exitCode = 1;
} finally {
  chrome.kill('SIGKILL');
  if (server) server.close();
  await sleep(200);
  fs.rmSync(userDataDir, { recursive: true, force: true });
}
process.exit(exitCode);
