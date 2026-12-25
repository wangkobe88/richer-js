#!/bin/bash
# T265 卖出体系重整对拍驱动 v3（2026-11-30；182 跑）：8 个臂串行（一次一个实验），setsid nohup 起步。
#   逐臂「克隆 → 立即启动」：实验行在启动前数秒才建——v1 先建 8 行停在 stopped，被并行会话（T264）的清理脚本
#   （/tmp/t264-cleanup-del.js：按 trading_mode=backtest ∧ created_at>=2026-11-28 全扫、仅保留其两条基线、
#   任一目标 running 即中止）在 00:57~01:02 UTC 那轮扫掉，首臂 FK 报错作废；两个原基底 5d829c99 / 21d1682b 同轮被删。
#   现基底改用该清理脚本显式保留的两条 T264 基线（同集合 / 同时间窗 / 同配置）：
#     集合窗 9c4cf824（pt三窗-steady_trend_climb 090d2d6d，v77）/ w1003 592b9f42（10-03~10-05，v77）
#   v2 首跑：coll-v77o 完成；coll-v78 启动即败、其后 6 个克隆全败——01:14 UTC 库侧 PostgREST 报
#   「Could not query the database for the schema cache」（并行会话清理的级联删除把库压住），与策略无关。
#   v3：支持按 tag 选臂；同一批内重跑（对拍只在同批内成立）。
#   旧代码 = worktree richer-js-t263（af5e0054，T263 落地提交 = 改前真身）
#   新代码 = worktree richer-js-t265（a1cf13f9，含 T265 引擎改动 + T264）
# 进度：logs/t265-ab-driver.log（NEW <tag> <实验id> / START / END / ALL DONE / CLONE FAIL）；引擎输出：logs/t265-ab-<tag>.out
# 用法：cd /home/ubuntu/richer-js-t265 && (setsid nohup bash scripts/tmp-t265-ab-run.sh [tag …] > /dev/null 2>&1 < /dev/null &)
OLD=/home/ubuntu/richer-js-t263
NEW=/home/ubuntu/richer-js-t265
L=$NEW/logs
C=9c4cf824-27cb-4fda-a90d-183746c46dab
W=592b9f42-a4d9-47cb-8005-d9339be164c2
arm() { # $1=tag $2=代码树 $3=基底 $4=包 $5=描述
  cd "$NEW" || return 1
  local id
  id=$(node scripts/clone-experiment.cjs --src "$3" --name "t265-$1" --pack "$4" --desc "$5" 2>&1 | grep '^NEW_ID=' | tail -1 | cut -d= -f2)
  if [ -z "$id" ]; then echo "[$(date -u +%m-%d\ %H:%M:%S)] CLONE FAIL $1" >> $L/t265-ab-driver.log; return 1; fi
  echo "[$(date -u +%m-%d\ %H:%M:%S)] NEW $1 $id" >> $L/t265-ab-driver.log
  cd "$2" || return 1
  echo "[$(date -u +%m-%d\ %H:%M:%S)] START $1 $id ($2)" >> $L/t265-ab-driver.log
  node src/run-engine.js "$id" > "$L/t265-ab-$1.out" 2>&1
  echo "[$(date -u +%m-%d\ %H:%M:%S)] END $1 exit=$?" >> $L/t265-ab-driver.log
}
want() { if [ -z "$SELECTED" ]; then return 0; fi; local t; for t in $SELECTED; do [ "$t" = "$1" ] && return 0; done; return 1; }
SELECTED="$*"
# 集合窗（≈3.5 min/臂）
want coll-v77o && arm coll-v77o $OLD $C t265-ab-v77-frozen "T265 对拍·集合窗：主包 v77 冻结包（20 腿）跑在旧代码 af5e0054（改前真身）"
want coll-v78  && arm coll-v78  $NEW $C trading-standard-v1 "T265 对拍·集合窗：主包 v78（卖出体系重整 9 腿）"
want coll-v77n && arm coll-v77n $NEW $C t265-ab-v77-frozen "T265 对拍·集合窗：主包 v77 冻结包跑在新代码（隔离引擎改动）"
# 全局 48h 窗 w1003（≈9 min/臂）
want w-v77o && arm w-v77o $OLD $W t265-ab-v77-frozen "T265 对拍·w1003：主包 v77 冻结包（20 腿）跑在旧代码 af5e0054（改前真身）"
want w-v78  && arm w-v78  $NEW $W trading-standard-v1 "T265 对拍·w1003：主包 v78（卖出体系重整 9 腿）"
want w-v77n && arm w-v77n $NEW $W t265-ab-v77-frozen "T265 对拍·w1003：主包 v77 冻结包跑在新代码（隔离引擎改动）"
want w-nspk && arm w-nspk $NEW $W t265-ab-v78-nospike "T265 对拍·w1003：v78 去掉尖刺上涨腿（归因）"
want w-nstb && arm w-nstb $NEW $W t265-ab-v78-nostopB "T265 对拍·w1003：v78 去掉下跌止损B（归因）"
# 第二批归因（集合窗首拍 v78 − v77 = −2.42pt，头部赢家被下跌止损在正常回撤里清仓）
want w-nodt && arm w-nodt $NEW $W t265-ab-v78-nodowntrend "T265 归因·w1003：v78 去掉下跌止损 A+B"
want w-dtls && arm w-dtls $NEW $W t265-ab-v78-downtrend-lossonly "T265 归因·w1003：下跌止损只在亏损时触发（候选修正①）"
want coll-nodt && arm coll-nodt $NEW $C t265-ab-v78-nodowntrend "T265 归因·集合窗：v78 去掉下跌止损 A+B"
want coll-dtls && arm coll-dtls $NEW $C t265-ab-v78-downtrend-lossonly "T265 归因·集合窗：下跌止损只在亏损时触发（候选修正①）"
want w-dtgd && arm w-dtgd $NEW $W t265-ab-v78-downtrend-gradexempt "T265 归因·w1003：临近毕业（进度>=60%）豁免回撤止损（候选修正②）"
want coll-dtgd && arm coll-dtgd $NEW $C t265-ab-v78-downtrend-gradexempt "T265 归因·集合窗：临近毕业（进度>=60%）豁免回撤止损（候选修正②）"
echo "[$(date -u +%m-%d\ %H:%M:%S)] ALL DONE" >> $L/t265-ab-driver.log
