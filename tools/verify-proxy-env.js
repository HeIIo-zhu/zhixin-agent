#!/usr/bin/env node
/**
 * 验证 server.js 真的会读 .env（而不是只读进程环境变量）。
 *
 * 背景：.env.example 教用户「复制为 .env 再填 Key」，但早期 server.js 没有读 .env 的逻辑，
 *       用户填了 .env 依然报「服务端未配置 DEEPSEEK_API_KEY」，表现为「配了 Key 却没反应」。
 *       本脚本用真实进程 + 真实 HTTP 请求验证这条链路。
 *
 *   node tools/verify-proxy-env.js
 */
'use strict';
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const ENV_FILE = path.join(ROOT, '.env');
const PORT_A = 8137, PORT_B = 8138;

let pass = 0, fail = 0;
const ok = (c, l, e) => { c ? (pass++, console.log('  ✓ ' + l + (e ? '  → ' + e : ''))) : (fail++, console.log('  ✗ ' + l + (e ? '  → ' + e : ''))); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const backup = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8') : null;
const restore = () => { if (backup === null) { try { fs.unlinkSync(ENV_FILE); } catch (e) {} } else { fs.writeFileSync(ENV_FILE, backup, 'utf8'); } };

/** 起一次 server.js，等它输出 .env 加载日志与健康检查可用 */
async function boot(port) {
  const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', d => { out += d.toString(); });
  child.stderr.on('data', d => { out += d.toString(); });
  let health = null;
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    try {
      const r = await fetch('http://127.0.0.1:' + port + '/api/health');
      if (r.ok) { health = await r.json(); break; }
    } catch (e) { /* 还没起来 */ }
  }
  return { child, out: () => out, health, stop: () => { try { child.kill(); } catch (e) {} } };
}

(async () => {
  console.log('\n【1】.env 中的 Key 与 PORT 是否被 server.js 读到');
  {
    fs.writeFileSync(ENV_FILE, '# 测试用，勿提交\nDEEPSEEK_API_KEY=sk-dotenv-probe-value\nPORT=' + PORT_A + '\n', 'utf8');
    const s = await boot(PORT_A);
    ok(!!s.health, '服务在 .env 指定的 PORT=' + PORT_A + ' 上启动（说明 PORT 读到了 .env）');
    ok(/\.env 已加载：.*DEEPSEEK_API_KEY/.test(s.out()), '启动日志确认 .env 被加载', (s.out().match(/\.env 已加载：.*/) || [''])[0].trim());
    ok(s.health && s.health.upstream && s.health.upstream.deepseek === true,
      '★health 报告 deepseek Key 已配置（修复前恒为 false）',
      s.health ? JSON.stringify(s.health.upstream) : '无响应');
    ok(s.health && s.health.upstream.qwen === false, '未填的底座仍报告未配置（不会误报）');
    s.stop();
    await sleep(600);
  }

  console.log('\n【2】.env 里 Key 留空 = 视为未配置（不能误判为已配置）');
  {
    fs.writeFileSync(ENV_FILE, 'DEEPSEEK_API_KEY=\nPORT=' + PORT_B + '\n', 'utf8');
    const s = await boot(PORT_B);
    ok(!!s.health, '空 Key 时服务仍能正常启动（不崩）');
    ok(s.health && s.health.upstream && s.health.upstream.deepseek === false,
      '空 Key 报告为未配置，前端才能正确回落到规则引擎',
      s.health ? JSON.stringify(s.health.upstream) : '无响应');
    s.stop();
    await sleep(600);
  }

  console.log('\n【3】真实环境变量优先于 .env（便于命令行临时覆盖）');
  {
    fs.writeFileSync(ENV_FILE, 'DEEPSEEK_API_KEY=\nPORT=' + PORT_B + '\n', 'utf8');
    const child = spawn(process.execPath, ['server.js'], {
      cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
      env: Object.assign({}, process.env, { DEEPSEEK_API_KEY: 'sk-real-env-wins', PORT: String(PORT_A) })
    });
    let out = ''; child.stdout.on('data', d => out += d.toString());
    let health = null;
    for (let i = 0; i < 40; i++) { await sleep(250); try { const r = await fetch('http://127.0.0.1:' + PORT_A + '/api/health'); if (r.ok) { health = await r.json(); break; } } catch (e) {} }
    ok(!!health && health.upstream.deepseek === true,
      '★进程环境变量覆盖 .env 中的空值（真实 Key 生效）',
      health ? JSON.stringify(health.upstream) : '无响应');
    ok(!/\.env 已加载/.test(out), '.env 里没有可覆盖的键时不谎报「已加载」');
    child.kill();
    await sleep(600);
  }

  restore();
  console.log('\n' + (fail ? `❌ ${fail} 项失败 / 共 ${pass + fail} 项` : `✅ 全部通过：${pass} 项`));
  console.log('（.env 已恢复原状）\n');
  process.exit(fail ? 1 : 0);
})().catch(e => { restore(); console.error('FATAL: ' + e.message); process.exit(2); });
