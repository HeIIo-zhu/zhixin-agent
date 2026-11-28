/*!
 * 知心 · 客服智能接待辅助插件 v1.0.0
 * 构建时间：2026-10-12T07:12:50.678Z
 * 用法：<script type="module" src="/dist/zhixin-plugin.js"></script>
 *       <zhixin-assist api-base="..." token="..." session-id="..."></zhixin-assist>
 * 本文件由 scripts/build.mjs 生成，请勿直接修改；改 src/plugin/index.js 后重新 npm run build
 */
/**
 * 知心 · 客服智能接待辅助插件（可嵌入单文件 · 零依赖）
 *
 * 真实嵌入所需的能力，这里都做了：
 *   · Custom Element + Shadow DOM —— 样式双向隔离，不会污染宿主工作台，也不被宿主覆盖
 *   · 纯 ES Module，无构建、无框架 —— 宿主已有 React/Vue/jQuery 都不冲突
 *   · 事件契约：通过 CustomEvent 把「采用话术 / 转人工」交回宿主，插件不抢输入框
 *   · 全量转义 —— 顾客消息是不可信输入，直接拼进 innerHTML 就是 XSS，宿主页面会被打入
 *   · 失败可见 —— 接口不通、令牌错误、降级都有明确状态，不会白屏
 *
 * 用法：
 *   <script type="module" src="/dist/zhixin-plugin.js"></script>
 *   <zhixin-assist api-base="http://127.0.0.1:8787" token="xxx" session-id="S123"></zhixin-assist>
 */

const VERSION = '1.0.0';

