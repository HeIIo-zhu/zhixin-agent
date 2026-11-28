# 备份与恢复说明

## 当前备份状态（2026-10-13 21:30）

| 方式 | 位置 | 说明 |
|---|---|---|
| **独立备份文件夹** | `D:\zhixin-backups\zhixin-agent-20261013-213007\` | 源码快照 8.3 MB / 136 文件 + 还原说明 + `history/` 旧快照 |
| git 仓库 | `D:\www1\zhixin-agent\.git` | 可逐版本回溯（含完整提交历史） |
| 清理归档 | `D:\zhixin-backups\_removed-20261013-213355\` | 移出的冗余项（保留原相对路径，可原样搬回） |

**还原演练已实测通过**（不是"看起来没问题"）：把快照解压到临时目录后运行 ——

- 引擎自检 **156 项** ✅
- 浏览器真实验收 **66 项** ✅（自动启动无头 Chrome 跑完整演示动线）

---

## 一、重新备份（一键）

```bash
cd D:/www1/zhixin-agent
python tools/make_backup.py                  # 默认输出到 D:\zhixin-backups\
python tools/make_backup.py --out=E:/我的备份   # 自定义位置
```

产出结构：

```
D:\zhixin-backups\zhixin-agent-<时间戳>\
├── zhixin-agent-源码快照.zip    当前全部源码（排除 .git / .env / 临时目录 / 旧 zip）
├── history/                    历次旧快照集中归档
└── 还原说明.md                  怎么解压、怎么自证、怎么回滚（给人看的）
```

**包里不含**：`.git/`（版本历史）、`.env`（本机密钥）、无头浏览器临时目录、`dist/*.zip` 旧快照。

---

## 二、还原

```powershell
# PowerShell
Expand-Archive -Path "D:\zhixin-backups\zhixin-agent-20261013-213007\zhixin-agent-源码快照.zip" `
              -DestinationPath "D:\" -Force     # 得到 D:\zhixin-agent\
```
```bash
# Git Bash / macOS / Linux
unzip "D:/zhixin-backups/zhixin-agent-20261013-213007/zhixin-agent-源码快照.zip" -d /d/
```

解压后自证（全部应通过）：

```bash
cd zhixin-agent
node tests/verify.js                  # 引擎自检 156 项
node tests/browser-tour.js            # 真实浏览器验收 66 项（需本机 Chrome/Edge）
node tools/verify-degrade.js          # 代理不可用自动降级
node tools/verify-net-diag.js         # 网络层差分诊断
node tools/verify-sandbox-banner.js   # 沙箱环境提示
cd zhixin-plugin && node tests/run.js # 插件形态 90 项
```

> 快照包**不含 `.git`**，解压不会破坏已有仓库；要连历史一起还原，请用 git 而非 zip。

---

## 三、git 回滚（推荐，改动后随时回退）

```bash
cd D:/www1/zhixin-agent

git log --oneline                          # 看历史
git checkout -- .                          # 丢弃未提交改动，回到最后一次提交
git checkout <commit-id> -- index.html     # 只取回某个文件的某版本
git reset --hard <commit-id>               # 彻底回到某版本（会丢弃之后所有提交，谨慎）
```

改完一批功能后立刻提交一次，回滚点就越密：

```bash
git add -A && git commit -m "简要描述本次改动"
```

---

## 四、清理冗余（非破坏性）

```bash
python tools/cleanup_redundant.py --dry-run   # 先看清单，不动文件
python tools/cleanup_redundant.py             # 执行：移入归档目录，不硬删
```

所有被清理项都移动到 `D:\zhixin-backups\_removed-<时间戳>\` 并**保持原相对路径**，
找回来只需把同名文件/目录搬回项目对应位置。归档里有 `README.txt` 说明每一项为何冗余。

---

## 五、不要备份的内容

`.gitignore` 已排除，重新打包时也请跳过：

- `.browser-profile/`、`.jsx-profile/`、`.diag-profile*/` —— 无头浏览器运行时缓存，可达数十 MB
- `node_modules/` —— 本项目零依赖，本就不该出现
- `dist/*.zip` —— 旧快照包，避免递归嵌套（已归档到备份目录 `history/`）
- `.env` —— 本机密钥，绝不入包
- `zhixin-plugin/var/`、`var/*.db-*` —— SQLite 运行期产物，运行时自动重建

---

## 六、赛题官方原始数据

`data_official_raw/official.xlsx` 是赛题官方提供的原始 MOCK 数据（已含在快照内）。
如需重新生成 `data/*.json` 并注入 `index.html`：

```bash
python tools/convert_official_data.py   # 官方 xlsx → data/*.json
python tools/inject_official_data.py    # data/*.json → index.html 的 MOCK
```
