#!/bin/bash
# T313 续十六 对拍：买入尘线 minBuyTickBnb=0.09（2026-12-10 用户「可以把买入中的小额给过滤掉（例如过滤 0.09 以下的交易），理论上结果会更加 solid，你可以试试」）
#   两臂 × 三窗严格串行。对照 = 新三窗基线克隆 + --sell-policy famousHold 关（买侧测试纪律：两臂同带）；
#   实验 = 同上 + fourmemeWs / flapWs 的 minBuyTickBnb=0.09。两臂只差这一段配置、同一提交。
# 用法（182，对拍工作树 /home/ubuntu/richer-js-t313a，须先 checkout 到含买入尘线的提交）：
#   setsid nohup bash scripts/tmp-t313x16-ab.sh <须等于 HEAD 的提交短 sha> <标签> > logs/t313x16-ab-<标签>.out 2>&1 &
# 闸门（红线 15）：HEAD == 指定提交 ∧ 已跟踪文件干净 ∧ 树内买入尘线在场（三个 collector + 回测门）∧ 尘门单测全绿 ∧ 树内无引擎进程。
# 建行可重入：按名字查已有行（tmp-t313x16-find.cjs），上一次建到一半的行直接复用、不重复建；建行后逐窗核对（tmp-t313x16-verify.cjs），任一不过即中止不启动；
# 跑批走 tmp-run-backtests-serial.sh（版本横幅 + 完整性三条）。
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$WT" || exit 1
SHA="${1:-}"; TAG="${2:-}"
[ -n "$SHA" ] && [ -n "$TAG" ] || { echo "用法：tmp-t313x16-ab.sh <须等于 HEAD 的提交短 sha> <标签>"; exit 1; }
mkdir -p logs
SUM="logs/t313x16-$TAG-summary.txt"; rm -f "$SUM"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }
fail() { note "FAIL $*"; echo "T313X16_DONE $TAG rc=1" >> "$SUM"; exit 1; }

note "━━ 闸门① HEAD == $SHA；已跟踪文件干净"
[ -z "$(git status --short | grep -v '^??')" ] || fail "工作树有已跟踪文件改动：$(git status --short | grep -v '^??' | head -5)"
[ "$(git rev-parse HEAD | cut -c1-${#SHA})" = "$SHA" ] || fail "HEAD $(git rev-parse HEAD) ≠ $SHA"（按前缀比：git --short 的位数随仓库对象而变）
note "━━ 闸门② 树内买入尘线在场 + 尘门单测全绿"
for f in src/collectors/fourmeme-ankr-ws-collector.js src/collectors/flap-ankr-ws-collector.js src/collectors/gang-ankr-ws-collector.js; do
  [ "$(grep -c '_isSmallBuy(decoded)) return null;' "$f")" = "2" ] || fail "$f 的买入尘线判式不是两处"
done
grep -q 'const smallBuy = this._minBuyTickBnb != null' src/trading-engine/implementations/BacktestEngine.js || fail "回测尘 tick 门里没有买入尘线"
node test/_test_backtest_dust_tick_gate.cjs > "logs/t313x16-$TAG-selftest.out" 2>&1 || { tail -5 "logs/t313x16-$TAG-selftest.out"; fail "尘门单测红灯"; }
grep -a '回测尘 tick 门单测' "logs/t313x16-$TAG-selftest.out" | tail -1 | tee -a "$SUM"
note "━━ 闸门③ 树内无引擎进程"
for p in $(pgrep -f "node .*main.js start-experiment|node .*run-engine.js" || true); do
  CWD=$(readlink "/proc/$p/cwd" 2>/dev/null || true)
  case "$CWD" in "$WT"*) fail "对拍工作树里有别的引擎进程 pid=$p";; esac
