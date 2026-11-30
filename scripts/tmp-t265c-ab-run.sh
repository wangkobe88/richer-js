#!/bin/bash
# T265 续三 对拍驱动（一次性；2026-11-30 用户裁定「“中等市值卖早了”，如果活跃度失去了，我认为卖了也对，但是活跃度尚在则
# 不应该接受小亏离场」→ 第八门「活跃度尚在不小亏离场」activity_hold）——182 跑：
#   集合窗（090d2d6d，基底 9c4cf824）逐臂串行（一次一个实验），每臂「克隆 → 立即启动」（并行会话清理脚本的教训：预建实验行会被扫掉）。
#   包=主包 trading-standard-v1 v80（本轮不动包——门控不进策略包；各臂只差注册表缺省 / 实验级 sellPointTypes.policy）。
#
#   首拍（代码 @915a8b75：注册表缺省=第八门只开中等市值）——结果否证，缺省改关：
#     coll-actoff   实验级 {"*":{"activityHold":"skip"}}     同代码基线（显式关）。对定稿基线 26700249（更早代码）的差只来自其间代码改动（T267 买侧臂）
#     coll-actmid   无覆盖（=注册表缺省：只开中等市值）        用户裁定的范围：−0.14pt（变好 0 / 变差 4）
#     coll-actall   实验级 {"*":{"activityHold":{}}}          全类型启用：−0.43pt（变好 9 / 变差 35）
#   复拍（缺省改关后的代码）——验证缺省改动零副作用 + 启动日志逐类型有效 policy 行（首版实验级只给部分键时打出 undefined，已修）：
#     coll-actdflt  无覆盖（注册表缺省=关）                      应与 coll-actoff 逐笔相同
#     coll-actmid2  实验级 {"mid_cap":{"activityHold":{}}}      显式只开中等市值；应与 coll-actmid 逐笔相同
#     coll-actall2  实验级 {"*":{"activityHold":{}}}             全类型启用；应与 coll-actall 逐笔相同（实测 324/325 相同，Aline 一张 +0.005 B）
#     coll-actall3  同 actall2 的第三次跑                        给 Aline 这一张定性：同配置多跑之间的差异是回测抖动还是缺省改动引入
#   实验 id 从 driver 日志的 NEW 行读：logs/t265c-ab-driver.log；引擎输出 logs/t265c-ab-<tag>.out
# 用法：cd /home/ubuntu/richer-js-t265 && (setsid nohup bash scripts/tmp-t265c-ab-run.sh [tag …] > /dev/null 2>&1 < /dev/null &)
# ⚠--desc 的值在 bash 双引号里：内层不能再出现双引号（会被截断，* 还会做 glob 展开）；policy 原文只写进 --sell-policy 实参
NEW=/home/ubuntu/richer-js-t265
L=$NEW/logs
C=9c4cf824-27cb-4fda-a90d-183746c46dab
LOG=$L/t265c-ab-driver.log
P=trading-standard-v1
arm() { # $1=tag $2=基底 $3=包 $4=policy-json（可空） $5=描述
  cd "$NEW" || return 1
  local id pol=()
  [ -n "$4" ] && pol=(--sell-policy "$4")
  id=$(node scripts/clone-experiment.cjs --src "$2" --name "t265c-$1" --pack "$3" "${pol[@]}" --desc "$5" 2>&1 | tee -a "$L/t265c-ab-clone-$1.out" | grep '^NEW_ID=' | tail -1 | cut -d= -f2)
  if [ -z "$id" ]; then echo "[$(date -u +%m-%d\ %H:%M:%S)] CLONE FAIL $1" >> $LOG; return 1; fi
  echo "[$(date -u +%m-%d\ %H:%M:%S)] NEW $1 $id" >> $LOG
  echo "[$(date -u +%m-%d\ %H:%M:%S)] START $1 $id ($NEW @ $(git rev-parse --short HEAD))" >> $LOG
  node src/run-engine.js "$id" > "$L/t265c-ab-$1.out" 2>&1
  echo "[$(date -u +%m-%d\ %H:%M:%S)] END $1 exit=$?" >> $LOG
}
want() { if [ -z "$SELECTED" ]; then return 0; fi; local t; for t in $SELECTED; do [ "$t" = "$1" ] && return 0; done; return 1; }
SELECTED="$*"
# ——首拍（@915a8b75：注册表缺省=只开中等市值；已跑，勿重跑同名）——
want coll-actoff && arm coll-actoff $C $P '{"*":{"activityHold":"skip"}}' "T265 续三·集合窗：同代码基线（第八门显式关；主包 v80）——对定稿基线 26700249 的差只应来自其间的代码改动"
want coll-actmid && arm coll-actmid $C $P "" "T265 续三·集合窗：第八门只开中等市值（@915a8b75 注册表缺省；下跌止损腿 ∧ 近30s成交≥0.49B ∧ 浮盈在-10%~0 → 过滤）"
want coll-actall && arm coll-actall $C $P '{"*":{"activityHold":{}}}' "T265 续三·集合窗：第八门全类型启用（实验级 policy 通配 activityHold 空对象=全类型激活）"
# ——复拍（缺省改关后）——
want coll-actdflt && arm coll-actdflt $C $P "" "T265 续三·集合窗复拍：注册表缺省（第八门缺省关闭、无任何覆盖）——应与 coll-actoff 逐笔相同"
want coll-actmid2 && arm coll-actmid2 $C $P '{"mid_cap":{"activityHold":{}}}' "T265 续三·集合窗复拍：第八门显式只开中等市值——应与 coll-actmid 逐笔相同"
want coll-actall2 && arm coll-actall2 $C $P '{"*":{"activityHold":{}}}' "T265 续三·集合窗复拍：第八门全类型启用——应与 coll-actall 逐笔相同"
want coll-actall3 && arm coll-actall3 $C $P '{"*":{"activityHold":{}}}' "T265 续三·集合窗复拍：第八门全类型启用第三次跑（给 Aline 一张的跑间差异定性）"
echo "[$(date -u +%m-%d\ %H:%M:%S)] ALL DONE" >> $LOG
