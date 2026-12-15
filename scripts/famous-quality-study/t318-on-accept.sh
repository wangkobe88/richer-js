#!/bin/bash
# T318「缺省开」激活验收（182 隔离工作树内；由 ssh 里 setsid nohup 调用）：
#   在缺省值改成 20 的提交上，用缺省配置（不带 unwoundReleasePct 键）把五个 PT163 基线各克隆一条重跑，
#   与当时显式设 20 的 A/B 实验臂（t318-su20-*，代码 1070f21f）逐票对——证明「推上去的缺省 = 测过的显式 20」。
#   每臂起跑走正式串行跑批器（闸门 / 完整性三条 / 横幅版本断言）；起跑前等别的回测跑完。
# 用法：cd <工作树> && setsid nohup bash scripts/famous-quality-study/t318-on-accept.sh <期望提交短sha> <期望注册表版本> <期望主包版本> > logs/t318-on-accept.out 2>&1 &
# 报告：node scripts/famous-quality-study/t318-ab-report.cjs --ctl <su20 臂 id> --arm <缺省臂 id> --old <关臂 id> --label <窗> …
set -uo pipefail
SHA="${1:?期望提交短 sha}"; EXPECT_PT="${2:?期望 PT}"; PACKV="${3:?期望主包版本}"; EXPECT_FP="FP83"
cd "$(dirname "$0")/../.." || exit 1
mkdir -p logs
PLAN=logs/t318-on-accept-plan.txt
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$PLAN"; }
fail() { note "T318_ON_ACCEPT_FAIL $*"; exit 1; }
note "━━ T318 缺省开激活验收开始（期望提交 $SHA / $EXPECT_PT / $EXPECT_FP / 主包 $PACKV）"

note "━━ 闸门① HEAD 前缀 + 已跟踪文件干净"
H=$(git rev-parse --short HEAD)
case "$H" in "$SHA"*) ;; *) fail "HEAD=$H 不是 $SHA";; esac
OTHER=$(git status --short | grep -v '^??' || true)
[ -z "$OTHER" ] || fail "工作树有已跟踪文件改动: $OTHER"
note "━━ 闸门② 树内断言：缺省 unwoundReleasePct = 20（显式 0 = 0）、FA 键在、主包引用在"
node -e "
const L=require('./src/trading-engine/core/factor-sell-filter.js');
const FA=require('./src/services/FourMemeFactorAggregator.js');
const d=L.normalizeFactorSellFilterConfig({enabled:true}), o=L.normalizeFactorSellFilterConfig({enabled:true,smartHold:{unwoundReleasePct:0}});
const keys=new FA({}).getFactorKeys();
const ok=!d.error&&d.normalized.smartHold.unwoundReleasePct===20&&!o.error&&o.normalized.smartHold.unwoundReleasePct===0&&keys.has('smartBigPosRemainPct')&&keys.has('smartBigPosWallets');
console.log('VERSION_CHECK HEAD='+process.argv[1]+' defaultUnwound='+(d.normalized&&d.normalized.smartHold.unwoundReleasePct)+' explicit0='+(o.normalized&&o.normalized.smartHold.unwoundReleasePct)+' FAKeys='+keys.size);
process.exit(ok?0:3);
" "$(git rev-parse --short HEAD)" || fail "缺省值 / FA 键断言不过"
note "闸门通过 HEAD=$(git rev-parse --short HEAD)"

declare -A BASE=(
  [w1]=e3dd7b72-4cd0-4508-b592-f2214748d241
  [w2]=09bac035-00d3-4822-83fb-637823d8d423
  [w3]=2f53059e-4508-45d8-854f-6973248a597d
  [w4]=0d9ae38a-6df7-47a4-901d-c57ae4255ce0
  [gd190]=180dc898-6697-4d9e-b4b7-d64c57b1f249
)
wait_idle() {
  local n=0 running
  while :; do
    running=$(node scripts/tmp-check-running-backtest.cjs 2>/dev/null || true)
    [ -z "$running" ] && return 0
    n=$((n+1)); [ $((n % 10)) -eq 1 ] && note "…等别的回测跑完（$running）"
    sleep 30
  done
}
for W in w1 w2 w3 w4 gd190; do
  NAME="t318on-def-$W"
  if grep -aq " $NAME [0-9a-f-]* 完成$" "$PLAN" 2>/dev/null && grep -aq "^ROW $W $NAME " "$PLAN"; then note "━━ $NAME 已完成，跳过"; continue; fi
  wait_idle
  ID=$(grep -a "^ROW $W $NAME " "$PLAN" 2>/dev/null | tail -1 | awk '{print $3}')
  if [ -z "$ID" ]; then
    OUT=$(node scripts/clone-experiment.cjs --src "${BASE[$W]}" --name "$NAME" --desc "T318 缺省开激活验收：缺省配置（不带 unwoundReleasePct 键）｜基底 ${BASE[$W]:0:8}" 2>&1) || { echo "$OUT"; fail "克隆 $NAME 失败"; }
    ID=$(echo "$OUT" | grep -a '^NEW_ID=' | tail -1 | cut -d= -f2)
    [ -n "$ID" ] || { echo "$OUT"; fail "克隆 $NAME 没拿到 NEW_ID"; }
    echo "ROW $W $NAME $ID" >> "$PLAN"
  else
    note "━━ $NAME 沿用已建行 $ID（续跑）"
  fi
  note "━━ $NAME $ID 起跑"
  EXPECT_FP="$EXPECT_FP" bash scripts/tmp-run-backtests-serial.sh "$SHA" "t318on-def-$W" 5400 "$EXPECT_PT" "$PACKV" "$ID" >> "$PLAN" 2>&1 || fail "$NAME ($ID) 跑批失败，见 logs/run-serial-t318on-def-$W-summary.txt"
  note "$NAME $ID 完成"
done
note "T318_ON_ACCEPT_DONE"
