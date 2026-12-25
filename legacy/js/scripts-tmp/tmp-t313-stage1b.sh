#!/bin/bash
# T313 阶段 1 续跑：用 tmp-t313-stage1.sh 已建好的实验行（不重复克隆），逐臂把注册表补丁换到位后跑。
# 用法（182，对拍工作树）：setsid nohup bash scripts/tmp-t313-stage1b.sh > logs/t313-stage1b.out 2>&1 &
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$WT" || exit 1
mkdir -p logs
SUM="logs/t313-stage1-summary.txt"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }
run_existing() { # <变体> <expId> <包名>
  local V="$1" ID="$2" PACK="$3" RC=0
  note "━━ 臂 $V 续跑 实验=$ID"
  node scripts/tmp-t313-patch-registry.cjs "$V" > "logs/t313-patch-$V.out" 2>&1 || { note "FAIL $V 注册表补丁"; return 1; }
  bash scripts/tmp-t313-run-one.sh "$ID" "$PACK" 1800 > "logs/t313-run-$V.out" 2>&1 || RC=$?
  cat "logs/t313-done-$ID.txt" 2>/dev/null | tee -a "$SUM"
  note "$V 跑批器退出码=$RC"
  return $RC
}
note "T313 阶段 1 续跑开始 HEAD=$(git rev-parse --short HEAD)"
run_existing a0 1d994164-a034-4e01-9ac8-d41ff2e80d6a t313-a0-mm-nodensity; R0=$?
run_existing a2 5ca952eb-eae5-40a9-9e18-79343d87b71e t313-a2-mm-swap; R2=$?
note "T313 阶段 1 结束 rc_a0=$R0 rc_a2=$R2"
echo "STAGE1_DONE rc_a0=$R0 rc_a2=$R2" >> "$SUM"
