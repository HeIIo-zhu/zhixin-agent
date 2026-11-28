/**
 * 鉴权：Bearer Token（或 query token），恒定时间比较防时序侧信道。
 * 插件在宿主页面里运行时，token 由宿主通过属性传入，不落 localStorage。
 */
import crypto from 'node:crypto';
import { config } from '../config.js';

export function extractToken(req) {
  const header = req.headers['authorization'] || '';
  const m = /^Bearer\s+(.+)$/i.exec(header);
  if (m) return m[1].trim();
  const x = req.headers['x-zhixin-token'];
  if (x) return String(x).trim();
  try {
    return new URL(req.url, 'http://localhost').searchParams.get('token') || '';
  } catch { return ''; }
}

/** 恒定时间比较：长度不同直接 false，避免 crypto 抛错 */
export function safeEqual(a, b) {
  const ab = Buffer.from(String(a ?? ''));
  const bb = Buffer.from(String(b ?? ''));
  if (ab.length === 0 || ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

/** 无需鉴权的路径（健康检查与静态资源，静态资源本身不含业务数据） */
export function isPublicPath(pathname) {
  return pathname === '/api/v1/health'
      || pathname === '/api/v1/version'
      || !pathname.startsWith('/api/');
}

export function isAuthorized(req, pathname) {
  if (isPublicPath(pathname)) return true;
  return safeEqual(extractToken(req), config.token);
}

/**
 * CORS：默认 `*` 便于本地起步，但配置了具体来源时严格比对，
 * 且不允许在通配来源下携带凭证（否则等于把接口暴露给任意站点）。
 */
export function corsHeaders(req) {
  const origin = req.headers.origin;
  const allowAll = config.allowedOrigins.includes('*');
  const header = {};
  if (!origin) return header;
  if (allowAll) {
    header['Access-Control-Allow-Origin'] = '*';
  } else if (config.allowedOrigins.includes(origin)) {
    header['Access-Control-Allow-Origin'] = origin;
    header['Vary'] = 'Origin';
  } else {
    return null; // 来源不被允许
  }
  header['Access-Control-Allow-Methods'] = 'GET,POST,PATCH,DELETE,OPTIONS';
  header['Access-Control-Allow-Headers'] = 'Content-Type,Authorization,X-Zhixin-Token';
  header['Access-Control-Max-Age'] = '86400';
  if (config.allowCredentials && !allowAll) header['Access-Control-Allow-Credentials'] = 'true';
  return header;
}