const CSS = `
:host{--zx-ink:#1B2A6B;--zx-coral:#FF6F61;--zx-bg:#FBF7F2;--zx-warn:#F5A623;--zx-danger:#E5484D;--zx-ok:#2FA36B;
  display:block;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
  font-size:13px;line-height:1.6;color:#22293A;background:#fff;border-radius:14px;
  border:1px solid #E6E9F0;box-shadow:0 6px 22px rgba(27,42,107,.08);overflow:hidden;
  width:100%;box-sizing:border-box}
*{box-sizing:border-box}
button{font-family:inherit;font-size:12px;cursor:pointer;border:none;background:none;color:inherit}
.hd{display:flex;align-items:center;gap:6px;padding:10px 12px;background:linear-gradient(90deg,#FF6F61,#FF8C7F);color:#fff;font-weight:700;flex-wrap:nowrap;overflow:hidden}
.hd .ttl{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;flex:0 1 auto}
.hd .ver{background:rgba(255,255,255,.2);border-radius:6px;padding:1px 6px;font-size:10px;font-weight:600;flex:none}
.hd .sp{flex:1 1 auto}
.hd .hdchip{max-width:132px;overflow:hidden;text-overflow:ellipsis;flex:none;background:rgba(255,255,255,.22);color:#fff}
.hd button{background:rgba(255,255,255,.18);border:1px solid rgba(255,255,255,.4);color:#fff;border-radius:7px;padding:3px 8px;flex:none;white-space:nowrap}
.body{padding:11px 12px;max-height:660px;overflow-y:auto}
.body::-webkit-scrollbar{width:8px}.body::-webkit-scrollbar-thumb{background:#D8D0C4;border-radius:8px}
.blk{margin-bottom:13px}
.blk:last-child{margin-bottom:0}
.blk>h4{margin:0 0 7px;font-size:12.5px;color:var(--zx-ink);display:flex;align-items:center;gap:6px}
.chip{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:20px;font-size:11px;font-weight:600;white-space:nowrap}
.c-low{background:#EAF7F0;color:#1F7A4F}.c-mid{background:#FFF6E6;color:#9A6400}.c-high{background:#FDECEC;color:#B4282D}
.c-ink{background:#EEF1FA;color:#1B2A6B}.c-gray{background:#F2F0EC;color:#6B7280}.c-coral{background:#FFF0EE;color:#C2453A}
.core{background:linear-gradient(135deg,#FFF3F1,#FFE9E6);border:1px solid #FFC9C2;border-radius:12px;padding:11px 12px}
.core .l{font-size:10.5px;font-weight:700;color:#C2453A;letter-spacing:.4px}
.core .v{font-size:14px;font-weight:700;color:#8E2F26;margin-top:3px}
.kb{border-left:3px solid var(--zx-ink);background:#F8FAFF;border-radius:0 10px 10px 0;padding:8px 10px;margin-bottom:7px}
.kb .t{font-size:12.5px;font-weight:700;color:var(--zx-ink)}
.kb .c{font-size:11.5px;color:#4B5563;margin-top:3px;white-space:pre-wrap}
.kb .m{font-size:10.5px;color:#8892A6;margin-top:4px}
.sug{border:1px solid #EDF0F5;border-radius:12px;padding:10px 11px;margin-bottom:8px;background:#fff;transition:.15s}
.sug:hover{border-color:#FFC9C2;box-shadow:0 3px 12px rgba(255,111,97,.1)}
.sug .tag{font-size:10.5px;font-weight:700;padding:2px 7px;border-radius:6px;background:#FFF0EE;color:#C2453A;margin-right:6px}
.sug .txt{font-size:12px;margin:7px 0 8px;white-space:pre-wrap;color:#333B4D}
.btn{padding:5px 11px;border-radius:9px;font-weight:600;transition:.15s}
.btn-p{background:var(--zx-ink);color:#fff}.btn-p:hover{background:#2A3B85}
.btn-c{background:var(--zx-coral);color:#fff}.btn-c:hover{filter:brightness(1.05)}
.btn-g{background:#fff;border:1px solid #E6E9F0;color:var(--zx-ink)}.btn-g:hover{background:#EEF1FA}
.btn:disabled{opacity:.45;cursor:not-allowed}
.tl{position:relative;padding-left:15px;max-height:210px;overflow-y:auto}
.tl:before{content:"";position:absolute;left:4px;top:5px;bottom:5px;width:2px;background:#EAE2D8}
.tl .i{position:relative;padding-bottom:9px}
.tl .i:last-child{padding-bottom:0}
.tl .i:before{content:"";position:absolute;left:-15px;top:5px;width:9px;height:9px;border-radius:50%;background:var(--zx-ink);border:2px solid #fff;box-shadow:0 0 0 1px #EAE2D8}
.tl .i.order:before{background:var(--zx-warn)}.tl .i.ticket:before{background:var(--zx-coral)}
.tl .tm{font-size:10.5px;color:#8892A6}.tl .tt{font-size:11.5px;font-weight:600}.tl .tx{font-size:11px;color:#6B7280}
.row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.notice{background:linear-gradient(135deg,#FFF8EC,#FFF3E0);border:1px solid #F6DFB6;border-radius:11px;padding:9px 11px;font-size:11.5px;color:#8A5B00;line-height:1.6}
.err{background:#FDECEC;border:1px solid #F6C9C9;border-radius:11px;padding:11px;font-size:12px;color:#B4282D}
.empty{padding:22px 12px;text-align:center;color:#8892A6;font-size:12px}
.pop{position:absolute;left:8px;right:8px;top:44px;z-index:9;background:#fff;border:1.5px solid var(--zx-danger);
  border-radius:13px;box-shadow:0 16px 40px rgba(229,72,77,.28);overflow:hidden;animation:zxpop .2s ease}
@keyframes zxpop{from{transform:translateY(-6px);opacity:0}to{transform:none;opacity:1}}
.pop .h{display:flex;align-items:center;gap:6px;padding:8px 11px;background:linear-gradient(90deg,#E5484D,#F2705F);color:#fff;font-weight:700}
.pop .h button{margin-left:auto;color:rgba(255,255,255,.9)}
.pop .b{padding:10px 11px;max-height:300px;overflow-y:auto}
.pop .sec{border:1px solid #FFD9D5;background:#FFF7F6;border-radius:10px;padding:8px 10px;margin-bottom:8px}
.pop .sec.b{border-color:#D6E2FB;background:#F7FAFF}
.pop .lbl{font-size:10.5px;font-weight:700;color:#B4282D;letter-spacing:.3px}
.pop .sec.b .lbl{color:var(--zx-ink)}
.pop .t{font-size:11.5px;margin:5px 0 7px;white-space:pre-wrap}
.pop .f{padding:8px 11px;border-top:1px solid #F6DAD7;background:#FFF9F8;display:flex;gap:6px;flex-wrap:wrap}
.host{position:relative}
.sk{background:linear-gradient(90deg,#F1F3F7 25%,#E7EBF2 37%,#F1F3F7 63%);background-size:400% 100%;animation:zxsk 1.3s infinite;border-radius:8px}
@keyframes zxsk{0%{background-position:100% 50%}100%{background-position:0 50%}}
`;

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const levelClass = l => (l === '高' ? 'c-high' : l === '中' ? 'c-mid' : 'c-low');
const fmtTime = t => (t ? String(t).replace('T', ' ').slice(0, 16) : '');
const pct = v => (typeof v === 'number' ? Math.round(v * 100) + '%' : '—');

