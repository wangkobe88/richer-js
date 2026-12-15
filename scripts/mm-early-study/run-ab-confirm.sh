#!/bin/bash
# T319 续二 A/B 串行回测跑批器（182 隔离工作树 /home/ubuntu/richer-js-earlymm；注册表 + 做市类型清单带**未提交**的 A/B 补丁）。
# 轮次：v2 标签 = 第一轮（原始集成）；v3 标签起 = 第二轮（62fbe935 起：早买腿不占冷却 / 让位 / 前提离场撤回合）。
#   用法：setsid nohup bash scripts/mm-early-study/run-ab-confirm.sh <期望 HEAD 短 sha> <标签> <超时秒> base:<id> arm:<id> … \
#         > logs/mm-early-study/run-ab-confirm-<标签>.out 2>&1 &
#   每个实验带角色前缀：base = 同代码同树基线（主包 v122 钉包 + 实验级停用早买类型）；arm = 实验臂（对拍包 + 注册表缺省激活）；
#   done = 该窗基线已在上一批跑完（补跑某窗实验臂时只做预检配对，不重跑）
# 闸门（红线 15 的补丁工作树版：跑在什么代码上必须可指认）：
#   ① HEAD == 期望 sha ∧ 已跟踪改动**恰为**两处（point-type-router.js + market-maker-types.js = 本臂补丁，别无其它）
#   ② 补丁回读断言（patch-registry-confirm.cjs --check：版本串 <main 版本>-AB2（臂定义给）、类型在册且带 premise、判据/policy 逐字、做市清单）
#   ③ 树内机制在位：entry-premise 模块可加载、两引擎买成交点/持仓路径接线在源码里（引擎机制是已提交代码——跑在旧代码上
#      = 「待确认」永不被锁存 = 假「零效应」）；FP / SPT 版本；普通做市币激活、强势做市币不激活
#   ④ 等别的回测跑完再开（回测同一时间只跑一个；虚拟/实盘不拦）——占用= DB 状态 ∪ 进程级（主树以外的引擎进程），连续两次判空才放行
#   ⑤ 实验行配置预检（preflight-confirm.cjs：角色 / 包 / 机制启用 / 类型激活；同窗口成对 config 只差包与激活）
# 每个实验：跑到进程退出 → 日志须有「收益统计已写入」→ 完整性三条为 0 → 横幅含 PT168-AB2 → 按角色断言：
#   arm：对拍包名 + 「买入前提确认已启用」横幅 + 激活段含 mm_early_confirm + 专属腿停用清单不含 P27
#   base：主包 v122 钉包名 + 无「买入前提确认已启用」+ 未激活段含 mm_early_confirm
#   并留档 FA preFilter 的 age 区间与 preFilterSkipped（base/arm 须逐字相同，红线 14）。
set -uo pipefail
WT=/home/ubuntu/richer-js-earlymm
cd "$WT" || exit 1
EXPECT_HEAD="${1:-}"; TAG="${2:-}"; TIMEOUT_S="${3:-7200}"; shift 3
WAIT_MAX_S="${WAIT_MAX_S:-10800}"
[ -n "$EXPECT_HEAD" ] && [ -n "$TAG" ] && [ "$#" -ge 1 ] || { echo "用法见文件头"; exit 1; }
OUT_DIR=logs/mm-early-study
SUM="$OUT_DIR/run-ab-confirm-$TAG-summary.txt"
mkdir -p "$OUT_DIR"
rm -f "$SUM"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }
fail() { note "FAIL $*"; echo "SERIAL_DONE $TAG rc=1" >> "$SUM"; exit 1; }
AB_PACK='t319x2-mm-early-confirm-ab'
BASE_PACK='t316bt-main-v122-pt163'
PT_AB=$(node -e "console.log(require('./scripts/mm-early-study/ab-definition-confirm.cjs').POINT_TYPE_VERSION_AB)")   # 跟随臂定义（不写死版本号）

