/**
 * 极简测试框架（零依赖）。
 * 只提供真实测试必需的东西：注册、断言、异步支持、失败隔离。
 */
export const tests = [];

export function test(name, fn) { tests.push({ name, fn }); }

export function assert(cond, msg) {
  if (!cond) throw new Error(msg || '断言失败');
}

export function eq(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg ? msg + ' — ' : ''}期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}

export function approx(actual, expected, tolerance, msg) {
  if (typeof actual !== 'number' || Math.abs(actual - expected) > tolerance) {
    throw new Error(`${msg ? msg + ' — ' : ''}期望 ≈${expected}(±${tolerance})，实际 ${actual}`);
  }
}

export function includes(haystack, needle, msg) {
  const h = Array.isArray(haystack) ? haystack : String(haystack);
  if (!h.includes(needle)) {
    throw new Error(`${msg ? msg + ' — ' : ''}期望包含 ${JSON.stringify(needle)}，实际 ${JSON.stringify(h).slice(0, 200)}`);
  }
}

export function notIncludes(haystack, needle, msg) {
  const h = Array.isArray(haystack) ? haystack : String(haystack);
  if (h.includes(needle)) {
    throw new Error(`${msg ? msg + ' — ' : ''}期望不包含 ${JSON.stringify(needle)}`);
  }
}

export function deepEq(actual, expected, msg) {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg ? msg + ' — ' : ''}期望 ${b}，实际 ${a}`);
}

/** 断言异步函数会抛出（并可选校验错误信息） */
export async function rejects(fn, match, msg) {
  let threw = false, err = null;
  try { await fn(); } catch (e) { threw = true; err = e; }
  if (!threw) throw new Error(`${msg ? msg + ' — ' : ''}期望抛出异常，但没有`);
  if (match && !String(err.message).includes(match)) {
    throw new Error(`${msg ? msg + ' — ' : ''}期望错误信息包含 ${JSON.stringify(match)}，实际 ${JSON.stringify(err.message)}`);
  }
  return err;
}

/** 等待条件成立（用于异步收敛，带超时） */
export async function waitFor(fn, { timeoutMs = 3000, intervalMs = 40, message = '等待超时' } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(message);
    await new Promise(r => setTimeout(r, intervalMs));
  }
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));
