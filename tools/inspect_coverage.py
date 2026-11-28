#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""官方数据覆盖率盘点：官方表里有多少行，Demo 的 data/*.json 用了多少。

只读，不写任何文件。用来回答"还有多少数据没用上"。
用法：python tools/inspect_coverage.py
"""
import zipfile, re, html, json, os, collections

SRC = r"D:/www1/zhixin-agent/data_official_raw/official.xlsx"
DATA = r"D:/www1/zhixin-agent/data"


def sheet_names(z):
    wb = z.read('xl/workbook.xml').decode('utf-8')
    rels = z.read('xl/_rels/workbook.xml.rels').decode('utf-8')
    rel_map = dict(re.findall(r'Id="([^"]+)"[^>]*Target="([^"]+)"', rels))
    out = []
    for m in re.finditer(r'<sheet[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"', wb):
        name, rid = m.group(1), m.group(2)
        tgt = rel_map.get(rid, '')
        num = re.search(r'sheet(\d+)\.xml', tgt)
        out.append((html.unescape(name), int(num.group(1)) if num else None))
    return out


def load_rows(z, n):
    ss = z.read('xl/sharedStrings.xml').decode('utf-8')
    strs = [html.unescape(''.join(re.findall(r'<t[^>]*>(.*?)</t>', si, re.S)))
            for si in re.findall(r'<si>(.*?)</si>', ss, re.S)]
    x = z.read('xl/worksheets/sheet%d.xml' % n).decode('utf-8')
    raw = []
    for r in re.findall(r'<row[^>]*>(.*?)</row>', x, re.S):
        d = {}
        for col, attrs, body in re.findall(r'<c r="([A-Z]+)\d+"([^>]*)>(.*?)</c>', r, re.S):
            v = re.search(r'<v>(.*?)</v>', body, re.S)
            if not v:
                t = re.search(r'<is>.*?<t[^>]*>(.*?)</t>', body, re.S)
                d[col] = html.unescape(t.group(1)) if t else ''
                continue
            raw_val = v.group(1)
            d[col] = strs[int(raw_val)] if 't="s"' in attrs else html.unescape(raw_val)
        raw.append(d)
    if not raw:
        return [], []
    first_vals = [str(v).strip() for v in raw[0].values()]
    cn = sum(1 for v in first_vals if re.search(r'[\u4e00-\u9fff]', v))
    if len(first_vals) >= 5 and cn >= 3:
        header = raw[0]
        rows = [{str(name).strip(): r.get(col, '') for col, name in header.items()} for r in raw[1:]]
        return [str(v).strip() for v in header.values()], rows
    return ['col_' + k for k in raw[0]], raw


z = zipfile.ZipFile(SRC)
sheets = sheet_names(z)
print('=== 官方工作簿工作表 ===')
parsed = {}
for name, n in sheets:
    if n is None:
        continue
    header, rows = load_rows(z, n)
    parsed[name] = rows
    print('  [%d] %-16s %4d 行  %2d 列  %s' % (n, name, len(rows), len(header), ', '.join(header[:6])))

print('\n=== 全量口径 ===')
chat = parsed.get('聊天记录', [])
orders = parsed.get('订单', [])
tickets_all = []
for k in ['补发换货工单', '线下打款工单', '物流工单', '不良反应工单', '售后退货工单']:
    tickets_all += parsed.get(k, [])
sess = {r.get('会话ID') for r in chat if r.get('会话ID')}
buyers_chat = {r.get('买家昵称') for r in chat if r.get('买家昵称')}
buyers_order = {r.get('买家昵称') for r in orders if r.get('买家昵称')}
print('  聊天记录条目 %d，会话 %d 个，涉及买家 %d 人' % (len(chat), len(sess), len(buyers_chat)))
print('  订单 %d 条，买家 %d 人' % (len(orders), len(buyers_order)))
print('  工单 %d 张（5 类）' % len(tickets_all))
print('  全库买家合计 %d 人' % len(buyers_chat | buyers_order))

print('\n=== Demo 已用量 ===')
def load(fn):
    p = os.path.join(DATA, fn)
    if not os.path.exists(p):
        return None
    with open(p, encoding='utf-8') as f:
        return json.load(f)

cl = load('chat_logs.json') or {}
od = load('orders.json') or {}
tk = load('tickets.json') or {}
cu = load('customers.json') or {}
ev = load('eval_official.json') or {}
ss = load('scenes.json') or {}

n_cl = len(cl.get('sessions', []))
n_od = len(od.get('orders', []))
n_tk = len(tk.get('tickets', []))
n_cu = len(cu.get('customers', []))
n_ev = len(ev.get('items', []))
n_ss = len(ss.get('scenes', []))
print('  会话 %3d / %3d  (%.0f%%)' % (n_cl, len(sess), 100.0 * n_cl / max(1, len(sess))))
print('  订单 %3d / %3d  (%.0f%%)' % (n_od, len(orders), 100.0 * n_od / max(1, len(orders))))
print('  工单 %3d / %3d  (%.0f%%)' % (n_tk, len(tickets_all), 100.0 * n_tk / max(1, len(tickets_all))))
print('  顾客 %3d / %3d  (%.0f%%)' % (n_cu, len(buyers_chat | buyers_order), 100.0 * n_cu / max(1, len(buyers_chat | buyers_order))))
print('  场景 %3d（演示用固定选集）' % n_ss)
print('  评测 %3d 条' % n_ev)

print('\n=== 缺口 ===')
print('  未进 chat_logs 的会话：%d 个' % (len(sess) - n_cl))
print('  未进 customers 的买家：%d 人' % (len(buyers_chat | buyers_order) - n_cu))
