#!/usr/bin/env node
// 全链路自测（方案 5.3）：主菜单 → 角色（购买 + 设为出战）→ 商城（天赋 + 兑换）→ 关卡 →
// 战斗 → 结算（入账 / 解锁下一层）→ 下一层 → 暂停 → 放弃本局 → 回主菜单。
//
// 每一步都用真实鼠标事件点界面上的热点（坐标从调试桥的 taps() 读），不是直接调函数，
// 所以「按钮能不能点、点完有没有反应」这类问题能被抓到。
// 战斗里的胜负用调试手段快进（把 world.time 拨到时长末尾），否则第 1 层要真打 90 秒。
//
// 用法:
//   node tools/dev/play-flow.mjs [--dir game/build/web-mobile] [--port 8767]
//        [--out game/verify-flow] [--width 750] [--height 1334] [--play 8]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');

function parseArgs(argv) {
  const opt = {
    dir: path.join(ROOT, 'game/build/web-mobile'),
    port: 8767,
    out: path.join(ROOT, 'game/verify-flow'),
    width: 750,
    height: 1334,
    play: 8,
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
    else if (a === '--chrome') opt.chrome = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/dev/play-flow.mjs [--dir <构建产物目录>] [--port 8767] [--out <截图前缀>] [--width 750] [--height 1334] [--play 8]');
      process.exit(0);
    }
  }
  return opt;
}