note "━━ 闸门① HEAD 与已跟踪改动"
[ "$(git rev-parse --short HEAD)" = "$EXPECT_HEAD" ] || fail "HEAD $(git rev-parse --short HEAD) ≠ 期望 $EXPECT_HEAD"
OTHER=$(git status --short | grep -v '^??' || true)
EXPECT_MOD=$' M src/market-analysis/market-maker-types.js\n M src/market-analysis/point-type-router.js'
[ "$OTHER" = "$EXPECT_MOD" ] || fail "已跟踪改动不是恰为本臂补丁两处: [$OTHER]"
note "━━ 闸门② 注册表补丁回读断言"
node scripts/mm-early-study/patch-registry-confirm.cjs --check || fail "注册表补丁回读断言不过"
note "━━ 闸门③ 树内机制与版本"
node - <<'NODE_EOF' || fail "树内机制 / 版本断言不过（见上一行 VERSION_CHECK 的各项）"
const fs = require('fs');
const R = require('./src/market-analysis/point-type-router.js');
const FP = require('./src/market-analysis/factor-pre-buy-check.js');
const S = require('./src/market-analysis/sell-point-type-router.js');
const D = require('./scripts/mm-early-study/ab-definition-confirm.cjs');
const EP = require('./src/trading-engine/core/entry-premise.js');
const BT = fs.readFileSync('./src/trading-engine/implementations/BacktestEngine.js', 'utf8');
const FM = fs.readFileSync('./src/trading-engine/implementations/FourMemeWssTradingEngine.js', 'utf8');
const AB = fs.readFileSync('./src/trading-engine/core/AbstractTradingEngine.js', 'utf8');
const reg = R.POINT_TYPES.find((t) => t.id === D.TYPE_ID);
const en = EP.resolveEnginePremise(R.POINT_TYPES, null, [{ pointType: D.TYPE_ID }]);
const count = (s, sub) => s.split(sub).length - 1;
const wiring = {
  fillOnce: count(BT, '_premiseArmAtFill(') === 1 && count(FM, '_premiseArmAtFill(') === 1,
  btPath: BT.includes("const _premiseVerdict = this._premiseEnabled ? this._premiseObserve(tick.token_address, factors, tickTs) : 'none';")
    && BT.includes("} else if (_premiseVerdict === 'holds') {"),
  fmPath: FM.includes('const _premiseVerdict = this._premiseObserve(tokenAddress, factors, Date.now());') && FM.includes("if (_premiseVerdict === 'holds') {"),
  btScan: BT.includes('await this._scanPremiseExit(tickTs);'),
  // 第二轮三则（不占冷却 / 让位 / 撤回合）+ 确认帧补门：两引擎各恰一处
  round2: [BT, FM].every((src) => count(src, 'this._premiseThrottleUnanchor(strategy, tokenAddress,') === 1
    && count(src, 'this._premiseLegYields(strategy.id, tokenAddress)') === 1
    && count(src, 'this._premiseConfirmGate(token,') === 1 && count(src, 'this._revertPremiseRound(token,') === 1),
  base: AB.includes('async _premiseConfirmGate(token, factors, nowMs) {') && AB.includes('this._buySignalThrottle.unanchor(tokenAddress, nowMs) === true')
    && AB.includes('this._tokenPool.removeLastCompletedPair(token.token, token.chain || \'bsc\', sellTimeMs);'),
};
const ok = R.POINT_TYPE_VERSION === D.POINT_TYPE_VERSION_AB && FP.FACTOR_PREBUY_VERSION === 'FP83' && S.SELL_POINT_TYPE_VERSION === 'SPT4'
  && R.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit').active === true
  && R.POINT_TYPES.find((t) => t.id === 'market_maker_rhythm_pit').active === false
  && R.POINT_TYPES.find((t) => t.id === 'high_hold_retail').active === false
  && !!reg && reg.active === true && reg.condition === D.CONDITION && JSON.stringify(reg.premise) === JSON.stringify(D.PREMISE)
  && en.enabled === true && Object.values(wiring).every((v) => v === true);
console.log('VERSION_CHECK PT=' + R.POINT_TYPE_VERSION + ' FP=' + FP.FACTOR_PREBUY_VERSION + ' SPT=' + S.SELL_POINT_TYPE_VERSION
  + ' armConditionLen=' + (reg ? reg.condition.length : -1) + ' premise=' + (reg ? JSON.stringify(reg.premise) : 'none')
  + ' enginePremiseEnabled=' + en.enabled + ' activeDefault=' + R.POINT_TYPES.filter((t) => t.active !== false).length
  + ' wiring=' + JSON.stringify(wiring));
