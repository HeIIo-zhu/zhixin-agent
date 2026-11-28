# 知心 · 客服智能接待辅助插件

> **这是一个可嵌入任意客服工作台的真实插件，不是演示页面。**
>
> 与同目录下的 `../index.html`（比赛演示 Demo）刻意分开：Demo 用于讲清产品形态与评委动线；
> 本项目用于真接进别人的工作台跑起来。

零运行时依赖（仅 Node 内置模块）· 无需构建工具链 · 真实持久化 · 真实大模型调用路径 · 真实测试。

---

## 一、它和 Demo 的本质差别

Demo 里为了让评委一眼看懂，很多东西是"看起来对"的。本项目把那些地方做成真的：

| 维度 | Demo（`../index.html`） | 本项目（zhixin-plugin） |
|---|---|---|
| 形态 | 一个页面里的三段视图 | **可嵌入插件**：Custom Element + Shadow DOM，宿主只需两行标签 |
| 样式 | 与宿主同处一个文档 | **Shadow DOM 双向隔离**，宿主改 CSS 不会打乱插件，插件也不污染宿主 |
| 数据 | 全在前端内存，刷新即归零 | **SQLite 落盘**（会话/消息/分析/风险卡片/审计日志），重启后仍在 |
| 大模型调用 | 写了但**从未执行过** | 真实 HTTP 客户端：超时/重试退避/SSE 流式，**对着假 OpenAI 服务器做过 20 项验证**，包括 429 重试与降级 |
| 知识检索 | 6 条写死条目 + 标签匹配 | **BM25 检索**（IDF + 长度归一化），15 篇知识库语料，中文单字+二元组分词 |
| 业务动作 | 返回硬编码字符串 | **适配器边界**：退款/建单返回外部系统单号并落 `outbox.jsonl`，接真实 ERP 只需替换适配器 |
| 鉴权 | 无 | Bearer Token + 恒定时间比较 + **CORS 来源白名单** + 滑动窗口限流 |
| 静态资源 | 整目录可读 | **仅 `/examples` 与 `/dist`**（单测证明源码与数据库不可下载） |
| 分析输出 | 直接使用 | **白名单规范化**：近义标签映射、复合标签拆分、置信度 95→0.95、非法值回落规则引擎 |
| 评测 | 自建 16 条，口径含糊 | 30 条独立数据集文件 + 逐类 P/R/F1 + 混淆矩阵 + **置信度校准 ECE**，并明确标注指标的局限 |
| 测试 | 112 项结构断言 | **73 项 Node 测试 + 18 项浏览器嵌入验收** |

---

## 二、快速开始

```bash
# 1) 生成插件分发文件（源码即产物，构建只加版本横幅）
npm run build

# 2) 启动服务（未配 API Key 会自动降级为规则引擎，照常可用）
npm start
```

启动后终端会打印**自动生成的一次性访问令牌**，例如：

```
  服务地址   : http://127.0.0.1:8787
  宿主示例   : http://127.0.0.1:8787/examples/host-workbench.html
  插件分发   : http://127.0.0.1:8787/dist/zhixin-plugin.js
  分析底座   : rules（未配置 API Key，已降级为规则引擎）
  ZHIXIN_TOKEN=3f9c...
```

打开宿主示例页并在 URL 上带令牌：

```
http://127.0.0.1:8787/examples/host-workbench.html?token=3f9c...
```

配置真实大模型（可选）：

```powershell
# Windows PowerShell
$env:DASHSCOPE_API_KEY="sk-你的百炼key"
$env:ZHIXIN_TOKEN="固定令牌"          # 生产必须固定，否则每次重启都会变
npm start
```

```bash
# macOS / Linux
DASHSCOPE_API_KEY=sk-xxx ZHIXIN_TOKEN=xxx npm start
```

---

## 三、宿主接入（三行代码）

```html
<script type="module" src="/dist/zhixin-plugin.js"></script>

<zhixin-assist api-base="http://127.0.0.1:8787" token="xxx" customer-id="C1001" agent-name="李婷"></zhixin-assist>
```

宿主收到顾客消息时调用 `analyze`：

```js
const zx = document.querySelector('zhixin-assist');
zx.analyze('面霜用了红肿发痒，要退款');     // → 分析、渲染、命中高预警时自动弹浮层
```

插件**不接管宿主的输入框**，只通过事件把建议交回去：

```js
zx.addEventListener('zhixin:adopt',    e => replyBox.value = e.detail.text);  // 客服确认后自行发送
zx.addEventListener('zhixin:transfer', e => markTransferred(e.detail.sessionId));
zx.addEventListener('zhixin:risk',     e => toast(`高预警：${e.detail.analysis.emotion.label}`));
zx.addEventListener('zhixin:error',    e => toast(e.detail.message));
zx.addEventListener('zhixin:ready',    e => console.log('插件就绪', e.detail.sessionId));
```

