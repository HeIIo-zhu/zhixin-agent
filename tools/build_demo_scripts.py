#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
为每个演示场景生成「一键演示内容」（demo_script）。

设计原则：
  * 演示脚本里的每一句都必须是官方语料里真实出现过的原话（逐字，不许自己编），
    这样「一键演示」演的是赛题真实会话，而不是写死的样例台词。
  * 每个场景按自己的会话轮次回放：顾客多轮发言 → 引擎每轮实时识别情绪/意图/风险
    → 该轮若带图则触发多模态 → 最后客服采纳建议 → 主管看板按风险闭环。
  * vision 挂在「顾客说发图了」的那一轮，语义要对得上（例如 SC7 碎瓶照挂在
    「照片发你了，你看看这惨状」那一轮）。

本脚本只改 data/scenes.json，不碰 index.html；改完再跑 inject_official_data.py。
"""
import io, json, os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data')

# 每个场景：按 seq 指定要回放的「顾客」消息，以及该轮附带的多模态证据
# vision: 挂在哪一轮（seq）；None = 本轮无图
PLAN = {
    'SC1': {'vision_seq': 1,  'vision': 'skin',
            'seqs': [1, 3, 5, 7],
            'note': '不良反应多轮追问：先恐慌 → 给使用时长 → 交代肤质年龄 → 追问能否续用；'
                    '引擎全程识别「不良反应 + 情绪升级」，首轮配皮肤状态照。'},
    'SC2': {'vision_seq': 1,  'vision': 'chat',
            'seqs': [1, 3, 5, 7],
            'note': '空包裹仅退款质疑：顾客从激烈质问 → 拒绝提供照片 → 威胁平台介入 → 放狠话；'
                    '引擎识别「仅退款异常 + 情绪升级」，首轮配聊天截图作为历史进线证据。'},
    'SC3': {'vision_seq': 1,  'vision': 'chat',
            'seqs': [1, 4, 6, 8],
            'note': '物流停滞疑似丢件：顾客报快递单号停滞三四天 → 嫌核实太久 → 要明确时限 → 接受等待；'
                    '引擎识别「物流异常 + 情绪升级」，首轮配聊天截图。'},
    'SC4': {'vision_seq': 1,  'vision': 'chat',
            'seqs': [1, 3, 5, 7],
            'note': '大促价保补差：顾客以退货重拍施压 → 确认补差方式 → 追问到账时间 → 情绪回落；'
                    '引擎识别「价保补差 + 情绪升级」，首轮配聊天截图。'},
    'SC5': {'vision_seq': 1,  'vision': 'batch',
            'seqs': [1, 4, 6],
            'note': '漏发赠品补发：顾客核对赠品是否漏发 → 强调「冲着赠品买的」→ 接受补发；'
                    '引擎识别「补发权益 + 重复进线」，首轮配商品批次图核对赠品 SKU。'},
    'SC6': {'vision_seq': None, 'vision': None,
            'seqs': [3, 5, 7],
            'note': '纯咨询场景（无多模态）：套装推荐 → 追问赠品 → 认可推荐；引擎识别「肤质咨询」，'
                    '全程无风险预警。开场刻意从有信息量的那句开始 —— 若以「在吗？啊」这类寒暄开场，'
                    '引擎会正确判为「其他咨询」，与场景面板标注的预期意图不一致，容易被误读成识别错误。'},
    'SC7': {'vision_seq': 3,  'vision': 'damage',
            'seqs': [1, 3, 5],
            'note': '包裹破损碎瓶：顾客描述碎瓶渗漏 → 补发破损照 → 追问发货时效；'
                    '引擎识别「运输破损 + 情绪升级」，破损照挂在「照片发你了」那一轮。'},
}

with io.open(os.path.join(DATA, 'scenes.json'), encoding='utf-8') as f:
    scenes_doc = json.load(f)
with io.open(os.path.join(DATA, 'chat_logs.json'), encoding='utf-8') as f:
    sessions = {s['session_id']: s for s in json.load(f)['sessions']}

# 官方语料全文索引（用于「脚本必须是原话」的校验）
corpus = set()
for s in sessions.values():
    for m in s['messages']:
        t = (m.get('content') or '').strip()
        if t:
            corpus.add(t)

errors = []
for sc in scenes_doc['scenes']:
    sid = sc['scene_id']
    plan = PLAN.get(sid)
    if not plan:
        errors.append('%s 缺少演示脚本计划' % sid)
        continue
    sess = sessions.get(sc['session_id'])
    if not sess:
        errors.append('%s 找不到会话 %s' % (sid, sc['session_id']))
        continue
    by_seq = {m['seq']: m for m in sess['messages']}
    script = []
    for seq in plan['seqs']:
        m = by_seq.get(seq)
        if not m:
            errors.append('%s 会话中不存在 seq=%s' % (sid, seq))
            continue
        if m['role'] != 'customer':
            errors.append('%s seq=%s 不是顾客发言（role=%s）' % (sid, seq, m['role']))
            continue
        text = (m.get('content') or '').strip()
        step = {'role': 'customer', 'text': text, 'seq': seq}
        if plan['vision_seq'] == seq and plan['vision']:
            step['vision'] = plan['vision']
        script.append(step)
        if text not in corpus:
            errors.append('%s seq=%s 文本不在官方语料中' % (sid, seq))

    sc['demo_script'] = script
    sc['demo_note'] = plan['note']
    sc['demo_turns'] = len(script)
    sc['demo_vision'] = plan['vision']

if errors:
    print('❌ 演示脚本生成失败：')
    for e in errors:
        print('   -', e)
    sys.exit(1)

# SC7 的「碎瓶」证据不是皮肤照，修正为包裹破损照
for sc in scenes_doc['scenes']:
    if sc['scene_id'] == 'SC7':
        sc['vision_kind'] = 'damage'

scenes_doc['meta']['demo_script_note'] = (
    'demo_script：一键演示时该场景回放的真实语料轮次（逐字取自 chat_logs.json）；'
    'vision 字段表示该轮同时触发多模态证据；demo_note 为演示动线说明。')

with io.open(os.path.join(DATA, 'scenes.json'), 'w', encoding='utf-8') as f:
    json.dump(scenes_doc, f, ensure_ascii=False, indent=1)
    f.write('\n')

print('✅ 已为 %d 个场景写入一键演示脚本（全部取自官方语料原话）：' % len(scenes_doc['scenes']))
for sc in scenes_doc['scenes']:
    print('   %s  %d 轮  多模态=%-7s  首轮「%s…」' % (
        sc['scene_id'], sc['demo_turns'], sc['demo_vision'] or '无', sc['demo_script'][0]['text'][:18]))
