#!/bin/bash
# T313 阶段 3：B 臂（在 A2 识别层换口径上加回旧买点子句）——金狗集合 + 两个 36h 窗，三次回测严格串行。
#   用法（182，对拍工作树）：setsid nohup bash scripts/tmp-t313-stage3.sh <变体 a0|a2|b1|b3> <对拍包名> "<臂说明>" > logs/t313-stage3.out 2>&1 &
#   基底：集合 a890427c（主包 v105 现行判据）；w1 a086efe1、w2 6900e5f5（基线的两个 36h 窗，北京时间 12-05 11:19 ~ 12-06 23:19、12-06 23:19 ~ 12-08 11:19）
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$WT" || exit 1
V="$1"; PACK="$2"; DESC="$3"
[ -n "$V" ] && [ -n "$PACK" ] && [ -n "$DESC" ] || { echo "用法：tmp-t313-stage3.sh <变体> <对拍包名> "<臂说明>""; exit 1; }
mkdir -p logs
SUM="logs/t313-stage3-$V-summary.txt"
rm -f "$SUM"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }

run_one() { # <tag> <基底 expId> <实验名> <超时秒>
  local TAG="$1" BASE="$2" NAME="$3" TO="$4" OUT ID RC=0
  note "━━ $TAG 开始（基底 $BASE）"
  OUT=$(node scripts/clone-experiment.cjs --src "$BASE" --name "$NAME" --desc "$DESC" --pack "$PACK" 2>&1) || { echo "$OUT" | tail -5; note "FAIL $TAG 克隆"; return 1; }
  ID=$(echo "$OUT" | grep -a '^NEW_ID=' | tail -1 | cut -d= -f2)
  [ -n "$ID" ] || { echo "$OUT" | tail -5; note "FAIL $TAG 克隆无 NEW_ID"; return 1; }
  note "$TAG 实验=$ID 名称=$NAME 包=$PACK"
  bash scripts/tmp-t313-run-one.sh "$ID" "$PACK" "$TO" > "logs/t313-run-$V-$TAG.out" 2>&1 || RC=$?
  cat "logs/t313-done-$ID.txt" 2>/dev/null | tee -a "$SUM"
  note "$TAG 跑批器退出码=$RC"
  return $RC
}

node scripts/tmp-t313-patch-registry.cjs "$V" > "logs/t313-patch-$V.out" 2>&1 || { note "FAIL 注册表补丁 $V"; echo "STAGE3_DONE $V rc=1" >> "$SUM"; exit 1; }
# 对拍包：从「本工作树注册表」取判据全文写进 P20（两层同文）；同名同定义已存在 → SKIP，同名不同义 → 退出码 2 中止
node scripts/tmp-t313-pack.cjs "$PACK" "$DESC（对拍包，非生产）" 2>&1 | grep '^PACK_RESULT=' | tee -a "$SUM" || { note "FAIL 建包 $PACK"; echo "STAGE3_DONE $V rc=1" >> "$SUM"; exit 1; }
note "T313 阶段 3 开始 变体=$V 包=$PACK HEAD=$(git rev-parse --short HEAD)｜$DESC"
run_one coll a890427c-93bc-4e00-bdb3-217229427be7 "t313$(echo $V | tr a-z A-Z)-金狗68" 1800; RC=$?
run_one w1 a086efe1-00d4-403f-a5e6-0af0a9d7c2c8 "t313$(echo $V | tr a-z A-Z)-w1-36h-1205-1206" 3600 || RC=1
run_one w2 6900e5f5-25e4-4e98-b7f2-d5327207f7d6 "t313$(echo $V | tr a-z A-Z)-w2-36h-1206-1208" 3600 || RC=1
note "T313 阶段 3 结束 rc=$RC"
echo "STAGE3_DONE $V rc=$RC" >> "$SUM"