process.exit(ok ? 0 : 3);
NODE_EOF
note "━━ 闸门④ 等别的回测跑完（同一时间只跑一个回测；最长等 ${WAIT_MAX_S}s）"
# ★占用判定取两源的并集：① DB 状态 running/initializing（tmp-check-running-backtest.cjs）；② 进程级——主树
#   /home/ubuntu/richer-js 以外的 `node main.js start-experiment` / `run-engine` 进程。只查 DB 有盲区：别的跑批器的
#   引擎进程起来后，实验状态会在 running/initializing 之外停留一阵（2026-12-15 实测：T318 续三 gd190 进程 01:32 起、
#   01:34 才回到 running——本脚本首版只查 DB，在盲区里放行 = 两个回测并发，已停掉重排）。判空须连续两次（间隔 20s）
#   都空才放行（防两个回测之间的换档间隙）。
busy() {
  local db os="" p cwd cmd
  db=$(node scripts/tmp-check-running-backtest.cjs 2>/dev/null | grep -av cmdline || true)
  for p in $(pgrep -f 'node .*(main\.js start-experiment|run-engine\.js)' 2>/dev/null); do
    [ -r "/proc/$p/cmdline" ] || continue
    cmd=$(tr "\0" " " < "/proc/$p/cmdline" 2>/dev/null)
    case "$cmd" in
      "node main.js start-experiment"*|"node src/run-engine.js"*) ;;
      *) continue ;;
    esac
    cwd=$(readlink "/proc/$p/cwd" 2>/dev/null) || continue
    case "$cwd" in /home/ubuntu/richer-js|"") continue ;; esac   # 主树=虚拟/实盘（不拦）；读不到 cwd 不算
    os="$os ${p}@${cwd##*/}"
  done
  echo "${db:+$db;}$os"
}
T0=$(date +%s); EMPTY=0
while :; do
  RUNNING=$(busy)
  if [ -z "$(echo "$RUNNING" | tr -d " ;")" ]; then
    EMPTY=$((EMPTY + 1))
    [ "$EMPTY" -ge 2 ] && break
    sleep 20
    continue
  fi
  EMPTY=0
  if [ $(( $(date +%s) - T0 )) -gt "$WAIT_MAX_S" ]; then fail "等待其它回测超时：$RUNNING"; fi
  note "  … 其它回测在跑：$(echo "$RUNNING" | tr "\n" ";")（已等 $(( $(date +%s) - T0 ))s）"
  sleep 60
done
note "闸门通过：HEAD=$(git rev-parse --short HEAD) + 本臂补丁两处（注册表 + 做市类型清单）"
note "━━ 闸门⑤ 八条实验行配置预检（角色 / 策略包 / 机制启用 / 类型激活 / 同窗口成对只差包与激活）"
node scripts/mm-early-study/preflight-confirm.cjs "$@" 2>&1 | grep -v "数据库客户端" | tee -a "$SUM" | tail -5
[ "${PIPESTATUS[0]}" = "0" ] || fail "实验行配置预检不过（见上）"