详见 [`docs/接入指南.md`](docs/接入指南.md)。

---

## 四、目录结构

```
zhixin-plugin/
├── src/
│   ├── config.js              环境变量配置 + 底座选择（有 key 用模型，无 key 用规则）
│   ├── domain/                情绪·意图·风险分类体系 / 规则引擎 / 模型输出规范化
│   ├── retrieval/             BM25 实现 + 知识库语料（15 篇）
│   ├── llm/                   OpenAI 兼容客户端（超时·重试·SSE）+ 提示词
│   ├── service/               跨源上下文构建 + 分析编排 + 话术生成
│   ├── adapters/              业务系统适配器边界（默认 local 实现）
│   ├── store/db.js            SQLite 持久化（node:sqlite，零依赖）
│   ├── server/                HTTP 服务 / 鉴权 / 限流
│   ├── eval/                  评测数据集与指标计算
│   └── plugin/index.js        ★ 插件本体（源码即分发文件）
├── dist/zhixin-plugin.js      构建产物（宿主引用的就是这个文件）
├── examples/host-workbench.html  独立第三方宿主页（证明可嵌入）
├── tests/                     73 项 Node 测试 + 18 项浏览器嵌入验收
├── data/                      虚拟业务数据集（赛题格式）
└── var/                       运行时产物：SQLite 数据库、outbox.jsonl
```

---

## 五、API

所有接口需 `Authorization: Bearer <token>`（静态资源与健康检查除外）。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/health` | 健康检查（公开）：底座、适配器、知识库规模 |
| POST | `/api/v1/sessions` | 建会话 `{customerId, source?, agentName?}` |
| GET | `/api/v1/sessions/:id/context` | **插件主接口**：画像+订单+工单+消息+时间轴+分析+话术+知识+风险 |
| POST | `/api/v1/sessions/:id/analyze` | **分析一条顾客消息** `{text}`，返回同上完整载荷 |
| POST | `/api/v1/sessions/:id/messages` | 追加消息（客服回复等） |
| POST | `/api/v1/sessions/:id/transfer` | 转人工 |
| POST | `/api/v1/sessions/:id/actions` | 业务动作 `{action: refund\|ticket\|logistics}` |
| GET | `/api/v1/risk-cards` | 风险卡片（支持 `?status=&type=`） |
| PATCH | `/api/v1/risk-cards/:id` | 推进五步闭环 `{step}` 或置状态 `{status}` |
| GET | `/api/v1/knowledge/search?q=` | BM25 知识检索 |
| GET | `/api/v1/metrics` | 运行时指标 + 数据库统计（含降级率） |
| GET | `/api/v1/audit` | 审计日志 |
| POST | `/api/v1/evaluate` | 跑评测集，返回可复现指标 |

### 分析结果结构

```jsonc
{
  "emotion": { "key": "anxiety", "label": "焦虑", "emoji": "😰", "level": "高",
               "reason": "社交平台曝光/投诉：曝光、小红书；实际使用损伤：红肿、发痒" },
  "intent":  { "key": "refund", "label": "申请退款", "tool": "refund_initiate", "confidence": 0.96 },
  "coreIssue": "产品过敏，要求退款",
  "risks": [{ "type": "舆情投诉", "level": "高", "source": "chat", "reason": "命中敏感传播表述：曝光、小红书" }],
  "provider": "qwen",          // qwen | deepseek | rules
  "degraded": false,           // 模型不可用时为 true
  "degradedReason": null,
  "taxonomyVersion": "1.2.0",
  "promptVersion": "1.1.0"
}
```

---

## 六、测试

```bash
npm test              # 85 项：领域规则 / 情绪极性回归 / 规范化 / BM25 / LLM 客户端 / 持久化 / HTTP API
npm run test:browser  # 18 项：真实浏览器里的插件嵌入验收（Shadow DOM / 样式隔离 / 事件契约）
npm run probe         # 大模型接入探针：验证 Key / 网络 / 模型名 / JSON 模式
npm run eval          # 指标报告 + 逐类明细 + 混淆矩阵
npm run diagnose      # 情绪判定诊断：39 条真实语料逐条打印，误判直接以非零码退出
```

### 接入真实大模型

```powershell
# Windows PowerShell
$env:DEEPSEEK_API_KEY="sk-..."     # 或 $env:DASHSCOPE_API_KEY="sk-..."
npm run probe                       # 先验证能不能通
npm start                           # 通了再起服务
```

`npm run probe` 会依次做三件事：打印生效底座与超时配置 → 发一次最小请求测连通性与延迟 →
用项目提示词跑一条真实样例消息，打印**原始返回**与**规范化结果**（情绪/意图/风险/话术），
并把白名单违规等修正项一并列出来。失败时给出针对性的排查建议（401 Key 无效 / 404 地址或模型名错 /
429 限额 / 网络代理 / JSON 模式不支持）。

也可以从 HTTP 调用同一个探针：

```bash
curl -X POST http://127.0.0.1:8787/api/v1/probe \
  -H "Authorization: Bearer $ZHIXIN_TOKEN" \
  -H "Content-Type: application/json" -d '{"provider":"deepseek"}'
