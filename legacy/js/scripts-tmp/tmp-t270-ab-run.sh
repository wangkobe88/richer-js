#!/bin/bash
# T270 对拍驱动（一次性；2026-11-30 用户看实验 4fba02a1 票 0xb96de1cf…7777：「下跌止损……在 debounce 的时候，价格已经开始
# 回升了。给下跌止损带上一些限制吧，至少不要卖在『买入』点位/价格超短期上涨上」）——182 跑：
#   案源两半：① 触发层——零证据到上限的强制 fire 按陈旧快照盲卖（低 / 地板市值 A/B byType 与全类型 F 的确认窗上限 3 秒）；
#             ② 过滤层——fire 时不检查「最近一笔是不是买入 / 价格是不是在超短期上涨」（只有中等市值有 blockIfUptrend）。
#   集合窗（090d2d6d，基底 9c4cf824）4 臂串行（一次一个实验），逐臂「克隆 → 立即启动」；两半代码侧都缺省关闭——
#   各臂只差对拍包（T270 对拍包 tmp-t270-ab-packs.cjs --commit 先建好）/ 实验级 sellPointTypes.policy。
#     coll-t270-base   主包当前版，无覆盖                                  同代码基线（应与 e58a758c 逐笔相同）
#     coll-t270-nb     对拍包 t270-ab-main-noblind，无覆盖                 ① 零证据不盲卖（下跌止损 A/B/F 确认窗上限 3s → 60s）
#     coll-t270-gate   主包当前版 + 五档过滤臂                              ② 短线在涨/主动买占优 + 最近一笔是买入 → 下跌止损信号过滤
#     coll-t270-both   对拍包 + 五档过滤臂                                  ① + ②
#   ——追加一（首拍四臂后；⚠这两臂的 policy 写错——'*' 是**维度级整体覆盖**：{"*":{"strongDowntrend":两臂}} 把中 / 高 / 超高三档
#     注册表强度线也一并换成了两臂，实际=「五档两臂、不设强度线」，不是「只开低 / 地板」。实验描述已更正，留档不删）——
#     coll-t270-glow   主包当前版 + {"*":{两臂}} = 五档两臂、不设强度线      误配臂（对照用）
#     coll-t270-nbglow 对拍包 + 同上                                      误配臂（对照用）
#   ——追加二（只开低 / 地板市值的正确写法：逐类型写，三档强度线保持注册表；案源 U23 是低市值）——
#     coll-t270-glow2   主包当前版 + 低 / 地板市值两臂                       ② 的最小范围
#     coll-t270-nbglow2 对拍包 + 低 / 地板市值两臂                          ① + ②（最小范围）
#   ——主包 v82 部署后的复拍（2026-11-30 用户看完八臂数据后「那就使用这个策略呗」= 采用 ①；② 仍缺省关闭）——
#     coll-t270-v82    主包 v82，无覆盖                                       应与 coll-t270-nb（6355e977）逐笔相同 = 新的现行基线
#   实验 id 从 driver 日志的 NEW 行读：logs/t270-ab-driver.log；引擎输出 logs/t270-ab-<tag>.out
# 用法：cd /home/ubuntu/richer-js-t265 && (setsid nohup bash scripts/tmp-t270-ab-run.sh [tag …] > /dev/null 2>&1 < /dev/null &)
# ⚠--desc 的值在 bash 双引号里：内层不能再出现双引号；policy 原文只写进 --sell-policy 实参
NEW=/home/ubuntu/richer-js-t265
L=$NEW/logs
C=9c4cf824-27cb-4fda-a90d-183746c46dab
LOG=$L/t270-ab-driver.log
P=trading-standard-v1
NP=t270-ab-main-noblind
arm() { # $1=tag $2=基底 $3=包 $4=policy-json（可空） $5=描述
  cd "$NEW" || return 1
  local id pol=()
  [ -n "$4" ] && pol=(--sell-policy "$4")
  id=$(node scripts/clone-experiment.cjs --src "$2" --name "t270-$1" --pack "$3" "${pol[@]}" --desc "$5" 2>&1 | tee -a "$L/t270-ab-clone-$1.out" | grep '^NEW_ID=' | tail -1 | cut -d= -f2)
  if [ -z "$id" ]; then echo "[$(date -u +%m-%d\ %H:%M:%S)] CLONE FAIL $1" >> $LOG; return 1; fi
  echo "[$(date -u +%m-%d\ %H:%M:%S)] NEW $1 $id" >> $LOG
  echo "[$(date -u +%m-%d\ %H:%M:%S)] START $1 $id ($NEW @ $(git rev-parse --short HEAD))" >> $LOG
  node src/run-engine.js "$id" > "$L/t270-ab-$1.out" 2>&1
  echo "[$(date -u +%m-%d\ %H:%M:%S)] END $1 exit=$?" >> $LOG
}
want() { if [ -z "$SELECTED" ]; then return 0; fi; local t; for t in $SELECTED; do [ "$t" = "$1" ] && return 0; done; return 1; }
SELECTED="$*"
# 五档过滤臂：未设强度线的低 / 地板市值只开两臂（'*'）；设了强度线的三档须整条重写（对象维度整体覆盖，不逐键合并）
GATE='{"*":{"strongDowntrend":{"blockIfUptrend":true,"blockIfBuyTick":true}},"mid_cap":{"strongDowntrend":{"minLegSec":15,"minDepthPct":15,"blockIfUptrend":true,"blockIfBuyTick":true}},"high_cap":{"strongDowntrend":{"minLegSec":30,"minDepthPct":20,"blockIfUptrend":true,"blockIfBuyTick":true}},"ultra_cap":{"strongDowntrend":{"minLegSec":30,"minDepthPct":30,"blockIfUptrend":true,"blockIfBuyTick":true}}}'
want coll-t270-base && arm coll-t270-base $C $P "" "T270·集合窗：同代码基线（主包当前版，无覆盖；过滤臂缺省关闭、确认窗上限原样）——应与 e58a758c 逐笔相同"
want coll-t270-nb && arm coll-t270-nb $C $NP "" "T270·集合窗：零证据不盲卖（对拍包：下跌止损 A/B/F 确认窗上限 3s 改 60s；票 0xb96de1cf 案）"
want coll-t270-gate && arm coll-t270-gate $C $P "$GATE" "T270·集合窗：下跌止损过滤臂（五档：短线在涨/主动买占优 + 最近一笔是买入 → 过滤）"
want coll-t270-both && arm coll-t270-both $C $NP "$GATE" "T270·集合窗：零证据不盲卖 + 下跌止损过滤臂（两者都开）"
# ⚠误配臂（追加一）：'*' 通配是维度级整体覆盖——这三档的强度线被一并替换（=五档两臂、不设强度线）；保留 tag 供复现，描述按实际写
GLOW_WRONG='{"*":{"strongDowntrend":{"blockIfUptrend":true,"blockIfBuyTick":true}}}'
want coll-t270-glow && arm coll-t270-glow $C $P "$GLOW_WRONG" "T270·集合窗：下跌止损两臂开到五档且不设强度线（星号覆盖连带替换三档强度线；非只开低/地板）"
want coll-t270-nbglow && arm coll-t270-nbglow $C $NP "$GLOW_WRONG" "T270·集合窗：零证据不盲卖 + 下跌止损两臂开到五档且不设强度线（星号覆盖；非只开低/地板）"
# 只开低 / 地板市值（追加二）：逐类型写——'*' 会连带替换三档强度线，不能用
GLOW='{"low_cap":{"strongDowntrend":{"blockIfUptrend":true,"blockIfBuyTick":true}},"normal":{"strongDowntrend":{"blockIfUptrend":true,"blockIfBuyTick":true}}}'
want coll-t270-glow2 && arm coll-t270-glow2 $C $P "$GLOW" "T270·集合窗：下跌止损过滤臂只开低/地板市值（短线在涨/主动买占优 + 最近一笔是买入 → 过滤；三档强度线保持注册表）"
want coll-t270-nbglow2 && arm coll-t270-nbglow2 $C $NP "$GLOW" "T270·集合窗：零证据不盲卖 + 下跌止损过滤臂只开低/地板市值"
want coll-t270-v82 && arm coll-t270-v82 $C $P "" "T270·集合窗复拍：主包 v82（零证据不盲卖已进包：下跌止损 A/B/F 确认窗上限 60s；过滤臂缺省关闭）——应与 t270-coll-t270-nb 逐笔相同"
echo "[$(date -u +%m-%d\ %H:%M:%S)] ALL DONE" >> $LOG
