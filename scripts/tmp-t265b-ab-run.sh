#!/bin/bash
# T265 续二 对拍驱动（一次性；2026-11-30 用户看基线 0e30e845 逐票复盘后的六条反馈修正）——182 跑：
#   集合窗（090d2d6d，基底 9c4cf824）4 臂串行（一次一个实验），逐臂「克隆 → 立即启动」（并行会话清理脚本的教训：
#   预建实验行会被扫掉）。代码=worktree richer-js-t265（dd7b71ba）。主包本轮先不动——用独立对拍包。
#     coll-same78  v78 冻结包 + 基线当时的门层状态  同代码基线：应与基线实验 0e30e845 逐笔相同（验证「新代码跑旧包 + 旧门层状态
#                  零行为变化」）——实验级 policy 覆盖把注册表还原成 8cda6b67 的形状：第七门关（当时没有这道门）+ 中等市值强下跌线关
#                  （当时只有高/超高有线；中等线与 blockIfUptrend 是续二新增）——只关第七门不够：中等市值会吃上新线，与基线不可比
#                  （首跑即此错，a8433fee 中止留行）
#     coll-fixoff  v79 包 + 第七门关        六条反馈修正（下跌止损F / A·B 按类型确认窗 / 中等市值强下跌线+短线在涨不卖）
#     coll-fixflt  v79 包 + 第七门 filter    修正 + 低活跃度断流过滤（买入前低活跃 ∧ 价格未跌 → 过滤断流信号）
#     coll-fixext  v79 包 + 第七门 extend    修正 + 只接纳更长的断流（断流 ≥120s 才放行）
#   ——拆解（修正臂首拍对基线持平 +0.11pt / 胜率 −1.79pt：F 在 10~15% 浅回调里把后来的赢家提前卖了）——
#     coll-fixnof  v79 去掉 F（按类型确认窗 + 中等市值线），第七门关   隔离 F 的净贡献
#     coll-fixf15  v79 的 F 只缩腿龄不降深度（5s·15%），第七门关        用户原话「15 秒有点长」=腿龄；深度未提
#   实验 id 从 driver 日志的 NEW 行读：logs/t265b-ab-driver.log；引擎输出 logs/t265b-ab-<tag>.out
# 用法：cd /home/ubuntu/richer-js-t265 && (setsid nohup bash scripts/tmp-t265b-ab-run.sh [tag …] > /dev/null 2>&1 < /dev/null &)
NEW=/home/ubuntu/richer-js-t265
L=$NEW/logs
C=9c4cf824-27cb-4fda-a90d-183746c46dab
LOG=$L/t265b-ab-driver.log
SKIP='{"*":{"stallQuietHold":"skip"}}'
BASE78='{"*":{"stallQuietHold":"skip","strongDowntrend":"skip"},"ultra_cap":{"strongDowntrend":{"minLegSec":30,"minDepthPct":30}},"high_cap":{"strongDowntrend":{"minLegSec":30,"minDepthPct":20}}}'
arm() { # $1=tag $2=基底 $3=包 $4=policy-json（可空） $5=描述
  cd "$NEW" || return 1
  local id pol=()
  [ -n "$4" ] && pol=(--sell-policy "$4")
  id=$(node scripts/clone-experiment.cjs --src "$2" --name "t265b-$1" --pack "$3" "${pol[@]}" --desc "$5" 2>&1 | tee -a "$L/t265b-ab-clone-$1.out" | grep '^NEW_ID=' | tail -1 | cut -d= -f2)
  if [ -z "$id" ]; then echo "[$(date -u +%m-%d\ %H:%M:%S)] CLONE FAIL $1" >> $LOG; return 1; fi
  echo "[$(date -u +%m-%d\ %H:%M:%S)] NEW $1 $id" >> $LOG
  echo "[$(date -u +%m-%d\ %H:%M:%S)] START $1 $id ($NEW)" >> $LOG
  node src/run-engine.js "$id" > "$L/t265b-ab-$1.out" 2>&1
  echo "[$(date -u +%m-%d\ %H:%M:%S)] END $1 exit=$?" >> $LOG
}
want() { if [ -z "$SELECTED" ]; then return 0; fi; local t; for t in $SELECTED; do [ "$t" = "$1" ] && return 0; done; return 1; }
SELECTED="$*"
want coll-same78 && arm coll-same78 $C t265b-ab-v78-frozen "$BASE78" "T265 续二·集合窗：同代码基线（主包 v78 冻结包 9 腿 + 基线当时的门层状态：第七门关、中等市值强下跌线关）——应与 0e30e845 逐笔相同"
want coll-fixoff && arm coll-fixoff $C t265b-ab-v79 "$SKIP" "T265 续二·集合窗：六条反馈修正（下跌止损F + A/B 按类型确认窗 + 中等市值强下跌线·短线在涨不卖），第七门关"
want coll-fixflt && arm coll-fixflt $C t265b-ab-v79 '{"*":{"stallQuietHold":{"mode":"filter"}}}' "T265 续二·集合窗：六条反馈修正 + 第七门 filter（买入前低活跃 ∧ 价格未跌 → 过滤断流信号）"
want coll-fixext && arm coll-fixext $C t265b-ab-v79 '{"*":{"stallQuietHold":{"mode":"extend"}}}' "T265 续二·集合窗：六条反馈修正 + 第七门 extend（低活跃未跌的断流 ≥120s 才放行）"
want coll-fixnof && arm coll-fixnof $C t265b-ab-v79-nof "$SKIP" "T265 续二·集合窗拆解：v79 去掉下跌止损F（按类型确认窗 + 中等市值线保留），第七门关"
want coll-fixf15 && arm coll-fixf15 $C t265b-ab-v79-f15 "$SKIP" "T265 续二·集合窗拆解：下跌止损F 只缩腿龄不降深度（fallLegSec>=5 AND fallLegDepthPct>=15），第七门关"
#   ——定稿基线（主包升 v79 后，无任何实验级覆盖：验证「部署的主包 + 注册表缺省」≡ 定稿臂 coll-fixf15）——
#     coll-v79     主包 trading-standard-v1 v79（F 5s·15% + A/B byType），第七门缺省关
want coll-v79 && arm coll-v79 $C trading-standard-v1 "" "T265 续二·集合窗定稿基线：主包 v79（下跌止损F 5s·15% + A/B 按类型确认窗 + 中等市值强下跌线；第七门缺省关）"
echo "[$(date -u +%m-%d\ %H:%M:%S)] ALL DONE" >> $LOG
