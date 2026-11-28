#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 data/*.json（赛题官方数据）注入 index.html 的 MOCK 对象。

做法：定位index.html 中 `var MOCK = {` ... 对应的闭合 `};`，
整段替换为从 JSON 序列化出来的同结构字面量。原有引擎代码零改动。
"""
import io, json, re, os, sys

ROOT = r'D:/www1/zhixin-agent'
HTML = os.path.join(ROOT, 'index.html')
DATA = os.path.join(ROOT, 'data')

def load(fn, key):
    with io.open(os.path.join(DATA, fn), encoding='utf-8') as f:
        return json.load(f)[key]

payload = {
    'meta': {
        'dataset': '赛题官方提供材料 · 数据共情者',
        'note': '虚构 MOCK 数据（官方声明）',
        'source': '赛题 1：数据共情者-业务数据.xlsx',
    },
    'customers': load('customers.json', 'customers'),
    'orders': load('orders.json', 'orders'),
    'tickets': load('tickets.json', 'tickets'),
    'chatLogs': load('chat_logs.json', 'sessions'),
    'scenes': load('scenes.json', 'scenes'),
}

# 官方语料评测集（意图维度）；压缩为 {text,intent} 以控制体积
with io.open(os.path.join(DATA, 'eval_official.json'), encoding='utf-8') as f:
    eval_items = json.load(f)['items']
eval_slim = [{'text': it['text'], 'intent': it['gold_intent'], 'src': '官方语料'} for it in eval_items]

src = io.open(HTML, encoding='utf-8').read()

# 定位 var MOCK = { 到其闭合 };（用括号配对，跳过字符串与注释）
start = src.index('var MOCK = {')
i = src.index('{', start)
depth = 0
j = i
in_str = None
while j < len(src):
    ch = src[j]
    if in_str:
        if ch == '\\':
            j += 2
            continue
        if ch == in_str:
            in_str = None
    else:
        if ch in '"\'':
            in_str = ch
        elif ch == '/' and src[j + 1] == '/':
            j = src.index('\n', j)
        elif ch == '/' and src[j + 1] == '*':
            j = src.index('*/', j) + 1
        elif ch == '{':
            depth += 1
        elif ch == '}':
            depth -= 1
            if depth == 0:
                break
    j += 1

end = j + 1
# 闭合后允许空白再跟分号
m = re.match(r'\s*;', src[end:])
assert m, 'MOCK 对象结尾不是 "};"，请检查（实际为 %r）' % src[end:end + 20]

def js(o):
    return json.dumps(o, ensure_ascii=False, indent=2)

block = 'var MOCK = {\n'
block += '  meta: %s,\n' % js(payload['meta'])
for key, field in [('customers', 'customers'), ('orders', 'orders'),
                   ('tickets', 'tickets'), ('chatLogs', 'chatLogs'), ('scenes', 'scenes')]:
    block += '  %s: %s,\n' % (field, js(payload[key]))
block = block.rstrip(',\n') + '\n};'

# 官方语料评测集单独注入（供 runEval 的意图维度使用）
eval_js = 'var ZX_EVAL_OFFICIAL_DATA = %s;' % js(eval_slim)

out = src[:start] + eval_js + '\n' + block + src[end + m.end():]

# 同步更新页面上的数据来源标注
out = out.replace("虚拟数据集", "赛题官方虚构 MOCK 数据")

io.open(HTML, 'w', encoding='utf-8').write(out)

print('MOCK 已替换：')
print('  customers %d / orders %d / tickets %d / chatLogs %d / scenes %d'
      % (len(payload['customers']), len(payload['orders']), len(payload['tickets']),
         len(payload['chatLogs']), len(payload['scenes'])))
print('  index.html 大小 %d → %d bytes' % (len(src), len(out)))