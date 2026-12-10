#!/usr/bin/env node
// 无头浏览器跑 Cocos web-mobile 产物，做运行时验证（建节点 / 渲染 / 控制台报错）。
//
// 为什么不用 `--screenshot` 一次性参数：需要等游戏加载完、读运行时写到 DOM 的结果、
// 抓控制台与异常，这些都要 CDP。用 Node 22 自带的 WebSocket，不装任何依赖。
//
// 用法:
//   node tools/cocos-runtime-check.mjs --url http://127.0.0.1:8765/index.html \
//        --out /tmp/probe.png --wait "#probe-result" --timeout 30000
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function parseArgs(argv) {
  const opt = {
    url: null,
    out: null,
    wait: '#probe-result',
    waitMs: 0,
    timeout: 30000,
    width: 750,
    height: 1334,
    chrome: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') opt.url = argv[++i];
    else if (a === '--out') opt.out = argv[++i];
    else if (a === '--wait') opt.wait = argv[++i];
    else if (a === '--wait-ms') opt.waitMs = Number(argv[++i]);
    else if (a === '--timeout') opt.timeout = Number(argv[++i]);
    else if (a === '--width') opt.width = Number(argv[++i]);
    else if (a === '--height') opt.height = Number(argv[++i]);
    else if (a === '--chrome') opt.chrome = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/cocos-runtime-check.mjs --url <url> [--out <png>] [--wait <css 选择器>] [--wait-ms <固定等待毫秒>] [--timeout 30000] [--width 750] [--height 1334]');
      console.log('  给了 --wait-ms 就只等固定时间再截图（正式包没有 DOM 标记时用）');
      process.exit(0);
    }
  }
  if (!opt.url) {
    console.error('必须给 --url');
    process.exit(2);
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cocos-probe-'));
const chromeArgs = [
  '--headless=new',
  '--remote-debugging-port=0',
  `--user-data-dir=${userDataDir}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  // 无头环境下 WebGL 走 SwiftShader 软件渲染
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  `--window-size=${opt.width},${opt.height}`,
  'about:blank',
];
const chrome = spawn(opt.chrome, chromeArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
let chromeErr = '';
chrome.stderr.on('data', (d) => (chromeErr += d.toString()));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
let resultText = null;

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

let exitCode = 0;
try {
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
  await send('Page.navigate', { url: opt.url });

  const deadline = Date.now() + opt.timeout;
  if (opt.waitMs > 0) {
    // 正式包不写 DOM 标记：只等固定时间，靠截图 + 控制台/异常判断
    await sleep(opt.waitMs);
  } else {
    while (Date.now() < deadline) {
      const r = await send('Runtime.evaluate', {
        expression: `(() => { const el = document.querySelector(${JSON.stringify(opt.wait)}); return el ? el.textContent : null; })()`,
        returnByValue: true,
      });
      if (r.result?.value) {
        resultText = r.result.value;
        break;
      }
      await sleep(250);
    }
  }

  if (opt.out) {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(opt.out, Buffer.from(shot.data, 'base64'));
  }

  console.log('=== 运行时结果 ===');
  if (opt.waitMs > 0) {
    console.log(`（固定等待 ${opt.waitMs}ms，无 DOM 标记）`);
  } else if (resultText) {
    try {
      console.log(JSON.stringify(JSON.parse(resultText), null, 2));
    } catch {
      console.log(resultText);
    }
  } else {
    console.log(`✗ ${opt.timeout}ms 内没等到 ${opt.wait}`);
    exitCode = 1;
  }
  console.log('=== 控制台（后 20 条）===');
  console.log(logs.slice(-20).join('\n') || '（无）');
  console.log('=== 异常 ===');
  console.log(exceptions.join('\n') || '（无）');
  if (exceptions.length) exitCode = 1;
  ws.close();
} catch (e) {
  console.error('✗ 运行失败:', e.message);
  exitCode = 1;
} finally {
  chrome.kill('SIGKILL');
  await sleep(200);
  fs.rmSync(userDataDir, { recursive: true, force: true });
}
process.exit(exitCode);
