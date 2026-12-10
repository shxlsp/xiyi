#!/usr/bin/env node
// 潮孽 / 潮主目检：层末刷潮主 → 等预警出现 → 截图。
//
// 用途：领域层单测保证「逻辑对」，这个脚本保证「画出来了」——潮主血条、红圈 / 长条 / 扇形预警。
//
// 用法:
//   node tools/dev/play-boss.mjs [--dir game/build/web-mobile] [--port 8769]
//        [--out game/verify-boss] [--width 750] [--height 1334] [--play 8] [--seed 7]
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
    port: 8769,
    out: path.join(ROOT, 'game/verify-boss'),
    width: 750,
    height: 1334,
    play: 6,
    skills: '',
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

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xiyi-boss-'));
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

  const waitFor = async (expr, timeoutMs = 6000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await evalJs(expr)) return true;
      await sleep(150);
    }
    return false;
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
  await sleep(400);

  // 层末：潮主登场
  await evalJs('window.__xiyi.spawnBoss()');
  const up = await waitFor('!!window.__xiyi.boss()', 6000);
  check('潮主登场', up, JSON.stringify(await evalJs('window.__xiyi.boss()')));
  // 直接进阶段 3，让所有招式都放
  await evalJs(`(() => { const w = window.__xiyi.game.getWorld(); const b = w.boss; b.phase = 2; for (let i = 0; i < b.moveCds.length; i++) b.moveCds[i] = 0.2 + i * 0.3; })()`);

  let maxTg = 0;
  let shapes = new Set();
  let shotDone = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < opt.play * 1000) {
    await evalJs('window.__xiyi.heal()');
    const s = await evalJs('window.__xiyi.snapshot()');
    if (!s || s.state !== 'battle') break;
    if (s.skill && s.skill.pending) { await evalJs('window.__xiyi.choose(0)'); continue; }
    const tgs = await evalJs('window.__xiyi.telegraphs()');
    maxTg = Math.max(maxTg, tgs.length);
    for (const t of tgs) shapes.add(t.shape + ':' + t.color);
    if (tgs.length > 0 && shotDone < 3 && Date.now() - t0 > shotDone * 1600) {
      await shot('boss-' + (++shotDone));
    }
    await sleep(150);
  }
  check('预警出现过', maxTg > 0, `同屏最多 ${maxTg} 个`);
  check('出现过多种预警形状', shapes.size >= 2, [...shapes].join(' '));
  const b = await evalJs('window.__xiyi.boss()');
  check('潮主仍在场且战斗没结束', !!(b && b.hp > 0), b ? `hp ${Math.round(b.hp)}/${b.maxHp} 阶段 ${b.phase}` : '无');
  check('控制台无异常', exceptions.length === 0, exceptions.join(' | '));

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
