#!/usr/bin/env node
/**
 * 知心 · 数据共情者 —— 可选本地服务（零依赖，仅需 Node 18+）
 *
 *   作用一：静态托管 index.html（用 http 来源打开，配置可正常持久化）
 *   作用二：API 代理 —— 前端不再保存明文 Key，由本服务从环境变量 / .env 读取并转发
 *
 *   注意：代理不是「规避 CORS」所必需 —— 实测 DeepSeek 与 DashScope 都放行浏览器直连。
 *   代理的价值在于 Key 不落前端、更接近生产形态；直连则胜在零依赖。
 *
 *   启动（推荐直接双击「启动演示.bat」，会自动起服务并打开浏览器）：
 *     Windows PowerShell :  $env:DASHSCOPE_API_KEY="sk-xxx"; node server.js
 *     macOS / Linux      :  DASHSCOPE_API_KEY=sk-xxx node server.js
 *
 *   不配置任何 Key 也能启动：此时前端自动回落到「规则兜底」引擎，演示照常可跑。
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

/* 零依赖读取同目录 .env。
   背景：.env.example 教用户「复制本文件为 .env 再填 Key」，但此前 server.js
   只读真正的进程环境变量，.env 填了完全不生效 —— 用户会以为「配了 Key 却没反应」。
   真实环境变量优先（便于命令行临时覆盖）。 */
(function loadDotEnv() {
  try {
    const file = path.join(__dirname, '.env');
    if (!fs.existsSync(file)) return;
    const loaded = [];
    fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach(line => {
      const s = line.trim();
      if (!s || s.startsWith('#')) return;
      const i = s.indexOf('=');
      if (i <= 0) return;
      const k = s.slice(0, i).trim();
      let v = s.slice(i + 1).trim();
      if (v.length > 1 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) v = v.slice(1, -1);
      if (!(k in process.env)) { process.env[k] = v; if (v) loaded.push(k); }
    });
    if (loaded.length) console.log('  .env 已加载：' + loaded.join(', '));
  } catch (e) {
    console.warn('  ⚠️  .env 读取失败（忽略，继续用环境变量）：' + e.message);
  }
})();

const PORT = Number(process.env.PORT || 8000);
const ROOT = __dirname;

const DASHSCOPE_API_KEY = process.env.DASHSCOPE_API_KEY || '';
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY || '';
const DASHSCOPE_BASE = process.env.DASHSCOPE_BASE || 'https://dashscope.aliyuncs.com/compatible-mode/v1';
const DEEPSEEK_BASE = process.env.DEEPSEEK_BASE || 'https://api.deepseek.com/v1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

function setCORS(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > (limit || 12 * 1024 * 1024)) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (e) { reject(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

/** 统一的上游调用：provider = qwen | deepseek */
async function callUpstream(payload) {
  const provider = payload.provider === 'deepseek' ? 'deepseek' : 'qwen';
  const key = provider === 'qwen' ? DASHSCOPE_API_KEY : DEEPSEEK_API_KEY;
  const base = (provider === 'qwen' ? DASHSCOPE_BASE : DEEPSEEK_BASE).replace(/\/+$/, '');
  const envName = provider === 'qwen' ? 'DASHSCOPE_API_KEY' : 'DEEPSEEK_API_KEY';

  if (!key) {
    const err = new Error('服务端未配置 ' + envName + '，请设置环境变量后重启，或在前端切换为「规则兜底」');
    err.status = 400;
    throw err;
  }
  const model = payload.model || (provider === 'qwen' ? 'qwen-plus' : 'deepseek-chat');
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  if (!messages.length) {
    const err = new Error('messages 不能为空');
    err.status = 400;
    throw err;
  }

  const res = await fetch(base + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({
      model,
      messages,
      temperature: typeof payload.temperature === 'number' ? payload.temperature : 0.2
    })
  });

  const text = await res.text();
  if (!res.ok) {
    const err = new Error('上游 ' + provider + ' 返回 HTTP ' + res.status + '：' + text.slice(0, 300));
    err.status = res.status;
    throw err;
  }
  try { return JSON.parse(text); }
  catch (e) { throw new Error('上游返回内容无法解析为 JSON'); }
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';

  // 防目录穿越：同时校验"同前缀兄弟目录"（如 zhixin-agent-evil 不能被 startsWith 误放行）
  const target = path.normalize(path.join(ROOT, rel));
  const rootPrefix = ROOT.endsWith(path.sep) ? ROOT : ROOT + path.sep;
  if (target !== ROOT && !target.startsWith(rootPrefix)) { res.writeHead(403); res.end('403 Forbidden'); return; }

  fs.stat(target, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('404 Not Found：' + rel); return; }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300'
    });
    fs.createReadStream(target).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  setCORS(res);
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname || '/';

  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  if (pathname === '/api/health') {
    sendJSON(res, 200, {
      ok: true,
      service: '知心 · 数据共情者 本地代理',
      upstream: { qwen: !!DASHSCOPE_API_KEY, deepseek: !!DEEPSEEK_API_KEY },
      hint: '前端「设置 → 经本地 server.js 代理调用」勾选后即可使用',
      models: {
        qwen: ['qwen-plus', 'qwen-turbo', 'qwen-max', 'qwen-vl-plus'],
        deepseek: ['deepseek-chat']
      }
    });
    return;
  }

  if (pathname === '/api/analyze' && req.method === 'POST') {
    readBody(req)
      .then(callUpstream)
      .then(data => sendJSON(res, 200, data))
      .catch(e => sendJSON(res, e.status && e.status >= 400 && e.status < 600 ? e.status : 502, { error: String(e.message || e) }));
    return;
  }

  if (pathname === '/api/vision' && req.method === 'POST') {
    readBody(req)
      .then(p => callUpstream(Object.assign({}, p, { provider: 'qwen', model: p.model || 'qwen-vl-plus' })))
      .then(data => sendJSON(res, 200, data))
      .catch(e => sendJSON(res, e.status && e.status >= 400 && e.status < 600 ? e.status : 502, { error: String(e.message || e) }));
    return;
  }

  if (pathname.startsWith('/api/')) { sendJSON(res, 404, { error: '未知接口：' + pathname }); return; }

  serveStatic(req, res, pathname);
});

server.listen(PORT, () => {
  const flag = (v) => (v ? '已配置 ✓' : '未配置（回落到规则兜底）');
  console.log('');
  console.log('  知心 · 数据共情者 —— 本地服务已启动');
  console.log('  ─────────────────────────────────────────────');
  console.log('  演示地址     : http://localhost:' + PORT + '/index.html');
  console.log('  健康检查     : http://localhost:' + PORT + '/api/health');
  console.log('  Qwen Key     : ' + flag(DASHSCOPE_API_KEY) + '   [环境变量 DASHSCOPE_API_KEY]');
  console.log('  DeepSeek Key : ' + flag(DEEPSEEK_API_KEY) + '   [环境变量 DEEPSEEK_API_KEY]');
  console.log('  ─────────────────────────────────────────────');
  console.log('  前端使用代理：勾选「设置 → 经本地 server.js 代理调用」');
  console.log('  按 Ctrl + C 停止服务');
  console.log('');
});
