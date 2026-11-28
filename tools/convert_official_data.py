#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
赛题官方数据 → 知心 data/*.json 转换器

输入：赛题 1：数据共情者-业务数据.xlsx（8 个工作表，AI 生成虚构 MOCK 数据）
输出：D:/www1/zhixin-agent/data/*.json，结构与既有 MOCK 同构，可直接被 index.html 消费

关联关系（依据官方《数据说明》）：
  聊天记录.会话ID = 订单.会话ID
  聊天记录.关联订单号 = 订单.订单号
  聊天记录.关联工单号 = 任一工单.工单号
  订单.订单号 = 工单.关联订单号
  三表均含「买家昵称」，可按买家聚合
"""
import zipfile, re, html, json, os, collections, io, sys

SRC = r"D:/www1/zhixin-agent/data_official_raw/official.xlsx"
OUT = r"D:/www1/zhixin-agent/data"

# ---------- xlsx 解析（零依赖） ----------
def load_sheet(z):
    """返回 rows(n) -> list[dict]，dict 的 key 是**中文表头**，value 是单元格文本。"""
    ss = z.read('xl/sharedStrings.xml').decode('utf-8')
    strs = [html.unescape(''.join(re.findall(r'<t[^>]*>(.*?)</t>', si, re.S)))
            for si in re.findall(r'<si>(.*?)</si>', ss, re.S)]
    cache = {}

    def rows(n):
        if n in cache:
            return cache[n]
        x = z.read('xl/worksheets/sheet%d.xml' % n).decode('utf-8')
        raw = []
        for r in re.findall(r'<row[^>]*>(.*?)</row>', x, re.S):
            d = {}
            for col, attrs, body in re.findall(r'<c r="([A-Z]+)\d+"([^>]*)>(.*?)</c>', r, re.S):
                v = re.search(r'<v>(.*?)</v>', body, re.S)
                if not v:
                    t = re.search(r'<is>.*?<t[^>]*>(.*?)</t>', body, re.S)
                    d[col] = t.group(1) if t else ''
                    continue
                raw_val = v.group(1)
                d[col] = strs[int(raw_val)] if 't="s"' in attrs else html.unescape(raw_val)
            raw.append(d)
        if not raw:
            cache[n] = []
            return []
        # 首行为表头：官方表头是中英混合（会话ID / message_id / scene_major），
        # 因此判定标准是「含足量中文」而非「全非 ASCII」。
        first_vals = [str(v).strip() for v in raw[0].values()]
        cn = sum(1 for v in first_vals if re.search(r'[\u4e00-\u9fff]', v))
        is_header = len(first_vals) >= 5 and cn >= 3
        if not is_header:
            cache[n] = [{('col_' + k): v for k, v in r.items()} for r in raw]
            return cache[n]
        header = raw[0]
        out = []
        for r in raw[1:]:
            rec = {}
            for col, name in header.items():
                rec[str(name).strip()] = r.get(col, '')
            out.append(rec)
        cache[n] = out
        return out
    return rows

z = zipfile.ZipFile(SRC)
R = load_sheet(z)
chat_rows   = R(2)                                       # 聊天记录
order_rows  = R(3)                                       # 订单
tf_rows     = R(4)                                       # 补发换货工单
pay_rows    = R(5)                                       # 线下打款工单
log_rows    = R(6)                                       # 物流工单
adr_rows    = R(7)                                       # 不良反应工单
ret_rows    = R(8)                                       # 售后退货工单

TICKET_SOURCES = [
    ('补发换货', tf_rows, 'TF'),
    ('线下打款', pay_rows, 'PAY'),
    ('物流',     log_rows, 'LOG'),
    ('不良反应', adr_rows, 'ADR'),
    ('售后退货', ret_rows, 'RET'),
]

def num(v, d=0.0):
    try:
        return float(v)
    except (TypeError, ValueError):
        return d

# ---------- 1. 工单统一模型（5 类归一） ----------
tickets = []
for kind, rows, prefix in TICKET_SOURCES:
    for r in rows:
        tid = r.get('工单号', '')
        if not tid:
            continue
        if kind == '补发换货':
            reason = r.get('售后原因', ''); status = r.get('工单状态', '')
            priority = '高' if r.get('客诉加急') == '是' else '中'
            detail = '发出 %s ×%s，%s' % (r.get('发出商品名称', ''), r.get('数量', ''),
                                        r.get('原订单物流单号', '') and '原单物流 %s' % r.get('原订单物流单号') or '待补')
        elif kind == '线下打款':
            reason = r.get('退款问题类型', ''); status = r.get('工单状态', '')
            priority = '中'
            detail = '退款 %s 元，%s' % (r.get('退款金额(元)', '0'), r.get('转账状态', ''))
        elif kind == '物流':
            reason = r.get('问题类型', ''); status = r.get('工单状态', '')
            priority = '高' if '丢件' in reason or '破损' in reason else '中'
            detail = '%s 包裹 %s，方案 %s' % (r.get('快递公司', ''), r.get('问题包裹物流单号', ''), r.get('处理方案', ''))
        elif kind == '不良反应':
            reason = r.get('症状描述', ''); status = r.get('任务状态', '')
            priority = '高' if r.get('是否就医') == '是' else '高'
            detail = '%s / %s / %s' % (r.get('肤质', ''), r.get('不适部位', ''), r.get('用后多久出现', ''))
        else:
            reason = r.get('退货原因', ''); status = r.get('任务状态', '')
            priority = '高' if r.get('是否异常') == '是' else '中'
            detail = '退款编号 %s，%s' % (r.get('退款编号', '') or '—', r.get('签收建议', ''))

        tickets.append({
            'ticket_id': tid,
            'ticket_kind': kind,
            'session_id': r.get('会话ID', ''),
            'order_id': r.get('关联订单号', ''),
            'buyer': r.get('买家昵称', ''),
            'reason': reason or '—',
            'status': status or '—',
            'priority': priority,
            'detail': detail,
            'created_at': r.get('创建时间', ''),
            'finished_at': r.get('完成时间', '') or None,
            'handler': r.get('处理人', ''),
        })

# ---------- 2. 订单模型 ----------
orders = []
for r in order_rows:
    oid = r.get('订单号', '')
    if not oid:
        continue
    orders.append({
        'order_id': oid,
        'session_id': r.get('会话ID', ''),
        'buyer': r.get('买家昵称', ''),
        'item_name': r.get('商品名称', ''),
        'item_sku': r.get('商品货号', ''),
        'qty': int(num(r.get('数量(元)') or r.get('数量'), 1) or 1),
        'amount': num(r.get('实付金额(元)'), 0),
        'status': r.get('订单状态', ''),
        'ordered_at': r.get('下单时间', ''),
        'paid_at': r.get('付款时间', ''),
        'shipped_at': r.get('发货时间', ''),
        'express': r.get('快递公司', ''),
        'tracking_no': r.get('物流单号', ''),
        'region': '%s%s' % (r.get('收货省', ''), r.get('收货市', '')),
        'gift': r.get('赠品', '') or None,
        'buyer_note': r.get('买家留言', '') or None,
        'logistics_track': [
            {'node': '下单', 'time': r.get('下单时间', ''), 'status': 'done'},
            {'node': '付款', 'time': r.get('付款时间', ''), 'status': 'done' if r.get('付款时间') else 'pending'},
            {'node': '发货', 'time': r.get('发货时间', ''), 'status': 'done' if r.get('发货时间') else 'pending'},
            {'node': '签收', 'time': '', 'status': 'pending'},
        ],
    })

order_by_id = {o['order_id']: o for o in orders}

# ---------- 3. 按买家聚合（顾客画像） ----------
buyer_stat = collections.defaultdict(lambda: {
    'orders': 0, 'amount': 0.0, 'refund': 0, 'adr': 0, 'sessions': set(),
    'ticket_n': 0, 'kinds': set(), 'skins': set(), 'first': '', 'last': '',
})
buyer_order = collections.defaultdict(list)
for o in orders:
    b = buyer_stat[o['buyer']]
    b['orders'] += 1
    b['amount'] += o['amount']
    if o['session_id']:
        b['sessions'].add(o['session_id'])
    t = o['ordered_at']
    if t:
        if not b['first'] or t < b['first']:
            b['first'] = t
        if not b['last'] or t > b['last']:
            b['last'] = t
    buyer_order[o['buyer']].append(o)

for t in tickets:
    b = buyer_stat[t['buyer']]
    b['ticket_n'] += 1
    b['kinds'].add(t['ticket_kind'])
    if t['ticket_kind'] == '售后退货':
        b['refund'] += 1
    if t['ticket_kind'] == '线下打款':
        b['refund'] += 1
    if t['ticket_kind'] == '不良反应':
        b['adr'] += 1
        sk = re.search(r'性肌肤|型肌肤', t['detail'])
        if sk:
            pass
    if t['created_at']:
        if not b['first'] or t['created_at'] < b['first']:
            b['first'] = t['created_at']
        if not b['last'] or t['created_at'] > b['last']:
            b['last'] = t['created_at']

# 肤质从不良反应工单原始表取
for r in adr_rows:
    sk = r.get('肤质', '')
    if sk and r.get('买家昵称'):
        buyer_stat[r['买家昵称']]['skins'].add(sk)

# ---------- 4. 会话 → 消息轨迹 ----------
sess_msgs = collections.defaultdict(list)
for r in chat_rows:
    sid = r.get('会话ID', '')
    if not sid:
        continue
    sess_msgs[sid].append(r)

# 全量会话计数（供顾客画像的 session_count 使用）
buyer_sess_count_all = collections.Counter(
    sess_msgs[s][0].get('买家昵称', '') for s in sess_msgs)

# ---------- 5. 顾客画像（全量，不再截断 TOP40） ----------
# 先把「只在聊天记录里出现、没有订单/工单」的买家也纳入聚合，
# 否则他们只能走 ensure_customer 兜底，画像字段会退化成「新客/未登记」。
for _sid, _msgs in sess_msgs.items():
    _b = _msgs[0].get('买家昵称', '')
    if _b:
        buyer_stat[_b]  # 触发 defaultdict 默认值，后续统一按同一套规则计算

LEVEL_BY_AMOUNT = lambda amt, n: ('VIP' if amt >= 3000 else ('黄金会员' if amt >= 1500 else ('普通会员' if n >= 2 else '新客')))

customers = []
# 排序只按 -ticket_n（保持稳定）：先前的 TOP40 仍是 C1001..C1040，
# 测试与演示脚本引用的 C1001/C1002 不会因为放开数量而错位。
for i, (buyer, b) in enumerate(sorted(buyer_stat.items(), key=lambda kv: -kv[1]['ticket_n']), 1):
    skins = list(b['skins'])
    skin = skins[0] if skins else '未登记'
    # session_count 取该买家在**全量语料**中的会话数（不是仅精选演示池），
    # 否则「重复进线」这类依赖触达次数的跨源风险会被低估。
    total_sess = buyer_sess_count_all.get(buyer, len(b['sessions']))
    tags = []
    if b['adr']:
        tags.append('不良反应史')
    if b['refund'] >= 2:
        tags.append('多次退款')
    if b['orders'] >= 3:
        tags.append('高复购')
    if b['ticket_n'] >= 3:
        tags.append('高频进线')
    if not tags:
        tags.append('常规咨询')
    hist = []
    if b['orders']:
        hist.append('%d 笔订单 / 累计 %.0f 元' % (b['orders'], b['amount']))
    if b['refund']:
        hist.append('%d 次退款/打款工单' % b['refund'])
    if b['adr']:
        hist.append('%d 条不良反应登记' % b['adr'])
    if b['sessions']:
        hist.append('%d 个会话' % len(b['sessions']))
    customers.append({
        'customer_id': 'C%04d' % (1000 + i),
        'name': buyer,
        'phone': '',
        'level': LEVEL_BY_AMOUNT(b['amount'], b['orders']),
        'skin_type': skin,
        'tags': tags,
        'registered_at': (b['first'] or '')[:10],
        'last_contact_at': (b['last'] or '')[:10],
        'total_orders': b['orders'],
        'total_amount': round(b['amount'], 2),
        'refund_count': b['refund'],
        'adr_count': b['adr'],
        'session_count': total_sess,
        'ticket_kinds': sorted(b['kinds']),
        'history_summary': '；'.join(hist) if hist else '仅有咨询记录，无售后工单。',
        'buyer_nickname': buyer,
    })

cust_by_buyer = {c['buyer_nickname']: c for c in customers}

# ---------- 6. chat_logs.json（精选高价值会话，保留真实语料） ----------
# 选取标准：含不良反应 / 退款 / 物流异常 / 高情绪表达
def session_score(sid):
    msgs = sess_msgs[sid]
    score = 0
    joined = ' '.join(m.get('message_text', '') for m in msgs if m.get('角色') == '买家')
    for k in ['过敏', '红肿', '发痒', '刺痛', '就医', '骗', '无语', '什么玩意', '开什么玩笑',
              '开啥玩笑', '太坑', '太过分', '空', '碎了', '丢了', '没收到', '卡在', '降']:
        if k in joined:
            score += 2
    kinds = {t['ticket_kind'] for t in tickets if t['session_id'] == sid}
    score += len(kinds) * 4
    if any(t['ticket_kind'] == '不良反应' for t in tickets if t['session_id'] == sid):
        score += 8
    return score

ranked = sorted(sess_msgs.keys(), key=lambda s: -session_score(s))

# 先统计每个买家的会话总数——「重复进线」风险依赖"会话数 + 工单数"跨源聚合，
# 因此必须优先保留多会话买家，否则该风险在演示中永远无法触发。
buyer_sess_count = collections.Counter(
    sess_msgs[s][0].get('买家昵称', '') for s in sess_msgs)

pick = []
seen_buyer = collections.Counter()
# 第一轮：多会话买家优先（保证重复进线可被跨源统计命中）
for sid in ranked:
    if len(pick) >= 24:
        break
    b = sess_msgs[sid][0].get('买家昵称', '')
    if seen_buyer[b] >= 3 or buyer_sess_count[b] < 2:
        continue
    if session_score(sid) < 2:
        continue
    seen_buyer[b] += 1
    pick.append(sid)
# 第二轮：高价值会话补齐
for sid in ranked:
    if len(pick) >= 30:
        break
    if sid in pick:
        continue
    b = sess_msgs[sid][0].get('买家昵称', '')
    if seen_buyer[b] >= 2:
        continue
    if session_score(sid) < 4:
        continue
    seen_buyer[b] += 1
    pick.append(sid)

# 第二轮：按大类配额补齐，保证演示场景（尤其低风险咨询类）有素材
MAJOR_QUOTA = {'产品咨询': 3, '会员服务': 1, '物流服务': 1}
have = collections.Counter(sess_msgs[s][0].get('scene_major', '') for s in pick)
for maj, need in MAJOR_QUOTA.items():
    got = have.get(maj, 0)
    if got >= need:
        continue
    for sid in ranked:
        if got >= need:
            break
        if sid in pick:
            continue
        first = sess_msgs[sid][0]
        if first.get('scene_major') != maj:
            continue
        buyer_msgs = [m for m in sess_msgs[sid]
                      if m.get('角色') == '买家' and len(m.get('message_text', '')) >= 6]
        if not buyer_msgs:
            continue
        pick.append(sid)
        got += 1
pick.sort(key=lambda s: sess_msgs[s][0].get('发送时间', ''))
# pick 保留为「演示场景池」：7 个演示场景仍从这个高价值精选集里挑，
# 保证演示质量与 demo_script 的稳定性；但 chat_logs 输出全量会话。
scene_pool_ids = set(pick)


def build_chat_session(sid):
    msgs = sorted(sess_msgs[sid], key=lambda m: int(num(m.get('消息序号'), 0)))
    oid = next((m.get('关联订单号') for m in msgs if m.get('关联订单号')), '')
    tks = [t for t in tickets if t['session_id'] == sid]
    return {
        'session_id': sid,
        'buyer': msgs[0].get('买家昵称', ''),
        'started_at': (msgs[0].get('发送时间', '') or '')[:19],
        'scene_major': msgs[0].get('scene_major', ''),
        'scene_minor': msgs[0].get('scene_minor', ''),
        'order_id': oid,
        'ticket_ids': [t['ticket_id'] for t in tks],
        'messages': [{
            'seq': int(num(m.get('消息序号'), 0)),
            'time': m.get('发送时间', ''),
            'role': 'customer' if m.get('角色') == '买家' else 'agent',
            'role_cn': m.get('角色', ''),
            'sender': m.get('发送方', ''),
            'content': m.get('message_text', ''),
            'text': m.get('message_text', ''),
            'content_type': m.get('内容类型', '文本'),
            'image_path': m.get('image_path', '') or None,
        } for m in msgs],
    }


# 全量会话：138 个，按开始时间升序（不再只取精选 24~30 个）
all_sids = sorted(sess_msgs.keys(), key=lambda s: sess_msgs[s][0].get('发送时间', ''))
chat_out = [build_chat_session(sid) for sid in all_sids]
# 场景挑选只看精选池，顺序与原逻辑一致（时间升序），因此命中的场景会话不变
chat_scene_pool = [co for co in chat_out if co['session_id'] in scene_pool_ids]

# ---------- 7. 场景：从真实会话提炼 6 个演示场景 ----------
SCENE_MAP = [
    ('SC1', '不良反应 · 泛红刺痒',   ['不良反应', '泛红刺痒'],        '申请退款', ['情绪升级']),
    ('SC2', '空包裹仅退款 · 风控核实', ['售后退货', '空包裹'],        '申请退款', ['情绪升级']),
    ('SC3', '物流停滞疑似丢件',      ['物流异常', '停滞'],           '查物流',   ['情绪升级']),
    ('SC4', '价保补差 · 大促降价',   ['退款打款', '价保'],           '投诉建议', ['情绪升级']),
    ('SC5', '漏发赠品 · 权益补发',   ['补发换货', '漏发赠品'],       '赠品发票', ['重复进线']),
    ('SC6', '成分与肤质咨询',        ['产品咨询', ''],               '肤质咨询', []),
    ('SC7', '包裹破损 · 碎瓶渗漏',   ['物流异常', '包裹破损'],       '投诉建议', ['情绪升级']),
]

scenes = []
used_sessions = set()
for sid_code, name, (maj, minr), intent, risks in SCENE_MAP:
    target = None
    # ① 精确命中 scene_major + scene_minor 关键词，且该会话未被其他场景占用
    for co in chat_scene_pool:
        if co['session_id'] in used_sessions:
            continue
        if co['scene_major'] == maj and minr in (co['scene_minor'] or ''):
            target = co
            break
    # ② 放宽到同大类，但排除重复：若拿到的是已占用会话则放弃该场景
    if target is None:
        for co in chat_scene_pool:
            if co['session_id'] in used_sessions:
                continue
            if co['scene_major'] == maj:
                target = co
                break
    if target is None:
        print('  ! 场景 %s（%s/%s）在语料中未命中，跳过' % (sid_code, maj, minr))
        continue
    used_sessions.add(target['session_id'])
    # 取该会话里最长的**买家**消息作为种子（role 已归一为 customer/agent，
    # 这里用 role_cn 判定，避免与英文 role 混淆导致取到空串）
    buyer_msgs = [m for m in target['messages'] if m.get('role_cn') == '买家' and m.get('text')]
    seed = max(buyer_msgs, key=lambda m: len(m['text']))['text'] if buyer_msgs else ''
    # 该买家若不在 TOP40 画像内（例如无订单聚合），现场按昵称兜底生成
    cust = cust_by_buyer.get(target['buyer'])
    if not cust:
        n = len(customers) + 1
        buyer_stat.setdefault(target['buyer'], {
            'orders': 0, 'amount': 0.0, 'refund': 0, 'adr': 0, 'sessions': set(),
            'ticket_n': 0, 'kinds': set(), 'skins': set(), 'first': '', 'last': '',
        })
        b = buyer_stat[target['buyer']]
        b['sessions'].add(target['session_id'])
        b['ticket_n'] = len(target['ticket_ids'])
        for t in tickets:
            if t['session_id'] == target['session_id']:
                b['kinds'].add(t['ticket_kind'])
                if t['ticket_kind'] in ('售后退货', '线下打款'):
                    b['refund'] += 1
                if t['ticket_kind'] == '不良反应':
                    b['adr'] += 1
                if t['created_at']:
                    if not b['first'] or t['created_at'] < b['first']:
                        b['first'] = t['created_at']
                    if not b['last'] or t['created_at'] > b['last']:
                        b['last'] = t['created_at']
        hist = []
        if b['refund']:
            hist.append('%d 次退款/打款工单' % b['refund'])
        if b['adr']:
            hist.append('%d 条不良反应登记' % b['adr'])
        hist.append('%d 个会话' % len(b['sessions']))
        cust = {
            'customer_id': 'C%04d' % (1000 + n),
            'name': target['buyer'],
            'phone': '',
            'level': '新客' if not b['orders'] else '普通会员',
            'skin_type': '未登记',
            'tags': ['高频进线'] if b['ticket_n'] >= 1 else ['常规咨询'],
            'registered_at': (b['first'] or '')[:10],
            'last_contact_at': (b['last'] or '')[:10],
            'total_orders': b['orders'],
            'total_amount': round(b['amount'], 2),
            'refund_count': b['refund'],
            'adr_count': b['adr'],
            'session_count': len(b['sessions']),
            'ticket_kinds': sorted(b['kinds']),
            'history_summary': '；'.join(hist) if hist else '仅有咨询记录，无售后工单。',
            'buyer_nickname': target['buyer'],
        }
        customers.append(cust)
        cust_by_buyer[target['buyer']] = cust
    scenes.append({
        'scene_id': sid_code,
        'name': name,
        'session_id': target['session_id'],
        'customer_id': cust.get('customer_id', ''),
        'customer_name': target['buyer'],
        'order_id': target['order_id'],
        'ticket_ids': target['ticket_ids'],
        'scene_major': target['scene_major'],
        'scene_minor': target['scene_minor'],
        'seed_message': seed,
        'expect_intent': intent,
        'expect_risk': risks,
        'demo_highlight': '来自赛题官方语料（%s / %s），%d 条工单可跨源关联' % (
            target['scene_major'], target['scene_minor'], len(target['ticket_ids'])),
        'source': '官方赛题数据',
    })

# ---------- 2b. 补齐与既有 index.html 引擎兼容的字段 ----------
# 引擎依赖：order.product_name / order.sku / order.batch_no / order.channel /
#           order.delivered_at / order.logistics[].{time,node,detail} /
#           ticket.type（'退款'用于重复退款统计） / 全部表的 customer_id
by_buyer_orders = collections.defaultdict(list)
for o in orders:
    by_buyer_orders[o['buyer']].append(o)

# 工单会话 → 该会话的买家（用于回填 customer_id）
session_buyer = {}
for r in chat_rows:
    if r.get('会话ID'):
        session_buyer[r['会话ID']] = r.get('买家昵称', '')

# 会话 → 该会话的订单号（聊天记录自带关联订单号；缺失时用订单表按会话ID反查）
session_order = {}
for r in chat_rows:
    sid, oid = r.get('会话ID', ''), r.get('关联订单号', '')
    if sid and oid:
        session_order[sid] = oid
for o in orders:
    if o['session_id'] and o['session_id'] not in session_order:
        session_order[o['session_id']] = o['order_id']

# 先按昵称建立临时 id 映射，后续正式 customer_id 生成后再统一回填
nick_id = {}
for c in customers:
    nick_id[c['buyer_nickname']] = c['customer_id']

for o in orders:
    o['customer_id'] = nick_id.get(o['buyer'], '')
    o['product_name'] = o['item_name']
    o['sku'] = o['item_sku']
    o['batch_no'] = '—'
    o['channel'] = '测试美妆旗舰店'
    o['delivered_at'] = None
    # 物流轨迹：用真实的下单/付款/发货时间构造节点，缺失的留空
    track = []
    if o['ordered_at']:
        track.append({'time': o['ordered_at'], 'node': '已下单', 'detail': '%s · %s' % (o['item_name'], o['buyer'])})
    if o['paid_at']:
        track.append({'time': o['paid_at'], 'node': '已付款', 'detail': '实付 ¥%g' % o['amount']})
    if o['shipped_at']:
        track.append({'time': o['shipped_at'], 'node': '已发货',
                      'detail': '%s · 单号 %s' % (o['express'] or '待定', o['tracking_no'] or '—')})
    if not track:
        track.append({'time': o['ordered_at'] or '', 'node': '待发货', 'detail': o['status']})
    o['logistics'] = track

# 官方工单类型 → 引擎识别的粗粒度 type（'退款' 参与重复退款统计）
TICKET_TYPE_MAP = {
    '补发换货': '补发换货',
    '线下打款': '退款',
    '物流': '物流异常',
    '不良反应': '不良反应',
    '售后退货': '退款',
}
for t in tickets:
    t['type'] = TICKET_TYPE_MAP.get(t['ticket_kind'], t['ticket_kind'])
    t['channel'] = '在线客服'
    t['customer_id'] = nick_id.get(t['buyer'], '')

# 会话记录补customer_id（供客服端会话队列与轨迹使用）
for co in chat_out:
    co['customer_id'] = nick_id.get(co['buyer'], '')
    co['order_id'] = co['order_id'] or session_order.get(co['session_id'], '')

# 兜底：工单/会话的买家若不在画像内（超出 TOP42），就地补一条最小画像，
# 保证 customer_id 关联不断裂——否则该工单会在三端视图里"查无此人"。
def ensure_customer(buyer):
    if not buyer:
        return ''
    cid = nick_id.get(buyer)
    if cid:
        return cid
    n = len(customers) + 1
    cid = 'C%04d' % (1000 + n)
    sess_n = len({s for s, b in session_buyer.items() if b == buyer})
    tk = [t for t in tickets if t['buyer'] == buyer]
    hist = []
    if tk:
        kinds = collections.Counter(t['ticket_kind'] for t in tk)
        hist.append('%d 张工单（%s）' % (len(tk), '、'.join('%s%d' % (k, v) for k, v in kinds.most_common())))
    if sess_n:
        hist.append('%d 个会话' % sess_n)
    customers.append({
        'customer_id': cid, 'name': buyer, 'phone': '', 'level': '新客',
        'skin_type': '未登记', 'tags': ['有售后记录'] if tk else ['常规咨询'],
        'registered_at': (min([t['created_at'] for t in tk if t['created_at']] or ['']) or '')[:10],
        'last_contact_at': (max([t['created_at'] for t in tk if t['created_at']] or ['']) or '')[:10],
        'total_orders': len(by_buyer_orders.get(buyer, [])),
        'total_amount': round(sum(o['amount'] for o in by_buyer_orders.get(buyer, [])), 2),
        'refund_count': sum(1 for t in tk if t['type'] == '退款'),
        'adr_count': sum(1 for t in tk if t['ticket_kind'] == '不良反应'),
        'session_count': sess_n,
        'ticket_kinds': sorted({t['ticket_kind'] for t in tk}),
        'history_summary': '；'.join(hist) if hist else '仅有会话记录。',
        'buyer_nickname': buyer,
    })
    nick_id[buyer] = cid
    return cid

for t in tickets:
    if not t['customer_id']:
        t['customer_id'] = ensure_customer(t['buyer'])
for co in chat_out:
    if not co['customer_id']:
        co['customer_id'] = ensure_customer(co['buyer'])
    if not co['order_id']:
        co['order_id'] = session_order.get(co['session_id'], '')

# ---------- 8. 评测集：从真实语料抽样 + 规则金标 ----------
EVAL_POS = [
    ('不良反应', '泛红刺痒', '申请退款'),
    ('不良反应', '闷痘爆痘', '申请退款'),
    ('物流异常', '停滞', '查物流'),
    ('物流异常', '丢件', '查物流'),
    ('退款打款', '价保', '投诉建议'),
    ('售后退货', '七天无理由', '申请退款'),
    ('补发换货', '漏发赠品', '赠品发票'),
    ('补发换货', '错发色号', '投诉建议'),
    ('产品咨询', '肤质', '肤质咨询'),
    ('产品咨询', '优惠', '其他咨询'),
]
# 中文意图标签 → 引擎内部 key（与 zhixin taxonomy.js 保持一致）
INTENT_BY_LABEL = {
    '查物流': 'track', '申请退款': 'refund', '肤质咨询': 'consult',
    '赠品发票': 'invoice', '投诉建议': 'complaint', '转人工': 'transfer',
    '其他咨询': 'other',
}

eval_set = []
eid = 0
for maj, minr, intent in EVAL_POS:
    # 只取每个会话的**首条买家消息**作为评测样本。
    # 原因：会话内后续消息（"行，等你们回访""麻烦了"等）不再表达原始诉求，
    # 若整段贴同一意图金标，等于用错误的标注去惩罚引擎。
    sess_first = {}
    for r in chat_rows:
        sid = r.get('会话ID', '')
        if not sid or r.get('角色') != '买家':
            continue
        if r.get('scene_major') != maj or minr not in (r.get('scene_minor') or ''):
            continue
        t = (r.get('message_text') or '').strip()
        if len(t) < 8:
            continue
        if sid not in sess_first:
            sess_first[sid] = t
    for sid, t in sess_first.items():
        eid += 1
        eval_set.append({
            'id': 'E%02d' % eid,
            'text': t,
            'gold_intent': intent,
            'gold_intent_key': INTENT_BY_LABEL[intent],
            'source': '官方赛题语料 · 会话首条买家消息',
            'scene': '%s/%s' % (maj, minr),
            'session_id': sid,
        })

# ---------- 写出 ----------
os.makedirs(OUT, exist_ok=True)

def dump(fn, obj):
    p = os.path.join(OUT, fn)
    with open(p, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
    print('  %-22s %7d bytes' % (fn, os.path.getsize(p)))

NOTE = '数据来源：赛题官方提供材料《赛题 1：数据共情者-业务数据.xlsx》（AI 生成虚构 MOCK 数据）'
print('写出 %s' % OUT)
dump('chat_logs.json', {
    'meta': {'dataset': '赛题官方提供材料', 'note': '虚构 MOCK 数据（官方声明）', 'source': NOTE,
             'description': '真实赛题语料会话，含 5 类工单关联，按会话连续排列。'},
    'sessions': chat_out,
})
dump('orders.json', {
    'meta': {'dataset': '赛题官方提供材料', 'note': '虚构 MOCK 数据（官方声明）', 'source': NOTE},
    'orders': orders,
})
dump('tickets.json', {
    'meta': {'dataset': '赛题官方提供材料', 'note': '虚构 MOCK 数据（官方声明）', 'source': NOTE,
             'description': '5 类工单归一：补发换货/线下打款/物流/不良反应/售后退货'},
    'tickets': tickets,
})
dump('customers.json', {
    'meta': {'dataset': '赛题官方提供材料', 'note': '虚构 MOCK 数据（官方声明）', 'source': NOTE,
             'description': '按买家昵称从订单与工单聚合出的顾客画像'},
    'customers': customers,
})
dump('scenes.json', {
    'meta': {'dataset': '赛题官方提供材料', 'note': '虚构 MOCK 数据（官方声明）', 'source': NOTE,
             'description': '演示场景全部取自官方真实会话，非自拟'},
    'scenes': scenes,
})
dump('eval_official.json', {
    'meta': {'dataset': '赛题官方提供材料', 'note': '虚构 MOCK 数据（官方声明）', 'source': NOTE,
             'description': '从官方语料分层抽样，用于意图识别评测（金标由 scene_minor 决定，非人工标注）'},
    'items': eval_set,
})

print('\n统计：订单 %d / 工单 %d / 会话 %d / 顾客 %d / 场景 %d / 评测 %d'
      % (len(orders), len(tickets), len(chat_out), len(customers), len(scenes), len(eval_set)))
print('\n场景预览：')
for s in scenes:
    print('  %s %-22s seed=%s' % (s['scene_id'], s['name'], s['seed_message'][:52]))