const opt = parseArgs(process.argv.slice(2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 期望值直接从配置表读，不写死数字
const readTable = (name) => {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, `game/assets/resources/data/${name}.json`), 'utf8'));
  return raw.rows || raw;
};
const TALENTS = readTable('talent');
const SHOP = readTable('shop');
const RUNS = readTable('run');
const PLAYERS = readTable('player');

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
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xiyi-flow-'));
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
  const meta = () => evalJs('window.__xiyi.meta()');
  const screenName = () => evalJs('window.__xiyi.screen()');
  const taps = () => evalJs('window.__xiyi.taps()');
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    const file = `${opt.out}-${name}.png`;
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    console.log(`  截图 ${path.relative(ROOT, file)}`);
    return file;
  };

  // 世界坐标 → 页面 CSS 坐标（画布在设计分辨率中心，y 轴翻转）
  let vis = { w: opt.width, h: opt.height };
  const toCss = (p) => ({
    x: Math.round((p.x * opt.width) / vis.w),
    y: Math.round(opt.height - (p.y * opt.height) / vis.h),
  });

  /** 真实点击：按下 → 抬起，中间留 60ms 让引擎收到 touch 事件。 */
  const clickAt = async (css) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: css.x, y: css.y, button: 'none', buttons: 0 });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: css.x, y: css.y, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(60);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: css.x, y: css.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(220);
  };

  /** 按热点 id 点；点不到直接判失败（界面少按钮也会被抓到）。 */
  const tap = async (id) => {
    const list = await taps();
    const hit = list.find((t) => t.id === id);
    if (!hit) throw new Error(`界面上没有热点 ${id}（当前：${list.map((t) => t.id).join(', ')}）`);
    await clickAt(toCss(hit));
    return hit;
  };

  const waitFor = async (expr, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await evalJs(expr)) return true;
      await sleep(120);
    }
    return false;
  };

  // ── 1) 启动 ──
  let readyText = null;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    readyText = await evalJs(`(() => { const el = document.querySelector('#xiyi-ready'); return el ? el.textContent : null; })()`);
    if (readyText) break;
    await sleep(250);
  }
  if (!readyText) throw new Error('60s 内没等到 #xiyi-ready');
  const boot = JSON.parse(readyText);
  check('启动就绪', boot.ready === true, boot.error ? `启动错误: ${boot.error}` : '');
  check('启动无错误', !boot.error, boot.error || '');

  const layout = await evalJs('window.__xiyi.layout()');
  vis = { w: layout.visible[0], h: layout.visible[1] };
  console.log('=== 屏幕适配 ===');
  console.log(JSON.stringify(layout));

  // ── 2) 主菜单 ──
  let s = await snap();
  let m = await meta();
  check('启动落在主菜单', s.screen === 'menu' && s.state === 'menu', `screen=${s.screen} state=${s.state}`);
  let ids = (await taps()).map((t) => t.id);
  check('主菜单有 开始游戏 / 角色 / 商城', ['go-layer', 'go-char', 'go-shop'].every((x) => ids.includes(x)), ids.join(','));
  check('新存档初始值（本地测试值）', m.coins === 500 && m.crystal === 200 && m.xiyu === 5, JSON.stringify({ coins: m.coins, crystal: m.crystal, xiyu: m.xiyu }));
  await shot('1-menu');

  // ── 3) 角色：买下聆汐并设为出战 ──
  await tap('go-char');
  check('进入角色界面', (await screenName()) === 'char');
  await shot('2-char');
  await tap('char-lingxi');
  ids = (await taps()).map((t) => t.id);
  check('未拥有的付费角色显示购买按钮', ids.includes('char-buy'), ids.join(','));
  const lingxi = PLAYERS.find((p) => p.id === 'lingxi');
  const price = lingxi.unlock.price;
  await tap('char-buy');
  m = await meta();
  check('购买聆汐扣潮晶', m.crystal === 200 - price, `crystal=${m.crystal}（价格 ${price}）`);
  check('购买后进入已拥有列表', m.owned.includes('lingxi'), JSON.stringify(m.owned));
  ids = (await taps()).map((t) => t.id);
  check('购买后按钮变成设为出战', ids.includes('char-select') && !ids.includes('char-buy'), ids.join(','));
  await tap('char-select');
  m = await meta();
  check('设为出战写入存档', m.selectedChar === 'lingxi', `selectedChar=${m.selectedChar}`);
  await shot('3-char-bought');
  await tap('back');
  check('返回主菜单', (await screenName()) === 'menu');

  // ── 4) 商城：天赋 + 兑换 ──
  await tap('go-shop');
  check('进入商城', (await screenName()) === 'shop');
  await shot('4-shop');
  const t0 = TALENTS[0];
  const before = await meta();
  await tap(`talent-${t0.id}`);
  m = await meta();
  check('升级天赋扣潮币并 +1 级', m.talents[t0.id] === 1 && m.coins === before.coins - t0.costs[0],
    `lv=${m.talents[t0.id]} coins ${before.coins} → ${m.coins}`);

  await tap('tab-exchange');
  ids = (await taps()).map((t) => t.id);
  check('切到兑换页', ids.some((x) => x.startsWith('exchange-')), ids.join(','));
  const fail = SHOP.find((x) => x.id === 'ex_chaobi_chaosha');
  const coinsBeforeFail = (await meta()).coins;
  await tap(`exchange-${fail.id}`);
  m = await meta();
  check('潮币不够时兑换失败且不扣钱', m.coins === coinsBeforeFail, `coins=${m.coins}`);
  const ok = SHOP.find((x) => x.id === 'ex_chaojing_chaobi');
  const b2 = await meta();
  await tap(`exchange-${ok.id}`);
  m = await meta();
  check('潮晶兑换潮币成功', m.crystal === b2.crystal - ok.fromAmount && m.coins === b2.coins + ok.toAmount,
    `crystal ${b2.crystal} → ${m.crystal}，coins ${b2.coins} → ${m.coins}`);
  await shot('5-shop-exchange');
  await tap('back');
  check('返回主菜单', (await screenName()) === 'menu');

  // ── 5) 关卡：只有第 1 层解锁 ──
  await tap('go-layer');
  check('进入关卡界面', (await screenName()) === 'layer');
  ids = (await taps()).map((t) => t.id);
  check('第 1 层可出战', ids.includes('layer-go-layer1'));
  check('第 2~5 层未解锁（没有出战按钮）', !ids.includes('layer-go-layer2') && !ids.includes('layer-go-layer5'), ids.join(','));
  await shot('6-layer');

  // ── 6) 战斗 ──
  await tap('layer-go-layer1');
  await waitFor(`window.__xiyi.state() === 'battle'`);
  s = await snap();
  const run1 = RUNS.find((r) => r.id === 'layer1');
  check('进入战斗', s.state === 'battle' && !!s.player, `state=${s.state} player=${JSON.stringify(s.player)}`);
  check('出战角色是聆汐', (await evalJs('window.__xiyi.game.getWorld().playerId')) === 'lingxi');
  check('战斗层是第 1 层', (await evalJs('window.__xiyi.game.getWorld().run.index')) === 1);

  // 真实鼠标拖摇杆绕圈打 play 秒
  const baseX = Math.round(opt.width / 2);
  const baseY = Math.round(opt.height * 0.78);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: baseX, y: baseY, button: 'left', buttons: 1, clickCount: 1 });
  const tStart = Date.now();
  let maxKills = 0;
  let sawBullet = false;
  const target = s.time + opt.play;
  while (Date.now() - tStart < opt.play * 8000) {
    const th = ((Date.now() - tStart) / 4000) * Math.PI * 2;
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: baseX + Math.round(90 * Math.cos(th)),
      y: baseY + Math.round(90 * Math.sin(th)),
      button: 'left',
      buttons: 1,
    });
    await sleep(100);
    const cur = await snap();
    if (!cur || cur.state !== 'battle') break;
    // 战斗里自然升级会弹三选一：点第一张继续
    if (cur.skill && cur.skill.pending) {
      await tap('lv-card-0');
      continue;
    }
    maxKills = Math.max(maxKills, cur.stats.kills);
    if (cur.counts.bullets > 0) sawBullet = true;
    if (cur.time >= target) break;
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: baseX, y: baseY, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(200);
  s = await snap();
  check('战斗时间在推进', s.time > 1, `time=${s.time}`);
  check('摇杆输入生效', Math.abs(s.input.x) + Math.abs(s.input.y) > 0.01 || maxKills > 0, `input=${JSON.stringify(s.input)}`);
  check('自动攻击出弹', sawBullet, `kills=${maxKills}`);
  await shot('7-battle');

  // ── 6.5) 升级三选一 ──
  {
    const need = await evalJs(`(() => { const w = window.__xiyi.game.getWorld(); const r = w.cfg.find('level', String(w.stats.level)); return r ? r.xpNeed - w.stats.xp + 1 : 1e6; })()`);
    await evalJs(`window.__xiyi.addXp(${need})`);
    const shown = await waitFor(`window.__xiyi.screen() === 'levelup'`, 6000);
    check('升级弹出三选一面板', shown, `screen=${await screenName()}`);
    let sk = await evalJs('window.__xiyi.skill()');
    check('三选一有 3 张卡', !!sk.pending && sk.pending.length === 3, sk.pending ? sk.pending.map((c) => `${c.kind}:${c.name}`).join(' | ') : 'null');
    const ids2 = (await taps()).map((t) => t.id);
    check('面板有 3 张卡 + 刷新 + 跳过', ['lv-card-0', 'lv-card-1', 'lv-card-2', 'lv-refresh', 'lv-skip'].every((x) => ids2.includes(x)), ids2.join(','));
    check('升级时世界停住', (await evalJs('window.__xiyi.game.getWorld().pendingChoice')) !== null);
    await shot('7b-levelup');

    const before = sk.pending.map((c) => c.id).join(',');
    const r0 = sk.refreshesLeft;
    await tap('lv-refresh');
    sk = await evalJs('window.__xiyi.skill()');
    check('刷新换了一组卡', !!sk.pending && sk.pending.map((c) => c.id).join(',') !== before, sk.pending ? sk.pending.map((c) => c.name).join(' | ') : 'null');
    check('免费刷新次数 -1', sk.refreshesLeft === r0 - 1, `剩 ${sk.refreshesLeft}`);

    const n0 = sk.actives.length + sk.passives.length;
    await tap('lv-card-0');
    const closed = await waitFor(`window.__xiyi.screen() === 'battle'`, 4000);
    check('选完面板关闭回到战斗', closed, `screen=${await screenName()}`);
    sk = await evalJs('window.__xiyi.skill()');
    check('选中的技能进了技能栏', sk.actives.length + sk.passives.length === n0 + 1, JSON.stringify({ actives: sk.actives, passives: sk.passives }));

    // 再升一级，这次选跳过
    const need2 = await evalJs(`(() => { const w = window.__xiyi.game.getWorld(); const r = w.cfg.find('level', String(w.stats.level)); return r ? r.xpNeed - w.stats.xp + 1 : 1e6; })()`);
    await evalJs(`window.__xiyi.addXp(${need2})`);
    await waitFor(`window.__xiyi.screen() === 'levelup'`, 6000);
    const coins0 = (await evalJs('window.__xiyi.skill()')).coins;
    await tap('lv-skip');
    const closed2 = await waitFor(`window.__xiyi.screen() === 'battle'`, 4000);
    sk = await evalJs('window.__xiyi.skill()');
    check('跳过关闭面板并 +15 局内潮币', closed2 && sk.coins === coins0 + 15, `coins=${sk.coins}`);
    await sleep(400);
    await shot('7c-skills');
  }

  // ── 7) 快进到层末 → 潮主登场 → 击杀潮主 → 结算（验证通关入账链路） ──
  const coinsBeforeClear = (await meta()).coins;
  await evalJs(`(() => { const w = window.__xiyi.game.getWorld(); w.time = w.run.duration - 0.2; })()`);
  const bossUp = await waitFor(`!!window.__xiyi.boss()`, 6000);
  const bossInfo = await evalJs('window.__xiyi.boss()');
  check('层末刷出潮主（不再按时间结算）', bossUp && bossInfo && bossInfo.maxHp > 0, bossInfo ? `${bossInfo.refId} ${bossInfo.hp}/${bossInfo.maxHp}` : '无');
  const notEnded = (await evalJs('window.__xiyi.state()')) === 'battle';
  check('潮主在场时战斗继续', notEnded, `state=${await evalJs('window.__xiyi.state()')}`);
  await sleep(1200);
  await shot('7d-boss');
  await evalJs('window.__xiyi.killBoss()');
  const ended = await waitFor(`window.__xiyi.state() === 'result'`, 10000);
  check('战斗结束进入结算', ended, `state=${await evalJs('window.__xiyi.state()')}`);
  const kills1 = await evalJs('window.__xiyi.game.getWorld().stats.kills');
  const bonusCoins = await evalJs('window.__xiyi.game.getWorld().coins');
  m = await meta();
  const gain = m.coins - coinsBeforeClear;
  check('通关入账 = 通关奖励 + 击杀奖励 + 局内潮币', gain === run1.reward.clearCoins + kills1 * run1.reward.killCoins + bonusCoins,
    `+${gain}（通关 ${run1.reward.clearCoins} + 击杀 ${kills1}×${run1.reward.killCoins}）`);
  check('汐羽入账', m.xiyu === 5 + run1.reward.clearXiyu, `xiyu=${m.xiyu}`);
  check('已通关层数 +1', m.cleared === 1, `cleared=${m.cleared}`);
  ids = (await taps()).map((t) => t.id);
  check('结算面板有 下一层 / 再来一次 / 主菜单', ['result-next', 'result-again', 'result-menu'].every((x) => ids.includes(x)), ids.join(','));
  await shot('8-result');

  // ── 8) 下一层 ──
  await tap('result-next');
  await waitFor(`window.__xiyi.state() === 'battle'`);
  check('进入第 2 层', (await evalJs('window.__xiyi.game.getWorld().run.index')) === 2);
  check('出战角色仍是聆汐', (await evalJs('window.__xiyi.game.getWorld().playerId')) === 'lingxi');
  await sleep(1500);
  await shot('9-layer2');

  // ── 9) 暂停 → 放弃本局 ──
  const pauseCss = {
    x: Math.round(opt.width / 2 + (vis.w / 2 - 48)),
    y: Math.round(opt.height - (opt.height / 2 + (vis.h / 2 - 58))),
  };
  await clickAt(pauseCss);
  check('点暂停按钮弹出暂停面板', (await screenName()) === 'pause', `screen=${await screenName()}`);
  await shot('10-pause');
  const before2 = await meta();
  const run2 = RUNS.find((r) => r.id === 'layer2');
  const kills2 = await evalJs('window.__xiyi.game.getWorld().stats.kills');
  const bonus2 = await evalJs('window.__xiyi.game.getWorld().coins');
  await tap('pause-quit');
  m = await meta();
  check('放弃本局回主菜单', (await screenName()) === 'menu');
  check('放弃只结算击杀奖励 + 局内潮币', m.coins === before2.coins + kills2 * run2.reward.killCoins + bonus2,
    `+${m.coins - before2.coins}（击杀 ${kills2}×${run2.reward.killCoins}）`);
  check('局数 +1', m.runs === before2.runs + 1, `runs=${m.runs}`);

  // ── 10) 存档落盘 ──
  const saved = await evalJs(`(() => { try { return JSON.parse(localStorage.getItem('xiyi_save_v1')); } catch (e) { return null; } })()`);
  check('存档写进本地存储', !!saved && saved.selectedChar === 'lingxi' && saved.cleared === 1,
    saved ? `selectedChar=${saved.selectedChar} cleared=${saved.cleared} coins=${saved.coins}` : 'null');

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
