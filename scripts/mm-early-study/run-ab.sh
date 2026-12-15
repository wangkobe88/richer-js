#!/bin/bash
# T319 A/B 串行回测跑批器（182 隔离工作树 /home/ubuntu/richer-js-earlymm；注册表带**未提交**的 A/B 补丁）。
#   用法：setsid nohup bash scripts/mm-early-study/run-ab.sh <期望 HEAD 短 sha> <标签> <超时秒> <实验id> [<实验id> …] \
#         > logs/mm-early-study/run-ab-<标签>.out 2>&1 &
# 闸门（红线 15 的补丁工作树版：跑在什么代码上必须可指认）：
#   ① HEAD == 期望 sha ∧ 已跟踪改动**恰为** src/market-analysis/point-type-router.js 一处（=本臂补丁，别无其它）
#   ② 补丁回读断言（patch-registry-ab.cjs --check：版本串 PT168-AB、试验臂 inactive、判据逐字、现行激活表不变）
#   ③ 树内版本：FP / SPT 打印并断言；普通做市币激活、强势做市币不激活
#   ④ 等别的回测跑完再开（回测同一时间只跑一个；虚拟/实盘不拦）
# 每个实验：跑到进程退出 → 日志须有「收益统计已写入」→ 完整性三条为 0 → 横幅含 PT168-AB 与对拍包名 →
#   激活行含试验臂类型、专属腿停用清单不含 P28 → 留档 FA preFilter 的 age 区间（须与基线逐字相同，红线 14）。
set -uo pipefail
WT=/home/ubuntu/richer-js-earlymm
cd "$WT" || exit 1
EXPECT_HEAD="${1:-}"; TAG="${2:-}"; TIMEOUT_S="${3:-7200}"; shift 3
WAIT_MAX_S="${WAIT_MAX_S:-10800}"
[ -n "$EXPECT_HEAD" ] && [ -n "$TAG" ] && [ "$#" -ge 1 ] || { echo "用法见文件头"; exit 1; }
OUT_DIR=logs/mm-early-study
SUM="$OUT_DIR/run-ab-$TAG-summary.txt"
rm -f "$SUM"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }
fail() { note "FAIL $*"; echo "SERIAL_DONE $TAG rc=1" >> "$SUM"; exit 1; }

note "━━ 闸门① HEAD 与已跟踪改动"
[ "$(git rev-parse --short HEAD)" = "$EXPECT_HEAD" ] || fail "HEAD $(git rev-parse --short HEAD) ≠ 期望 $EXPECT_HEAD"
OTHER=$(git status --short | grep -v '^??' || true)
[ "$OTHER" = " M src/market-analysis/point-type-router.js" ] || fail "已跟踪改动不是恰为本臂补丁一处: [$OTHER]"
note "━━ 闸门② 注册表补丁回读断言"
node scripts/mm-early-study/patch-registry-ab.cjs --check || fail "注册表补丁回读断言不过"
note "━━ 闸门③ 树内版本"
node -e "
const R=require('./src/market-analysis/point-type-router.js');
const FP=require('./src/market-analysis/factor-pre-buy-check.js');
const S=require('./src/market-analysis/sell-point-type-router.js');
const D=require('./scripts/mm-early-study/ab-definition.cjs');
const reg=R.POINT_TYPES.find(t=>t.id===D.TYPE_ID);
const ok=R.POINT_TYPE_VERSION===D.POINT_TYPE_VERSION_AB&&FP.FACTOR_PREBUY_VERSION==='FP83'&&S.SELL_POINT_TYPE_VERSION==='SPT4'
  &&R.POINT_TYPES.find(t=>t.id==='market_maker_regular_pit').active===true
  &&R.POINT_TYPES.find(t=>t.id==='market_maker_rhythm_pit').active===false
  &&R.POINT_TYPES.find(t=>t.id==='high_hold_retail').active===false
  &&!!reg&&reg.condition===D.CONDITION;
console.log('VERSION_CHECK PT='+R.POINT_TYPE_VERSION+' FP='+FP.FACTOR_PREBUY_VERSION+' SPT='+S.SELL_POINT_TYPE_VERSION
  +' armConditionLen='+(reg?reg.condition.length:-1)+' activeDefault='+R.POINT_TYPES.filter(t=>t.active!==false).length);
