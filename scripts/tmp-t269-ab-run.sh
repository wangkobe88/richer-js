#!/bin/bash
# T269 对拍驱动（一次性；2026-11-30 用户看缺省臂实验 c1f5ccc9 逐票复盘后的两条裁定）——182 跑：
#   ① 「这种作弊倾向的直线砸盘，不要被强下跌趋势门过滤」（牛牛 0x115f…7777）
#   ② 「这种快速拉升点位，要卖一张卡」（Gigacz 0x6aa1…7777）+「…快速高拉点位，能不能识别出来，卖一卡」（너드 캣 0xe7e8…7777）
#   集合窗（090d2d6d，基底 9c4cf824）4 臂串行（一次一个实验），逐臂「克隆 → 立即启动」。两条豁免代码侧缺省关闭——
#   各臂只差实验级 sellPointTypes.policy / 对拍包（T269 对拍包 tmp-t269-ab-packs.cjs --commit 先建好）。
#     coll-t269-base    无覆盖（主包当前版）                         同代码基线
#     coll-t269-dump25  三档强度线加 dumpDropPct:25                  直线砸盘腿（腿内任意 3 秒跌 ≥25%）不过第六门
#     coll-t269-spkex   {"*":{"spikeExempt":"active"}}               尖刺上涨腿（条件不变）不受 famous/聪明钱/机器在场门拦
#     coll-t269-spkex2  对拍包 t269-ab-main-spk + spikeExempt        再加 10 秒快速高拉 OR 臂（chg10≥20 ∧ pp≥50）
#   ——复拍（冲高落袋腿豁免 A/B +0.31pt → 注册表缺省启用后）——
#     coll-t269-dflt   无覆盖（注册表缺省=豁免开）                       应与 coll-t269-spkex 逐笔相同
#     coll-t269-spoff  {"*":{"spikeExempt":"skip"}}                      应与 coll-t269-base 逐笔相同
#   实验 id 从 driver 日志的 NEW 行读：logs/t269-ab-driver.log；引擎输出 logs/t269-ab-<tag>.out
# 用法：cd /home/ubuntu/richer-js-t265 && (setsid nohup bash scripts/tmp-t269-ab-run.sh [tag …] > /dev/null 2>&1 < /dev/null &)
# ⚠--desc 的值在 bash 双引号里：内层不能再出现双引号；policy 原文只写进 --sell-policy 实参
NEW=/home/ubuntu/richer-js-t265
L=$NEW/logs
C=9c4cf824-27cb-4fda-a90d-183746c46dab
LOG=$L/t269-ab-driver.log
P=trading-standard-v1
arm() { # $1=tag $2=基底 $3=包 $4=policy-json（可空） $5=描述
  cd "$NEW" || return 1
  local id pol=()
  [ -n "$4" ] && pol=(--sell-policy "$4")
  id=$(node scripts/clone-experiment.cjs --src "$2" --name "t269-$1" --pack "$3" "${pol[@]}" --desc "$5" 2>&1 | tee -a "$L/t269-ab-clone-$1.out" | grep '^NEW_ID=' | tail -1 | cut -d= -f2)
  if [ -z "$id" ]; then echo "[$(date -u +%m-%d\ %H:%M:%S)] CLONE FAIL $1" >> $LOG; return 1; fi
  echo "[$(date -u +%m-%d\ %H:%M:%S)] NEW $1 $id" >> $LOG
  echo "[$(date -u +%m-%d\ %H:%M:%S)] START $1 $id ($NEW @ $(git rev-parse --short HEAD))" >> $LOG
  node src/run-engine.js "$id" > "$L/t269-ab-$1.out" 2>&1
  echo "[$(date -u +%m-%d\ %H:%M:%S)] END $1 exit=$?" >> $LOG
}
want() { if [ -z "$SELECTED" ]; then return 0; fi; local t; for t in $SELECTED; do [ "$t" = "$1" ] && return 0; done; return 1; }
SELECTED="$*"
DUMP='{"ultra_cap":{"strongDowntrend":{"minLegSec":30,"minDepthPct":30,"dumpDropPct":25}},"high_cap":{"strongDowntrend":{"minLegSec":30,"minDepthPct":20,"dumpDropPct":25}},"mid_cap":{"strongDowntrend":{"minLegSec":15,"minDepthPct":15,"blockIfUptrend":true,"dumpDropPct":25}}}'
SPK='{"*":{"spikeExempt":"active"}}'
want coll-t269-base && arm coll-t269-base $C $P "" "T269·集合窗：同代码基线（主包当前版，无覆盖；两条 T269 豁免缺省关闭）"
want coll-t269-dump25 && arm coll-t269-dump25 $C $P "$DUMP" "T269·集合窗：直线砸盘腿不过强下跌趋势门（三档强度线加 dumpDropPct 25=腿内任意 3 秒跌 25% 以上；牛牛 0x115f 案）"
want coll-t269-spkex && arm coll-t269-spkex $C $P "$SPK" "T269·集合窗：尖刺上涨腿不受 famous/聪明钱/机器在场门拦（spikeExempt active；Gigacz 0x6aa1 案）"
want coll-t269-spkex2 && arm coll-t269-spkex2 $C t269-ab-main-spk "$SPK" "T269·集合窗：尖刺腿加 10 秒快速高拉 OR 臂（chg10≥20 且 pp≥50）+ 不受在场门拦（너드 캣 0xe7e8 案）"
# ——复拍（冲高落袋腿豁免改为注册表缺省启用之后）——
#     coll-t269-dflt   无覆盖（注册表缺省=冲高落袋腿豁免开）           应与 coll-t269-spkex 逐笔相同（+10.0557 B）
#     coll-t269-spoff  {"*":{"spikeExempt":"skip"}}（显式关）            应与 coll-t269-base 逐笔相同（+9.8512 B）=新缺省下的同代码基线
want coll-t269-dflt && arm coll-t269-dflt $C $P "" "T269·集合窗复拍：注册表缺省（冲高落袋腿豁免三档启用；直线砸盘豁免关）——应与 coll-t269-spkex 逐笔相同"
want coll-t269-spoff && arm coll-t269-spoff $C $P '{"*":{"spikeExempt":"skip"}}' "T269·集合窗复拍：冲高落袋腿豁免显式关——应与 coll-t269-base 逐笔相同（新缺省下的同代码基线）"
echo "[$(date -u +%m-%d\ %H:%M:%S)] ALL DONE" >> $LOG