RC=0
for SPEC in "$@"; do
  ROLE="${SPEC%%:*}"; ID="${SPEC#*:}"
  case "$ROLE" in
    base|arm) ;;
    done) note "[$ROLE] $ID 已在上一批跑完（只做预检配对，不重跑——重跑已完成的行会让信号行翻倍）"; continue;;
    *) fail "角色前缀须为 base: / arm: / done:（实际 $SPEC）";;
  esac
  note "━━ [$ROLE] $ID 开始"
  node main.js start-experiment -e "$ID" --force > "$OUT_DIR/run-ab-confirm-$TAG-$ID.out" 2>&1 &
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
  TYPES=$(grep -a 'pointType 激活' "$LOG" | tail -1 | sed 's/^.*\] //' | cut -c1-560)
  PREFILTER=$(grep -a 'FA preFilter 已启用' "$LOG" | tail -1 | sed 's/^.*\] //' | cut -c1-200)
  PREMISE=$(grep -ac '买入前提确认已启用' "$LOG")
  ARMED=$(grep -ac '早买待确认' "$LOG"); CONFIRMED=$(grep -ac '前提已确认' "$LOG"); PEXIT=$(grep -ac '触发前提未确认离场' "$LOG"); YIELD=$(grep -ac '前提腿让位' "$LOG"); GEXIT=$(grep -ac '前提不成立' "$LOG"); CGOK=$(grep -ac '确认帧补门通过' "$LOG")
  SKIPPED=$(grep -a 'preFilterSkipped' "$LOG" | tail -1 | sed 's/^.*\] //' | grep -o 'preFilterSkipped[^ |]*' | head -1)
  { echo "EXP=$ID"; echo "ROLE=$ROLE"; echo "HEAD=$(git rev-parse --short HEAD)+AB_PATCH2"; echo "RC=$ERC"; echo "LOG=$LOG"; echo "ERROR=$E WRITE_FAIL=$W GATE_EXC=$G";
    echo "REPLAY=$REPLAY"; echo "STATS=$STATS"; echo "PACK=$PACKLINE"; echo "PT=$PTLINE"; echo "TYPES=$TYPES"; echo "PREFILTER=$PREFILTER";
    echo "PREMISE_BANNER=$PREMISE ARMED=$ARMED CONFIRMED=$CONFIRMED PREMISE_EXIT=$PEXIT YIELD=$YIELD GATE_EXIT=$GEXIT CONFIRM_GATE_OK=$CGOK"; echo "PREFILTER_SKIPPED=$SKIPPED"; } >> "$SUM"
  OK=1
  [ "$ERC" = "0" ] || { note "FAIL $ID 引擎退出码 $ERC（见 $OUT_DIR/run-ab-confirm-$TAG-$ID.out 尾部）"; OK=0; }
  { [ "$E" = "0" ] && [ "$W" = "0" ] && [ "$G" = "0" ]; } || { note "FAIL $ID 完整性三条不为 0：ERROR=$E 落库失败=$W 因子门异常=$G"; OK=0; }
  grep -aq '收益统计已写入' "$LOG" || { note "FAIL $ID 日志无「收益统计已写入」"; OK=0; }
  grep -aq "$PT_AB" "$LOG" || { note "FAIL $ID 横幅没有 $PT_AB"; OK=0; }
  ACTIVE_SEG=$(echo "$TYPES" | sed -n 's/.*| 激活 \([^|]*\) |.*/\1/p')
  INACTIVE_SEG=$(echo "$TYPES" | sed -n 's/.*| 未激活 \([^|]*\) |.*/\1/p')
  DISABLED_SEG=$(echo "$TYPES" | sed -n 's/.*| 专属腿停用 //p')
  if [ "$ROLE" = "arm" ]; then
    grep -aq "$AB_PACK" "$LOG" || { note "FAIL $ID 横幅没有对拍包 $AB_PACK"; OK=0; }
    [ "$PREMISE" = "1" ] || { note "FAIL $ID 没有恰好一条「买入前提确认已启用」横幅（实际 $PREMISE 条）——机制没启用 = 假零效应"; OK=0; }
    echo "$ACTIVE_SEG" | grep -q 'mm_early_confirm' || { note "FAIL $ID 激活段不含 mm_early_confirm：$TYPES"; OK=0; }
    echo "$DISABLED_SEG" | grep -q 'P27' && { note "FAIL $ID 专属腿 P27 被停用（早买腿未组装）"; OK=0; }
    grep -aq "$BASE_PACK" "$LOG" && { note "FAIL $ID 实验臂加载的是主包钉包而不是对拍包"; OK=0; }
  else
    grep -aq "$BASE_PACK" "$LOG" || { note "FAIL $ID 基线横幅没有主包钉包 $BASE_PACK"; OK=0; }
    [ "$PREMISE" = "0" ] || { note "FAIL $ID 基线不该启用买入前提确认（实际 $PREMISE 条）"; OK=0; }
    echo "$INACTIVE_SEG" | grep -q 'mm_early_confirm' || { note "FAIL $ID 未激活段不含 mm_early_confirm：$TYPES"; OK=0; }
    [ "$ARMED" = "0" ] || { note "FAIL $ID 基线不该出现「早买待确认」（实际 $ARMED 条）"; OK=0; }
    [ "$YIELD" = "0" ] || { note "FAIL $ID 基线不该出现「前提腿让位」（实际 $YIELD 条）"; OK=0; }
  fi
  [ "$OK" = "1" ] && note "[$ROLE] $ID 跑批完成（用时 $(( $(date +%s) - T0 ))s）｜$STATS｜早买待确认 $ARMED / 已确认 $CONFIRMED / 前提离场 $PEXIT / 确认帧门拒 $GEXIT / 补门通过 $CGOK / 让位 $YIELD" || RC=1
done
note "串行回测结束 rc=$RC"
echo "SERIAL_DONE $TAG rc=$RC" >> "$SUM"
exit $RC
