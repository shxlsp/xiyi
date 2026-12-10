#!/usr/bin/env node
// 起一个静态服务，把构建产物跑起来（浏览器里直接玩）。
//
// 用法:
//   node tools/serve.mjs [--dir game/build/web-mobile] [--port 8766] [--host 127.0.0.1]
// 然后打开终端里打印的地址。
//
// 只读、不改任何文件；端口被占用时换一个（--port）。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

const opt = {
  dir: path.join(ROOT, 'game/build/web-mobile'),
  port: 8766,
  host: '127.0.0.1',
};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--dir') opt.dir = path.resolve(argv[++i]);
  else if (a === '--port') opt.port = Number(argv[++i]);
  else if (a === '--host') opt.host = argv[++i];
  else if (a === '--help' || a === '-h') {
    console.log('用法: node tools/serve.mjs [--dir <构建产物目录>] [--port 8766] [--host 127.0.0.1]');
    process.exit(0);
  }
}

if (!fs.existsSync(path.join(opt.dir, 'index.html'))) {
  console.error(`✗ ${opt.dir} 里没有 index.html，先构建：`);
  console.error('  /Applications/Cocos/Creator/3.8.8/CocosCreator.app/Contents/MacOS/CocosCreator \\');
  console.error('    --project /Volumes/T7/myP/roguelike-xiyi/game \\');
  console.error('    --build "platform=web-mobile;startScene=413fbe2e-63e6-47df-8bd7-c3662ccf0a52" --headless');
  process.exit(1);
}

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

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  const rel = urlPath === '/' ? '/index.html' : urlPath;
  const file = path.join(opt.dir, rel);
  if (!file.startsWith(opt.dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(file).pipe(res);
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`✗ 端口 ${opt.port} 被占用，换一个：node tools/serve.mjs --port ${opt.port + 1}`);
  } else {
    console.error('✗ 起服务失败:', e.message);
  }
  process.exit(1);
});

server.listen(opt.port, opt.host, () => {
  console.log(`✓ 已启动： http://${opt.host === '0.0.0.0' ? '127.0.0.1' : opt.host}:${opt.port}/index.html`);
  console.log(`  目录： ${opt.dir}`);
  console.log('  Ctrl+C 停止');
});