process.exit(ok?0:3);
" || fail "树内版本断言不过"
note "━━ 闸门④ 等别的回测跑完（同一时间只跑一个回测；最长等 ${WAIT_MAX_S}s）"
T0=$(date +%s)
while :; do
  RUNNING=$(node scripts/tmp-check-running-backtest.cjs 2>/dev/null || true)
  [ -z "$RUNNING" ] && break
  if [ $(( $(date +%s) - T0 )) -gt "$WAIT_MAX_S" ]; then fail "等待其它回测超时：$RUNNING"; fi
  note "  … 其它回测在跑：$(echo "$RUNNING" | tr '\n' ';')（已等 $(( $(date +%s) - T0 ))s）"
  sleep 60
done
note "闸门通过：HEAD=$(git rev-parse --short HEAD) + 本臂注册表补丁"

RC=0
for ID in "$@"; do
  note "━━ $ID 开始"
  node main.js start-experiment -e "$ID" --force > "$OUT_DIR/run-ab-$TAG-$ID.out" 2>&1 &
  PID=$!; T0=$(date +%s)
  while kill -0 "$PID" 2>/dev/null; do
    if [ $(( $(date +%s) - T0 )) -gt "$TIMEOUT_S" ]; then kill "$PID" 2>/dev/null; fail "$ID 超时 ${TIMEOUT_S}s，已 kill"; fi
    sleep 5
  done
  wait "$PID"; ERC=$?
  LOG=$(ls -t logs/experiment-${ID}-*.log 2>/dev/null | head -1)
  [ -n "$LOG" ] || { note "FAIL $ID 找不到日志"; RC=1; continue; }
  E=$(grep -ac '\[ERROR\]' "$LOG"); W=$(grep -ac '落库失败' "$LOG"); G=$(grep -ac '因子门异常' "$LOG")
  STATS=$(grep -a '收益统计已写入' "$LOG" | tail -1 | sed 's/.*📊 //')
  REPLAY=$(grep -a '回放完成' "$LOG" | tail -1 | sed 's/.*✅ //')
  PACKLINE=$(grep -a '策略包解析' "$LOG" | tail -1 | sed 's/^.*\] //' | cut -c1-240)
  PTLINE=$(grep -a 'pointType 模块启用' "$LOG" | tail -1 | sed 's/^.*\] //' | cut -c1-120)
  TYPES=$(grep -a 'pointType 激活' "$LOG" | tail -1 | sed 's/^.*\] //' | cut -c1-420)
  PREFILTER=$(grep -a 'FA preFilter 已启用' "$LOG" | tail -1 | sed 's/^.*\] //' | cut -c1-200)
  { echo "EXP=$ID"; echo "HEAD=$(git rev-parse --short HEAD)+AB_PATCH"; echo "RC=$ERC"; echo "LOG=$LOG"; echo "ERROR=$E WRITE_FAIL=$W GATE_EXC=$G";
    echo "REPLAY=$REPLAY"; echo "STATS=$STATS"; echo "PACK=$PACKLINE"; echo "PT=$PTLINE"; echo "TYPES=$TYPES"; echo "PREFILTER=$PREFILTER"; } >> "$SUM"
  OK=1
  [ "$ERC" = "0" ] || { note "FAIL $ID 引擎退出码 $ERC（见 $OUT_DIR/run-ab-$TAG-$ID.out 尾部）"; OK=0; }
  { [ "$E" = "0" ] && [ "$W" = "0" ] && [ "$G" = "0" ]; } || { note "FAIL $ID 完整性三条不为 0：ERROR=$E 落库失败=$W 因子门异常=$G"; OK=0; }
  grep -aq '收益统计已写入' "$LOG" || { note "FAIL $ID 日志无「收益统计已写入」"; OK=0; }
  grep -aq 't319-early-mm-famous-ab' "$LOG" || { note "FAIL $ID 横幅没有对拍包 t319-early-mm-famous-ab"; OK=0; }
  grep -aq 'PT168-AB' "$LOG" || { note "FAIL $ID 横幅没有 PT168-AB"; OK=0; }
  echo "$TYPES" | grep -q 'mm_early_famous_entry' || { note "FAIL $ID 激活行不含试验臂类型 mm_early_famous_entry"; OK=0; }
  echo "$TYPES" | grep -q '专属腿停用.*P28' && { note "FAIL $ID 专属腿 P28 被停用（试验臂未组装）"; OK=0; }
  [ "$OK" = "1" ] && note "$ID 跑批完成（用时 $(( $(date +%s) - T0 ))s）｜$STATS" || RC=1
done
note "串行回测结束 rc=$RC"
echo "SERIAL_DONE $TAG rc=$RC" >> "$SUM"
exit $RC