done
POLICY='{"*":{"famousHold":"skip"}}'
NOTE="T313 续十六：买入尘线 minBuyTickBnb=0.09 的单变量对拍（同一提交，两臂同带 famousHold 关）"
CTRL_IDS=(); B09_IDS=()
clone() { # <src> <name> <desc> → stdout 只输出 NEW_ID（调用方捕获）；诊断行走 stderr
  local OUT; OUT=$(node scripts/clone-experiment.cjs --src "$1" --name "$2" --desc "$3" --sell-policy "$POLICY" 2>&1) || { echo "$OUT" | grep -av "ExperimentalWarning\|trace-warnings\|^(Use " | tail -6 | cut -c1-240 >&2; return 1; }
  echo "$OUT" | grep -a "NEW_ID=\|policy 覆盖\|⚠" | grep -av ExperimentalWarning | cut -c1-200 | head -4 >&2
  echo "$OUT" | grep -a '^NEW_ID=' | tail -1 | cut -d= -f2
}
find_row() { # <实验名> → ROW=<id>|status|mode|key=Y/N 或 ROW=NONE；查不到输出（库故障）即失败
  local R; R=$(node scripts/tmp-t313x16-find.cjs "$1" 2>/dev/null | grep -a '^ROW=' | tail -1)
  [ -n "$R" ] || fail "按名字查实验行失败：$1"
  echo "$R"
}
ensure() { # <名> <基底id> <描述> → stdout 只输出实验 id；已有同名行就复用（上一次建到一半的），没有才克隆
  local NAME="$1" SRC_ID="$2" DESC="$3" ROW ID
  ROW=$(find_row "$NAME"); echo "  已有行 $NAME → $ROW" >&2
  if [ "$ROW" = "ROW=NONE" ]; then ID=$(clone "$SRC_ID" "$NAME" "$DESC" 2>> "$SUM") || return 1; else ID=${ROW#ROW=}; ID=${ID%%|*}; fi
  [ -n "$ID" ] || return 1
  echo "$ID"
}
stage() { # <基底id> <窗标签>
  local SRC_ID="$1" W="$2" C B ROW
  note "━━ 建行 $W：对照臂（克隆 $SRC_ID + famousHold 关；已有同名行则复用）"
  C=$(ensure "t313x16-$TAG-ctrl-$W" "$SRC_ID" "$NOTE｜对照臂：不配买入尘线｜窗口 $W") || fail "$W 对照臂建行失败"
  note "━━ 建行 $W：实验臂（同上 + minBuyTickBnb=0.09）"
  B=$(ensure "t313x16-$TAG-b09-$W" "$SRC_ID" "$NOTE｜实验臂：买入且 < 0.09 B 的 tick 不进因子｜窗口 $W") || fail "$W 实验臂建行失败"
  ROW=$(find_row "t313x16-$TAG-b09-$W")
  case "$ROW" in
    *"|key=Y") note "实验臂 $B 已带 minBuyTickBnb（复用），不再写" ;;
    *) node scripts/tmp-set-ws-key.cjs "$B" minBuyTickBnb 0.09 "t313x16-$TAG-b09-$W" "$NOTE｜实验臂：买入且 < 0.09 B 的 tick 不进因子（卖出不受影响）｜窗口 $W" 2>&1 | grep -a "SET_WS_KEY_OK\|ABORT\|FATAL" | cut -c1-240 | tee -a "$SUM"
       grep -qa "SET_WS_KEY_OK $B" "$SUM" || fail "$W 实验臂写 minBuyTickBnb 失败" ;;
  esac
  node scripts/tmp-set-ws-key.cjs "$B" minBuyTickBnb 0.09 x x > /dev/null 2>&1 && fail "叠写防线没拦住（同一键第二次写应当 ABORT）"
  node scripts/tmp-t313x16-verify.cjs "$C" "$B" "$SRC_ID" 2>&1 | grep -a "VERIFY_OK\|VERIFY_FAIL\|FATAL" | cut -c1-260 | tee -a "$SUM"
  node scripts/tmp-t313x16-verify.cjs "$C" "$B" "$SRC_ID" > /dev/null 2>&1 || fail "$W 建行核对不过"
  CTRL_IDS+=("$C"); B09_IDS+=("$B")
  note "$W 建行完成 ctrl=$C b09=$B"
}
stage e151b162-f376-4324-af52-a71047bb038f 金狗68 || exit 1
stage 6d8ca970-8751-42c5-a8ed-e9fea9dc9e54 w1 || exit 1
stage 16e26b91-ba3e-4d8a-91ad-cb46afe9ddd1 w2 || exit 1
note "建行汇总：CTRL=${CTRL_IDS[*]}｜B09=${B09_IDS[*]}"
echo "T313X16_IDS ctrl=${CTRL_IDS[*]} b09=${B09_IDS[*]}" >> "$SUM"
note "━━ 串行跑批（对照 / 实验交替；每臂横幅须含 PT145 与主包 v112；完整性三条为 0）"
bash scripts/tmp-run-backtests-serial.sh "$SHA" "t313x16-$TAG" 2400 PT145 v112 "${CTRL_IDS[0]}" "${B09_IDS[0]}" "${CTRL_IDS[1]}" "${B09_IDS[1]}" "${CTRL_IDS[2]}" "${B09_IDS[2]}"
RC=$?
cp "logs/run-serial-t313x16-$TAG-summary.txt" "logs/t313x16-$TAG-run.txt" 2>/dev/null || true
if [ "$RC" = "0" ]; then
  node scripts/tmp-round-pnl.cjs "${CTRL_IDS[0]}" "${B09_IDS[0]}" "${CTRL_IDS[1]}" "${B09_IDS[1]}" "${CTRL_IDS[2]}" "${B09_IDS[2]}" --by-type > "logs/t313x16-$TAG-bytype.txt" 2>&1
  node scripts/tmp-noconv-tokens.cjs "${CTRL_IDS[0]}" "${B09_IDS[0]}" "${CTRL_IDS[1]}" "${B09_IDS[1]}" "${CTRL_IDS[2]}" "${B09_IDS[2]}" > "logs/t313x16-$TAG-tokens.txt" 2>&1
  note "分类型表 logs/t313x16-$TAG-bytype.txt｜逐票 logs/t313x16-$TAG-tokens.txt（TOKENS_RESULT 行数 $(grep -ac 'TOKENS_RESULT=' "logs/t313x16-$TAG-tokens.txt")）"
fi
note "对拍结束 rc=$RC"
echo "T313X16_DONE $TAG rc=$RC" >> "$SUM"
exit $RC