```

**接口地址（无需修改，已内置）：**

| 底座 | Base URL | 模型 |
|---|---|---|
| Qwen（DashScope 兼容模式） | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` / 多模态 `qwen-vl-plus` |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |

**容错设计**：上游若不支持 `response_format`（部分兼容实现会返回 400），客户端会**自动去掉该参数重试一次**；
任何失败都会降级为规则引擎并在结果中标注 `provider: rules`、`degraded: true`、`degradedReason`、
`attemptedProvider`、`errorCode`，同时 `/api/v1/metrics` 的 `runtime.degradationRate` 会累积——
线上最该盯的就是这个指标。

**LLM 客户端测试的方式值得说明**：没有 API Key 也能验证集成代码是否正确 ——
`tests/fake-openai.mjs` 起一个真的说 OpenAI 协议的 HTTP 服务器，
客户端真的发请求、真的解析响应、真的执行 429 重试与超时中止。
这样"未配置 key 所以没法验证"就不再是借口。

浏览器验收脚本会自己启动服务与无头 Chrome，断言：
Custom Element 是否真的升级、Shadow DOM 是否真的隔离（插件 CSS 未泄漏到宿主 `head`）、
分析结果是否真的渲染、点「采用」后宿主的输入框是否真的收到文本、以及 console 是否干净。

---

## 七、配置项

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `PORT` / `HOST` | `8787` / `127.0.0.1` | 监听地址 |
| `ZHIXIN_TOKEN` | 启动时随机生成 | **生产必须固定**，否则每次重启令牌都变 |
| `ZHIXIN_ALLOWED_ORIGINS` | `*` | **生产必须收敛**为宿主域名，逗号分隔 |
| `ZHIXIN_PROVIDER` | `auto` | `auto` / `qwen` / `deepseek` / `rules` |
| `DASHSCOPE_API_KEY` | — | Qwen（阿里开源底座，赛题技术方向） |
| `DEEPSEEK_API_KEY` | — | DeepSeek（备选） |
| `ZHIXIN_LLM_TIMEOUT_MS` / `ZHIXIN_LLM_MAX_RETRIES` | `20000` / `2` | 模型调用超时与重试上限 |
| `ZHIXIN_DB_PATH` | `var/zhixin.db` | SQLite 路径 |
| `ZHIXIN_BODY_LIMIT` | `2097152` | 请求体上限（字节） |
| `ZHIXIN_RATE_MAX` / `ZHIXIN_RATE_WINDOW_MS` | `240` / `60000` | 滑动窗口限流 |
| `ZHIXIN_KB_PATH` | 内置 `kb.json` | 替换为真实知识库导出 |

---

## 八、已知局限（不要当成已解决）

1. **业务动作仍对接本地适配器**。`initiateRefund` 会真实落 `outbox.jsonl` 并返回单号，但**没有连真实 ERP**。要接真实系统需实现同签名适配器并在 `config.adapter` 注册 —— 这一步没做，因为拿不到对方的接口。
2. **大模型真实端点未实测**。客户端逻辑经过假服务器全路径验证，但没有真实 API Key，因此**未对 DashScope / DeepSeek 真实端点发过一次请求**。第一次接真 key 时请重点看 `degradedReason`。
3. **评测集标签由团队自建**。指标反映"引擎与这批标签的一致度"，不代表线上泛化能力。已刻意在报告里标注，替换 `dataset.json` 即可复用同一套指标。
4. **限流与限流状态在进程内**。多实例部署需换成 Redis，接口语义（429 + Retry-After）已预留。
5. **无用户体系与多租户**。当前所有会话共享一个令牌；生产需补 RBAC 与会话归属校验。
6. **`node:sqlite` 在 Node 22 仍标记为实验特性**。功能可用，但跨大版本升级需留意 API 变动。
7. **情绪标签为逐条独立判定**，尚无跨轮次情绪演化建模。

---

## 九、许可与数据

`data/` 下全部为**虚拟数据集**，仅用于开发与演示，不含任何真实用户信息。
