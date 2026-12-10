#!/usr/bin/env node
// 可玩切片自测（方案 5.3 第 4 层）：起静态服务 → 无头 Chrome 跑 dev 构建 →
// 用真实鼠标事件拖摇杆 → 读 window.__xiyi 快照做断言 → 截图。
//
// 验的是「一屏内玩家能动、自动攻击、杀敌、捡经验升级」这条最小循环在真运行时里成立，
// 不是领域层的单测（那在 tests/ 里）。
//
// 用法:
//   node tools/dev/play-slice.mjs [--dir game/build/web-mobile] [--port 8766]
//        [--seconds 24] [--out game/verify-slice] [--width 750] [--height 1334]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');

function parseArgs(argv) {
  const opt = {
    dir: path.join(ROOT, 'game/build/web-mobile'),
    port: 8766,
    seconds: 24,
    out: path.join(ROOT, 'game/verify-slice'),
    width: 750,
    height: 1334,
    chrome: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir') opt.dir = path.resolve(argv[++i]);
    else if (a === '--port') opt.port = Number(argv[++i]);
    else if (a === '--seconds') opt.seconds = Number(argv[++i]);
    else if (a === '--out') opt.out = path.resolve(argv[++i]);
    else if (a === '--width') opt.width = Number(argv[++i]);
    else if (a === '--height') opt.height = Number(argv[++i]);
    else if (a === '--chrome') opt.chrome = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/dev/play-slice.mjs [--dir <构建产物目录>] [--port 8766] [--seconds 24] [--out <截图前缀>] [--width 750] [--height 1334]');
      process.exit(0);
    }
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ───────── 静态服务 ─────────
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.bin': 'application/octet-stream',
  '.ico': 'image/x-icon',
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

// ───────── CDP ─────────
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xiyi-slice-'));
const chromeArgs = [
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
];
const chrome = spawn(opt.chrome, chromeArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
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
      } catch {
        /* 还没起来 */
      }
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
      const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      logs.push(`[${msg.params.type}] ${text}`);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      exceptions.push(`${d.text} ${d.exception?.description ?? ''}`.trim());
    } else if (msg.method === 'Log.entryAdded') {
      logs.push(`[log:${msg.params.entry.level}] ${msg.params.entry.text}`);
    }
  });
  return (method, params = {}) =>
    new Promise((resolve, reject) => {
      const myId = ++id;
      pending.set(myId, { resolve, reject });
      ws.send(JSON.stringify({ id: myId, method, params }));
    });
}