class ZhixinAssist extends HTMLElement {
  static get observedAttributes() { return ['session-id', 'customer-id', 'api-base', 'token', 'agent-name']; }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._state = { status: 'idle', data: null, error: null, popover: false };
    this._boundClick = this._onClick.bind(this);
  }

  /* ---------- 属性 ---------- */
  get apiBase() { return (this.getAttribute('api-base') || '').replace(/\/+$/, ''); }
  get token() { return this.getAttribute('token') || ''; }
  get sessionId() { return this.getAttribute('session-id') || ''; }
  get customerId() { return this.getAttribute('customer-id') || ''; }
  get agentName() { return this.getAttribute('agent-name') || '客服'; }

  connectedCallback() {
    this.shadowRoot.addEventListener('click', this._boundClick);
    this._render();
    if (this.sessionId || this.customerId) this.refresh();
  }

  disconnectedCallback() {
    this.shadowRoot.removeEventListener('click', this._boundClick);
  }

  attributeChangedCallback(name, oldV, newV) {
    if (oldV === newV || !this.isConnected) return;
    if (name === 'session-id') this.refresh();
    else this._render();
  }

  /* ---------- 公开 API ---------- */
  /** 重新拉取会话上下文 */
  async refresh() {
    if (!this.apiBase) return this._fail('缺少 api-base 属性', 'CONFIG');
    this._set({ status: 'loading', error: null });
    try {
      const session = this.sessionId ? null : await this._ensureSession();
      const sid = this.sessionId || session?.id;
      if (!sid) throw new Error('无法创建或定位会话');
      const data = await this._req('GET', `/api/v1/sessions/${encodeURIComponent(sid)}/context`);
      this._set({ status: 'ready', data, error: null });
      this._emit('zhixin:ready', { sessionId: sid, data });
    } catch (e) {
      this._fail(e.message, e.code);
    }
  }

  /**
   * 送入一条顾客消息并分析。宿主在收到新消息时调用即可。
   * @returns {Promise<object|null>} 分析结果
   */
  async analyze(text) {
    const sid = this.sessionId || (await this._ensureSession())?.id;
    if (!sid) return null;
    this._set({ status: 'analyzing', error: null });
    try {
      const data = await this._req('POST', `/api/v1/sessions/${encodeURIComponent(sid)}/analyze`, { text, role: 'customer', actor: 'host' });
      this._set({ status: 'ready', data, error: null, popover: data.analysis?.emotion?.level === '高' });
      if (data.analysis?.emotion?.level === '高') this._emit('zhixin:risk', { sessionId: sid, analysis: data.analysis, risks: data.risks });
      return data.analysis;
    } catch (e) {
      this._fail(e.message, e.code);
      return null;
    }
  }

  /** 执行一个业务动作（退款/建单/物流） */
  async act(action, params = {}) {
    const sid = this.sessionId || this._state.data?.session?.id;
    if (!sid) return null;
    try {
      const r = await this._req('POST', `/api/v1/sessions/${encodeURIComponent(sid)}/actions`, { action, ...params, actor: this.agentName });
      await this.refresh();
      return r.result;
    } catch (e) { this._fail(e.message, e.code); return null; }
  }

  destroy() { this.remove(); }

  /* ---------- 内部 ---------- */
  async _ensureSession() {
    if (this._session) return this._session;
    if (!this.customerId) { this._fail('需要提供 session-id 或 customer-id', 'CONFIG'); return null; }
    const r = await this._req('POST', '/api/v1/sessions', { customerId: this.customerId, source: '顾客自助', agentName: this.agentName });
    this._session = r.session;
    this.setAttribute('session-id', r.session.id);
    return r.session;
  }

  async _req(method, path, body) {
    const url = this.apiBase + path;
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(this.token ? { Authorization: 'Bearer ' + this.token } : {})
        },
        body: body ? JSON.stringify(body) : undefined
      });
    } catch (e) {
      const err = new Error(`无法连接分析服务（${url}）：${e.message}`);
      err.code = 'NETWORK';
      throw err;
    }
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* 非 JSON 响应 */ }
    if (!res.ok) {
      const err = new Error(json?.message || `接口返回 HTTP ${res.status}`);
      err.code = json?.error || String(res.status);
      err.status = res.status;
      throw err;
    }
    return json;
  }

  _fail(message, code) {
    this._set({ status: 'error', error: { message, code }, data: this._state.data });
    this._emit('zhixin:error', { message, code });
  }

  _set(patch) { this._state = { ...this._state, ...patch }; this._render(); }

  _emit(name, detail) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  _onClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const d = this._state.data;
    if (act === 'popover-close') return this._set({ popover: false });
    if (act === 'popover-open') return this._set({ popover: true });
    if (act === 'refresh') return this.refresh();
    if (act === 'adopt') {
      const text = d?.replies?.find(r => r.id === btn.dataset.id)?.text || '';
      this._emit('zhixin:adopt', { text, replyId: btn.dataset.id });
      return;
    }
    if (act === 'transfer') {
      const sid = this.sessionId || d?.session?.id;
      this._req('POST', `/api/v1/sessions/${encodeURIComponent(sid)}/transfer`, { actor: this.agentName })
        .then(() => { this._emit('zhixin:transfer', { sessionId: sid }); this._set({ popover: false }); return this.refresh(); })
        .catch(err => this._fail(err.message, err.code));
      return;
    }
  }

  /* ---------- 渲染 ---------- */
  _render() {
    const { status, data, error, popover } = this._state;
    const a = data?.analysis;
    const risks = data?.risks || [];
    const highRisk = a?.emotion?.level === '高' || risks.some(r => r.level === '高');

    this.shadowRoot.innerHTML = `
      <style>${CSS}</style>
      <div class="host">
        <div class="hd">
          <span class="ttl">知心 · 接待辅助</span><span class="ver">v${VERSION}</span>
          <span class="sp"></span>
          ${a ? `<span class="chip ${levelClass(a.emotion.level)} hdchip">${esc(a.emotion.emoji || '')}${esc(a.emotion.label)}·${esc(a.emotion.level)}</span>` : ''}
          ${highRisk ? '<button data-act="popover-open" title="查看安抚浮层">🚨 安抚</button>' : ''}
          <button data-act="refresh" title="刷新">↻</button>
        </div>
        ${popover && a ? this._renderPopover(a, risks) : ''}
        <div class="body">${this._renderBody(status, data, error)}</div>
      </div>`;
  }

  _renderBody(status, data, error) {
    if (status === 'error' && !data) {
      return `<div class="err"><b>插件未能加载数据</b><div style="margin-top:5px">${esc(error?.message || '未知错误')}</div>
        <div style="margin-top:5px;font-size:11px;opacity:.8">错误码：${esc(error?.code || '—')}</div>
        <div class="row" style="margin-top:9px"><button class="btn btn-g" data-act="refresh">重试</button></div></div>`;
    }
    if (status === 'loading' && !data) {
      return `<div class="blk"><div class="sk" style="height:56px"></div></div>
        <div class="blk"><div class="sk" style="height:38px"></div></div>
        <div class="blk"><div class="sk" style="height:78px"></div></div>`;
    }
    if (!data) return '<div class="empty">等待会话接入…</div>';

    const a = data.analysis;
    const cust = data.customer || {};
    const risks = data.risks || [];
    const out = [];

    if (status === 'analyzing') out.push('<div class="notice" style="margin-bottom:11px">正在分析最新消息…</div>');
    if (error && data) out.push(`<div class="err" style="margin-bottom:11px">上一步失败：${esc(error.message)}</div>`);
    if (a?.degraded) out.push(`<div class="notice" style="margin-bottom:11px">⚠️ 大模型不可用，已自动降级为规则引擎（${esc(a.degradedReason || '')}）</div>`);

    // 免重复询问：会话接入自动带出的跨源上下文
    const st = data.stats || {};
    out.push(`<div class="blk"><h4>📎 会话接入自动带出</h4>
      <div class="kb" style="border-left-color:var(--zx-ok);background:#F3FBF6">
        <div class="t">订单 ${(data.orders || []).length} 笔 · 工单 ${(data.tickets || []).length} 单 · 历史进线 ${st.sessionCount ?? 0} 次</div>
        <div class="c">${data.order ? `最近订单：${esc(data.order.orderId)} ${esc(data.order.productName)}（${esc(data.order.status)} · 批次 ${esc(data.order.batchNo || '—')}）` : '暂无关联订单'}${
          (data.tickets || []).filter(t => t.status !== '已闭环').length
            ? '\n未闭环工单：' + (data.tickets || []).filter(t => t.status !== '已闭环').map(t => esc(t.type)).join('、') : ''}</div>
      </div></div>`);

    if (!a) {
      out.push('<div class="empty">尚无分析结果。宿主可在收到顾客消息后调用 <code>el.analyze(text)</code>。</div>');
      return out.join('');
    }

    out.push(`<div class="blk"><div class="core"><div class="l">用户核心问题</div>
      <div class="v">${esc(a.coreIssue)}</div>
      <div class="row" style="margin-top:6px">
        <span class="chip c-ink">意图：${esc(a.intent.label)}</span>
        <span class="chip c-gray">置信度 ${pct(a.confidence)}</span>
        <span class="chip c-gray">${esc(a.provider === 'rules' ? '规则引擎' : a.provider)}</span>
      </div>
      ${a.emotion.reason ? `<div style="font-size:11px;margin-top:6px;color:#8E2F26">升级信号：${esc(a.emotion.reason)}</div>` : ''}
      </div></div>`);

    if (risks.length) {
      out.push(`<div class="blk"><div class="notice">${risks.map(r =>
        `⚠️ ${esc(r.type)}（${esc(r.level)}）：${esc(r.detail || '')}`).join('<br/>')}</div></div>`);
    }

    out.push(`<div class="blk"><h4>🎯 个性化依据</h4>
      <div class="row">
        <span class="chip c-ink">肤质：${esc(cust.skinType || '—')}</span>
        <span class="chip c-coral">等级：${esc(cust.level || '—')}</span>
        ${(cust.tags || []).map(t => `<span class="chip c-gray">${esc(t)}</span>`).join('')}
      </div>
      <div style="font-size:11px;color:#8892A6;margin-top:6px">${esc(cust.historySummary || '暂无画像摘要')}</div></div>`);

    out.push(`<div class="blk"><h4>💬 推荐回复（AI 起草 · 客服确认后发出）</h4>${
      (data.replies || []).map(r => `<div class="sug">
        <span class="tag">${esc(r.tag)}</span><b style="color:var(--zx-ink);font-size:12px">${esc(r.title)}</b>
        <div class="txt">${esc(r.text)}</div>
        <div class="row">
          <button class="btn btn-c" data-act="adopt" data-id="${esc(r.id)}">采用</button>
          <button class="btn btn-g" data-act="adopt" data-id="${esc(r.id)}" data-draft="1">填入输入框</button>
        </div></div>`).join('') || '<div class="empty">暂无推荐</div>'}</div>`);

    out.push(`<div class="blk"><h4>📚 相关知识条目（BM25 检索）</h4>${
      (data.knowledge || []).map(k => `<div class="kb"><div class="t">${esc(k.title)}</div>
        <div class="c">${esc(k.content)}</div><div class="m">${esc(k.category)} · 相关度 ${esc(k.score)}</div></div>`).join('')
      || '<div class="empty">未命中知识</div>'}</div>`);

    const cov = data.timelineCoverage;
    out.push(`<div class="blk"><h4>🕐 用户全轨迹（聊天 × 订单 × 工单）</h4>
      ${cov ? `<div style="font-size:10.5px;color:#8892A6;margin-bottom:6px">数据源整合 ${esc(cov.covered.join('/')) || '—'} · 覆盖 ${pct(cov.coverage)} · 时序${cov.sorted ? '正确' : '异常'}</div>` : ''}
      <div class="tl">${(data.timeline || []).slice(-30).map(t => `<div class="i ${esc(t.kind)}">
        <div class="tm">${esc(fmtTime(t.time))}</div><div class="tt">${esc(t.title)}</div><div class="tx">${esc(t.detail)}</div>
      </div>`).join('') || '<div class="empty">暂无轨迹</div>'}</div></div>`);

    return out.join('');
  }

  _renderPopover(a, risks) {
    const idx = (a.intent && a.intent.key) || 'other';
    const entry = a.coreIssue;
    const empathy = a.llmEmpathy || `${a.emotion.label === '愤怒' ? '非常抱歉让您这么生气，' : '非常抱歉给您带来不好的体验，'}关于您反馈的「${entry}」，我这边已经为您优先处理，请放心。`;
    const advice = `该会话预警等级为「${a.emotion.level}」` +
      (risks.length ? `，命中风险：${risks.map(r => r.type).join('、')}` : '') +
      `。建议由资深客服接管并向主管报备，避免升级为舆情事件。`;
    const transferred = this._state.data?.session?.source === '转人工';
    return `<div class="pop">
      <div class="h">🚨 高预警提醒 · 请立即响应<button data-act="popover-close">✕</button></div>
      <div class="b">
        <div class="sec"><div class="lbl">安抚话术 · 建议立即发送</div>
          <div class="t">${esc(empathy)}</div>
          <div class="row"><button class="btn btn-c" data-act="adopt" data-id="empathy">采用并发送</button>
          <button class="btn btn-g" data-act="adopt" data-id="empathy" data-draft="1">填入输入框</button></div></div>
        <div class="sec b"><div class="lbl">转人工建议</div>
          <div class="t">${esc(advice)}</div>
          <div class="row"><button class="btn btn-p" data-act="transfer" ${transferred ? 'disabled' : ''}>${transferred ? '已转接人工 ✓' : '一键转人工'}</button>
          <button class="btn btn-g" data-act="popover-close">稍后处理</button></div></div>
      </div></div>`;
  }
}

if (!customElements.get('zhixin-assist')) customElements.define('zhixin-assist', ZhixinAssist);

const api = { version: VERSION, element: 'zhixin-assist', ZhixinAssist };
if (typeof window !== 'undefined') window.Zhixin = { ...(window.Zhixin || {}), ...api };
export default api;
export { ZhixinAssist, VERSION };
