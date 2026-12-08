#!/bin/bash
# T313 阶段 2：A2 臂（识别层换口径）在两个 36h 窗上对基线回测——
#   w1 = 2026-12-05T03:19:14Z ~ 2026-12-06T15:19:14Z（北京时间 12-05 11:19 ~ 12-06 23:19），基线 a086efe1
#   w2 = 2026-12-06T15:19:14Z ~ 2026-12-08T03:19:14Z（北京时间 12-06 23:19 ~ 12-08 11:19），基线 6900e5f5
# 克隆基线实验行（时间窗通道、主包 v105、signalGateReal）只换对拍包 t313-a2-mm-swap；两窗串行。
# 用法（182，对拍工作树，注册表补丁须为 a2）：setsid nohup bash scripts/tmp-t313-stage2.sh > logs/t313-stage2.out 2>&1 &
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$WT" || exit 1
mkdir -p logs
SUM="logs/t313-stage2-summary.txt"
rm -f "$SUM"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }
PACK="t313-a2-mm-swap"

run_win() { # <tag> <基底 expId> <实验名> <起> <止> <超时秒>
  local TAG="$1" BASE="$2" NAME="$3" ST="$4" EN="$5" TO="$6" OUT ID RC=0
  note "━━ 窗 $TAG 开始（基底 $BASE）"
  OUT=$(node scripts/clone-experiment.cjs --src "$BASE" --name "$NAME" --desc "T313 A2：做市识别层整体换口径（节奏键 ∧ 同块双钱包占比>=60 ∧ 开盘簇<=40 ∧ 价格带[80,600] ∧ 块数>=8 ∧ 跨度>=8）；窗 $ST ~ $EN；对基线 $BASE 只换对拍包 $PACK" --pack "$PACK" 2>&1) || { echo "$OUT" | tail -5; note "FAIL $TAG 克隆"; return 1; }
  ID=$(echo "$OUT" | grep -a '^NEW_ID=' | tail -1 | cut -d= -f2)
  [ -n "$ID" ] || { echo "$OUT" | tail -5; note "FAIL $TAG 克隆无 NEW_ID"; return 1; }
  note "$TAG 实验=$ID 名称=$NAME 包=$PACK"
  bash scripts/tmp-t313-run-one.sh "$ID" "$PACK" "$TO" > "logs/t313-run-$TAG.out" 2>&1 || RC=$?
  cat "logs/t313-done-$ID.txt" 2>/dev/null | tee -a "$SUM"
  note "$TAG 跑批器退出码=$RC"
  return $RC
}

node scripts/tmp-t313-patch-registry.cjs a2 > logs/t313-patch-a2.out 2>&1 || { note "FAIL 注册表补丁 a2"; echo "STAGE2_DONE rc_w1=1 rc_w2=1" >> "$SUM"; exit 1; }
note "T313 阶段 2 开始 HEAD=$(git rev-parse --short HEAD)"
run_win w1 a086efe1-00d4-403f-a5e6-0af0a9d7c2c8 "t313A2-w1-36h-1205-1206" 2026-12-05T03:19:14Z 2026-12-06T15:19:14Z 3600; R1=$?
run_win w2 6900e5f5-25e4-4e98-b7f2-d5327207f7d6 "t313A2-w2-36h-1206-1208" 2026-12-06T15:19:14Z 2026-12-08T03:19:14Z 3600; R2=$?
note "T313 阶段 2 结束 rc_w1=$R1 rc_w2=$R2"
echo "STAGE2_DONE rc_w1=$R1 rc_w2=$R2" >> "$SUM"