// ───────── 断言 ─────────
const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? '  — ' + detail : ''}`);
}

let exitCode = 0;
let server = null;
try {
  server = await startServer();
  const wsUrl = await getWsUrl();
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  const send = cdp(ws);
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: opt.width, height: opt.height, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${opt.port}/index.html` });

  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`页面内执行失败: ${r.exceptionDetails.text}`);
    return r.result?.value;
  };
  const snap = () => evalJs('window.__xiyi ? window.__xiyi.snapshot() : null');
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    const file = `${opt.out}-${name}.png`;
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    console.log(`  截图 ${file}`);
    return file;
  };

  // 1) 等就绪
  const deadline = Date.now() + 60000;
  let ready = null;
  while (Date.now() < deadline) {
    ready = await evalJs(`(() => { const el = document.querySelector('#xiyi-ready'); return el ? el.textContent : null; })()`);
    if (ready) break;
    await sleep(250);
  }
  if (!ready) throw new Error('60s 内没等到 #xiyi-ready');
  const boot = JSON.parse(ready);
  check('启动就绪', boot.ready === true, boot.error ? `启动错误: ${boot.error}` : '');
  check('启动无错误', !boot.error, boot.error || '');

  const layout = await evalJs('window.__xiyi.layout()');
  console.log('=== 屏幕适配 ===');
  console.log(JSON.stringify(layout));
  check('设计分辨率 = 750×1334', layout.design[0] === 750 && layout.design[1] === 1334, layout.design.join('×'));
  check('脚本节点在画布原点', Math.abs(layout.nodeWorld[0] - layout.canvasWorld[0]) < 0.01 && Math.abs(layout.nodeWorld[1] - layout.canvasWorld[1]) < 0.01,
    `node=${layout.nodeWorld.slice(0, 2)} canvas=${layout.canvasWorld.slice(0, 2)}`);
  check('相机与脚本节点同心', layout.camWorld && Math.abs(layout.camWorld[0] - layout.nodeWorld[0]) < 0.01 && Math.abs(layout.camWorld[1] - layout.nodeWorld[1]) < 0.01,
    layout.camWorld ? `cam=${layout.camWorld.slice(0, 2)}` : '没有相机');

  const s0 = await snap();
  check('玩家已生成', !!s0.player, s0.player ? `(${s0.player.x}, ${s0.player.y}) hp=${s0.player.hp}` : '');
  await shot('1-start');

  // 2) 不动 2.5s：敌人应该刷出来
  await sleep(2500);
  const s1 = await snap();
  check('敌人已刷新', s1.counts.enemies > 0, `enemies=${s1.counts.enemies} t=${s1.time}`);
  const p0 = s1.player;

  // 3) 真实鼠标拖拽摇杆：按住屏幕下方 → 往右拖 90px
  const baseX = Math.round(opt.width / 2);
  const baseY = Math.round(opt.height * 0.78);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: baseX, y: baseY, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(120);
  const moved = [];
  for (let i = 1; i <= 8; i++) {
    const x = baseX + Math.round((90 * i) / 8);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: baseY, button: 'left', buttons: 1 });
    await sleep(40);
  }
  await sleep(400);
  const s2 = await snap();
  moved.push(s2.player.x - p0.x);
  check('摇杆输入生效（input.x ≈ 1）', s2.input.x > 0.9, `input=${JSON.stringify(s2.input)}`);
  check('玩家向右移动', s2.player.x - p0.x > 20, `Δx=${s2.player.x - p0.x}`);

  // 4) 绕圈走位打满 seconds 秒游戏时间（无头软件渲染帧率低，按游戏时间算更稳），每 100ms 读一次快照
  const t0 = Date.now();
  let last = s2;
  let maxKills = 0;
  let maxLevel = 1;
  let sawBullet = false;
  let sawDrop = false;
  let minHp = last.player.hp;
  let minY = last.player.y;
  let maxY = last.player.y;
  let shotMid = false;
  const samples = [];
  const targetTime = s2.time + opt.seconds;
  const wallDeadline = Date.now() + opt.seconds * 6000; // 兜底：游戏时间走不动也别卡死
  while (Date.now() < wallDeadline) {
    const th = ((Date.now() - t0) / 4000) * Math.PI * 2;
    const x = baseX + Math.round(90 * Math.cos(th));
    const y = baseY + Math.round(90 * Math.sin(th));
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
    await sleep(100);
    const s = await snap();
    last = s;
    maxKills = Math.max(maxKills, s.stats.kills);
    maxLevel = Math.max(maxLevel, s.stats.level);
    if (s.counts.bullets > 0) sawBullet = true;
    if (s.counts.drops > 0) sawDrop = true;
    minHp = Math.min(minHp, s.player ? s.player.hp : minHp);
    if (s.player) {
      minY = Math.min(minY, s.player.y);
      maxY = Math.max(maxY, s.player.y);
    }
    if (s.ended || s.time >= targetTime) break;
    samples.push(`${s.time.toFixed(1)}s lv${s.stats.level} xp${s.stats.xp} kill${s.stats.kills} hp${s.player ? Math.round(s.player.hp) : '-'} en${s.counts.enemies} bl${s.counts.bullets} dr${s.counts.drops} view${s.view ? s.view.views : '-'}`);
    if (!shotMid && s.time > s2.time + opt.seconds / 2) {
      shotMid = true;
      await shot('2-fight');
    }
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: baseX, y: baseY, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(300);
  const sEnd = await snap();

  console.log('=== 过程采样 ===');
  console.log(samples.join('\n'));
  console.log('=== 结束状态 ===');
  console.log(JSON.stringify(sEnd, null, 2));
  await shot('3-end');

  check('松开后输入归零', Math.abs(sEnd.input.x) < 0.01 && Math.abs(sEnd.input.y) < 0.01, `input=${JSON.stringify(sEnd.input)}`);
  check('打出了子弹', sawBullet, '');
  check('有击杀', maxKills > 0, `kills=${maxKills}`);
  check('捡到经验（等级或经验变化）', maxLevel > 1 || last.stats.xp > 0 || sawDrop, `level=${maxLevel} xp=${last.stats.xp} drops=${sawDrop}`);
  check('表现层有实体视图', last.view && last.view.views > 0, last.view ? JSON.stringify(last.view) : '');
  check('纵向输入也生效（玩家 y 有变化）', maxY - minY > 20, `y ∈ [${Math.round(minY)}, ${Math.round(maxY)}]`);
  console.log(`· 玩家最低血量 ${Math.round(minHp)}（走位躲得好可能不掉血，仅记录）`);
  check('控制台无异常', exceptions.length === 0, exceptions.join(' | '));

  const failed = checks.filter((c) => !c.ok);
  console.log(`\n=== 结论：${checks.length - failed.length}/${checks.length} 通过 ===`);
  if (failed.length) exitCode = 1;
  ws.close();
} catch (e) {
  console.error('✗ 自测失败:', e.message);
  if (logs.length) console.error('=== 控制台（后 30 条）===\n' + logs.slice(-30).join('\n'));
  if (exceptions.length) console.error('=== 异常 ===\n' + exceptions.join('\n'));
  exitCode = 1;
} finally {
  chrome.kill('SIGKILL');
  await sleep(200);
  fs.rmSync(userDataDir, { recursive: true, force: true });
  if (server) server.close();
}
process.exit(exitCode);
