#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""知心 · 数据共情者 —— 备份脚本（可复跑）

产出一个**独立的新文件夹**，不往项目目录里塞东西：

    D:/zhixin-backups/zhixin-agent-<时间戳>/
        zhixin-agent-源码快照.zip     当前全部源码（排除临时/缓存/大体积产物）
        history/                      历次 dist/*.zip 旧快照（集中归档，项目目录不再堆积）
        还原说明.md                    怎么解压、怎么验证、怎么回滚

用法：
    python tools/make_backup.py                     # 备份到 D:/zhixin-backups
    python tools/make_backup.py --out=E:/备份        # 自定义位置
    python tools/make_backup.py --keep-old-zips     # 不搬走 dist/ 里的旧快照
"""
import argparse
import io
import os
import shutil
import subprocess
import sys
import time
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 排除项：临时目录 / 运行期产物 / 本地密钥 / 旧快照（另存 history/）
EXCLUDE_DIRS = {
    '.git', 'node_modules',
    '.browser-profile', '.jsx-profile', '.diag-profile', '.diag-profile2',
    '.pack-stage', '__pycache__', '.pytest_cache',
}
EXCLUDE_FILE_SUFFIX = ('.pyc', '.db-shm', '.db-wal', '.db-journal', '.log')
EXCLUDE_REL = {'.env', '.env.local'}


def collect_files():
    picked, skipped = [], []
    for dirpath, dirnames, filenames in os.walk(ROOT):
        rel_dir = os.path.relpath(dirpath, ROOT)
        rel_dir = '' if rel_dir == '.' else rel_dir.replace('\\', '/')
        # 就地裁剪，避免走进被排除的目录
        dirnames[:] = [d for d in dirnames if d not in EXCLUDE_DIRS]
        for fn in filenames:
            rel = (rel_dir + '/' + fn) if rel_dir else fn
            if rel in EXCLUDE_REL or fn.endswith(EXCLUDE_FILE_SUFFIX):
                skipped.append(rel)
                continue
            if rel.startswith('dist/') and rel.endswith('.zip'):
                skipped.append(rel)      # 旧快照单独归档，不进源码包
                continue
            picked.append(rel)
    return sorted(picked), sorted(skipped)


def git_commit():
    try:
        out = subprocess.run(['git', 'rev-parse', '--short', 'HEAD'], cwd=ROOT,
                             capture_output=True, text=True)
        return out.stdout.strip() or '(未知)'
    except Exception:
        return '(非 git 仓库)'


def human(n):
    for unit in ('B', 'KB', 'MB', 'GB'):
        if n < 1024 or unit == 'GB':
            return '%.1f %s' % (n, unit)
        n /= 1024.0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=r'D:\zhixin-backups', help='备份根目录')
    ap.add_argument('--keep-old-zips', action='store_true', help='不搬走 dist/*.zip')
    args = ap.parse_args()

    stamp = time.strftime('%Y%m%d-%H%M%S')
    target = os.path.join(args.out, 'zhixin-agent-' + stamp)
    os.makedirs(target, exist_ok=True)

    files, skipped = collect_files()
    zip_path = os.path.join(target, 'zhixin-agent-源码快照.zip')

    raw_total = 0
    with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for rel in files:
            src = os.path.join(ROOT, rel.replace('/', os.sep))
            raw_total += os.path.getsize(src)
            z.write(src, 'zhixin-agent/' + rel)
    zip_size = os.path.getsize(zip_path)

    # 旧快照集中归档（项目目录里不再堆积 18MB 的 zip）
    moved = []
    if not args.keep_old_zips:
        dist = os.path.join(ROOT, 'dist')
        if os.path.isdir(dist):
            olds = sorted(f for f in os.listdir(dist) if f.endswith('.zip'))
            if olds:
                hist = os.path.join(target, 'history')
                os.makedirs(hist, exist_ok=True)
                for f in olds:
                    shutil.move(os.path.join(dist, f), os.path.join(hist, f))
                    moved.append(f)

    commit = git_commit()
    note = u'''# 知心 · 数据共情者 —— 备份说明

备份时间：{stamp}
对应提交：`{commit}`
源码包：`zhixin-agent-源码快照.zip`（{nfiles} 个文件，压缩后 {zsize}，原始 {raw}）
{hist}

## 一、这份备份里有什么

| 内容 | 说明 |
|---|---|
| `index.html` | 单文件应用全部代码（引擎 + 三端视图），双击即用 |
| `server.js` | 可选本地服务（静态托管 + Key 代理），零依赖 |
| `启动演示.bat` / `安装开机自启.bat` / `取消开机自启.bat` | 双击即用的启动与自启脚本（GBK 编码） |
| `data/` `data_official_raw/` | 赛题官方数据及其转换产物（可追溯） |
| `tools/` `tests/` | 全部验证脚本与浏览器验收（可复跑自证） |
| `zhixin-plugin/` | 第二交付物：可嵌入真实客服工作台的插件形态 |
| `docs/` | 设计文档、展示大纲、截图、备份说明 |
| `.workbuddy/memory/` | 开发过程记录（便于下次接手） |

**不含**：`.git/`（版本历史，见下）、`.env`（本机密钥）、临时浏览器目录、`dist/*.zip` 旧快照。

## 二、还原

```powershell
# PowerShell：解压到任意目录，得到 zhixin-agent/
Expand-Archive -Path "zhixin-agent-源码快照.zip" -DestinationPath "D:\\" -Force
```
```bash
# Git Bash / macOS / Linux
unzip "zhixin-agent-源码快照.zip" -d /d/
```

还原后自证（全部应通过）：

```bash
cd zhixin-agent
node tests/verify.js                 # 引擎自检 156 项
node tests/browser-tour.js           # 真实浏览器验收 66 项
node tools/verify-degrade.js         # 代理不可用自动降级
node tools/verify-net-diag.js        # 网络层差分诊断
```

## 三、版本历史

本项目的完整提交历史在开发目录 `D:\\www1\\zhixin-agent\\.git` 中（不在本压缩包内）。

```bash
cd D:/www1/zhixin-agent
git log --oneline            # 看历史
git checkout <commit-id> -- index.html     # 取回某版本的单文件
```

## 四、运行（给接手的人）

1. 双击 **`启动演示.bat`** —— 自动起本地服务并打开演示页（Windows）
2. 或直接双击 `index.html` —— 浏览器直连，零依赖
3. 不需要任何 Key 也能跑完整动线（规则兜底引擎）；接真实模型见 `README.md` 第二节
'''

    hist_line = ''
    if moved:
        hist_line = u'\n旧快照归档：`history/` 下 %d 个文件（%s）\n' % (len(moved), '、'.join(moved))
    with io.open(os.path.join(target, '还原说明.md'), 'w', encoding='utf-8', newline='\r\n') as f:
        f.write(note.format(stamp=stamp, commit=commit, nfiles=len(files),
                            zsize=human(zip_size), raw=human(raw_total), hist=hist_line))

    print('')
    print('  备份完成')
    print('  ' + '-' * 52)
    print('  位置        : ' + target)
    print('  源码包      : zhixin-agent-源码快照.zip  (%s，%d 个文件)' % (human(zip_size), len(files)))
    print('  对应提交    : ' + commit)
    if moved:
        print('  旧快照归档  : history/ (%d 个)' % len(moved))
    print('  已排除      : %d 项（.git / .env / 临时目录 / 旧 zip 等）' % len(skipped))
    print('  还原说明    : 还原说明.md')
    print('')
    return 0


if __name__ == '__main__':
    sys.exit(main())
