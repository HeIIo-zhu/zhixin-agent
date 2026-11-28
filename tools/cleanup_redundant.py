#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""清理无用与冗余项（非破坏性：一律先移动到归档目录，不硬删除）

归档位置默认 `<备份根目录>\\_removed-<时间戳>\\`，保持原有相对路径，
所以任何一项都能原样搬回来：

    move "归档/_removed-.../zhixin-core" D:\\www1\\zhixin-agent\\

每次动作都打印「是什么 / 为什么冗余 / 体积 / 是否 git 可恢复」，先看清单再执行。

用法：
    python tools/cleanup_redundant.py --dry-run     # 只看清单，不动文件
    python tools/cleanup_redundant.py               # 执行清理
"""
import argparse
import os
import shutil
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_ARCHIVE_ROOT = r'D:\zhixin-backups'

# (相对路径, 类别, 说明)
TARGETS = [
    ('zhixin-core', '重复副本',
     '与 zhixin-plugin/src/{domain,llm,retrieval,eval} 的 11 个文件逐字节相同（已 diff 验证），'
     '全仓库无任何引用，tests/ 为空目录；git 中有完整历史可恢复'),
    ('var/verify-live.db', '运行期产物',
     '引擎自检脚本写出的临时 SQLite，跑一次自检即会重新生成'),
    ('zhixin-plugin/var/zhixin.db-shm', '运行期产物', 'SQLite 共享内存文件，进程退出后无意义'),
    ('zhixin-plugin/var/zhixin.db-wal', '运行期产物', 'SQLite 预写日志，进程退出后无意义'),
    ('zhixin-plugin/var/test-integration.db', '测试产物', '集成测试用数据库，测试自行创建'),
    ('zhixin-plugin/var/test-outbox.jsonl', '测试产物', '测试产生的业务动作流水，测试自行创建'),
    ('scripts', '空目录', '0 个文件（早期脚本目录，已被 tools/ 取代）'),
    ('.slidep', '空目录', '0 个文件（PPT 工具遗留）'),
    ('.cache', '空目录', '0 个文件（仅一个空 media/ 子目录）'),
    ('dist', '空目录', '旧快照 zip 已归档到备份目录的 history/，本目录已空'),
]


def git_tracked(path):
    try:
        out = subprocess.run(['git', 'ls-files', '--', path], cwd=ROOT,
                             capture_output=True, text=True)
        return bool(out.stdout.strip())
    except Exception:
        return False


def human(n):
    for unit in ('B', 'KB', 'MB', 'GB'):
        if n < 1024 or unit == 'GB':
            return '%.1f %s' % (n, unit)
        n /= 1024.0


def size_of(path):
    if os.path.isfile(path):
        return os.path.getsize(path)
    total = 0
    for dirpath, _dirnames, filenames in os.walk(path):
        for f in filenames:
            try:
                total += os.path.getsize(os.path.join(dirpath, f))
            except OSError:
                pass
    return total


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true', help='只列清单不执行')
    ap.add_argument('--archive-root', default=DEFAULT_ARCHIVE_ROOT)
    args = ap.parse_args()

    stamp = time.strftime('%Y%m%d-%H%M%S')
    archive = os.path.join(args.archive_root, '_removed-' + stamp)

    plan = []
    for rel, kind, why in TARGETS:
        full = os.path.join(ROOT, rel.replace('/', os.sep))
        if not os.path.exists(full):
            continue
        n_files = 1 if os.path.isfile(full) else sum(len(fs) for _d, _s, fs in os.walk(full))
        plan.append((rel, kind, why, size_of(full), n_files, git_tracked(rel)))

    if not plan:
        print('\n  没有需要清理的项（目录已经是干净的）\n')
        return 0

    print('')
    print('  待清理清单' + ('（预览模式，不会改动任何文件）' if args.dry_run else ''))
    print('  ' + '=' * 74)
    total = 0
    for rel, kind, why, size, n_files, tracked in plan:
        total += size
        print('  · %-38s %8s  %s' % (rel, human(size), kind))
        print('      %s' % why)
        print('      %d 个文件 · %s' % (n_files, 'git 中可恢复' if tracked else '未纳入 git（移动前无版本备份）'))
    print('  ' + '-' * 74)
    print('  合计 %s' % human(total))

    if args.dry_run:
        print('')
        return 0

    os.makedirs(archive, exist_ok=True)
    moved = []
    for rel, kind, why, size, n_files, tracked in plan:
        src = os.path.join(ROOT, rel.replace('/', os.sep))
        dst = os.path.join(archive, rel.replace('/', os.sep))
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.move(src, dst)
        moved.append(rel)

    # 归档目录里放一份说明，避免以后看不懂这堆东西是什么
    with open(os.path.join(archive, 'README.txt'), 'w', encoding='utf-8') as f:
        f.write('知心 · 数据共情者 —— 清理归档（%s）\n' % stamp)
        f.write('=' * 60 + '\n\n')
        f.write('这些是从 D:\\www1\\zhixin-agent 移出的无用/冗余项，保持原相对路径。\n')
        f.write('需要找回任意一项，直接把对应文件或目录移回原位置即可。\n\n')
        for rel, kind, why, size, n_files, tracked in plan:
            f.write('[%s] %s（%s，%d 个文件）\n    %s\n\n' % (kind, rel, human(size), n_files, why))

    print('')
    print('  清理完成')
    print('  ' + '-' * 74)
    print('  已移出 %d 项，共 %s' % (len(moved), human(total)))
    print('  归档位置: ' + archive)
    print('  找回方式: 把归档里的同名文件/目录移回 D:\\www1\\zhixin-agent 对应位置')
    print('')
    return 0


if __name__ == '__main__':
    sys.exit(main())
