#!/usr/bin/env python3
"""T265 续三：第八门拦截留痕（tmp-t265c-activity-hold-trace.cjs 输出）分桶——按首次被拦时的浮盈带 / 近 30s 成交额带 /
卖出点位类型 / 被拦次数，看票级差（本实验 − 对照）在哪个子群为正。只读本地文本，零 DB。
用法：python3 scripts/tmp-t265c-trace-cuts.py <trace.out>（trace.out=tmp-t265c-activity-hold-trace.cjs 的输出）"""
import re
import statistics
import sys
from collections import Counter

rows = []
cur = None
for line in open(sys.argv[1], encoding='utf-8'):
    m = re.search(r'首次被拦 \+(\d+)s (下跌止损[A-BF])·(\S+) 浮盈 (-?[\d.]+)% ｜近30s成交=([\d.]+)B', line)
    if m:
        cur = {'t': int(m.group(1)), 'leg': m.group(2), 'spt': m.group(3), 'pp': float(m.group(4)), 'act': float(m.group(5)),
               'hold': None, 'sym': line.split(' ')[0]}
        continue
    if cur is None:
        continue
    m2 = re.search(r'拦截行 (\d+)', line)
    if m2:
        cur['hold'] = int(m2.group(1))
    m3 = re.search(r'本实验离场：\+(\d+)s ([^｜]+)｜末笔浮盈 ([+-]?[\d.]+)%｜盈亏 ([+-][\d.]+) B', line)
    if m3:
        cur['exit_leg'] = m3.group(2).strip()
        cur['exit_pp'] = float(m3.group(3))
        cur['exit_rel'] = int(m3.group(1))
    m4 = re.search(r'对照离场：\+(\d+)s ([^｜]+)｜末笔浮盈 ([+-]?[\d.]+)%｜盈亏 ([+-][\d.]+) B｜差 ([+-][\d.]+) B', line)
    if m4:
        cur['base_pp'] = float(m4.group(3))
        cur['base_rel'] = int(m4.group(1))
        cur['delta'] = float(m4.group(5))
        rows.append(cur)
        cur = None


def show(title, key, order):
    print('==', title)
    for k in order:
        sel = [r for r in rows if key(r) == k]
        if not sel:
            continue
        d = sum(r['delta'] for r in sel)
        up = sum(1 for r in sel if r['delta'] > 1e-9)
        dn = sum(1 for r in sel if r['delta'] < -1e-9)
        print('  %-14s n=%2d  Σ%+.4f B  变好 %d / 变差 %d / 不变 %d' % (k, len(sel), d, up, dn, len(sel) - up - dn))


def ppb(r):
    return '(-3,0]' if r['pp'] > -3 else ('(-6,-3]' if r['pp'] > -6 else '(-10,-6]')


def actb(r):
    return '<0.7' if r['act'] < 0.7 else ('0.7~1.5' if r['act'] < 1.5 else '>=1.5')


print('总 %d 张  Σ%+.4f B' % (len(rows), sum(r['delta'] for r in rows)))
show('按首次被拦时浮盈', ppb, ['(-3,0]', '(-6,-3]', '(-10,-6]'])
show('按首次被拦时近30s成交额(B)', actb, ['<0.7', '0.7~1.5', '>=1.5'])
show('按卖出点位类型', lambda r: r['spt'], ['超高市值', '高市值', '中等市值', '低市值', '地板市值'])
show('按拦截行数（去重后）', lambda r: ('1' if r['hold'] == 1 else ('2~3' if r['hold'] <= 3 else '>=4')), ['1', '2~3', '>=4'])
print('== 交叉：浮盈带 × 成交额带')
for p in ['(-3,0]', '(-6,-3]', '(-10,-6]']:
    for a in ['<0.7', '0.7~1.5', '>=1.5']:
        sel = [r for r in rows if ppb(r) == p and actb(r) == a]
        if sel:
            up = sum(1 for r in sel if r['delta'] > 1e-9)
            dn = sum(1 for r in sel if r['delta'] < -1e-9)
            print('  %-10s %-8s n=%2d  Σ%+.4f  好%d/差%d' % (p, a, len(sel), sum(r['delta'] for r in sel), up, dn))
w = [r for r in rows if r['delta'] < -1e-9]
g = [r for r in rows if r['delta'] > 1e-9]
print('== 变差 %d 张：离场腿 %s' % (len(w), dict(Counter(r['exit_leg'] for r in w))))
print('== 变好 %d 张：离场腿 %s' % (len(g), dict(Counter(r['exit_leg'] for r in g))))
if w:
    print('== 变差票：对照离场浮盈中位 %.1f%% → 本实验离场浮盈中位 %.1f%%；首次被拦 → 离场 中位 %ds（对照 %.0fs）'
          % (statistics.median([r['base_pp'] for r in w]), statistics.median([r['exit_pp'] for r in w]),
             statistics.median([r['exit_rel'] - r['t'] for r in w]), statistics.median([r['base_rel'] - r['t'] for r in w])))
if g:
    print('== 变好票：对照离场浮盈中位 %.1f%% → 本实验离场浮盈中位 %.1f%%；首次被拦 → 离场 中位 %ds'
          % (statistics.median([r['base_pp'] for r in g]), statistics.median([r['exit_pp'] for r in g]),
             statistics.median([r['exit_rel'] - r['t'] for r in g])))
# 事后视角：对照卖后 30 分钟内是否反弹——本实验「被拦后以盈利离场」的比例
pos_exit = [r for r in rows if r['exit_pp'] > 0]
print('== 被拦后最终以盈利离场 %d / %d 张' % (len(pos_exit), len(rows)))
