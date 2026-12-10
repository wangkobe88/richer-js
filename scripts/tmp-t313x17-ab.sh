#!/bin/bash
# T313 续十七 对拍：做市买点帧门·同块成对买入占比过高臂 mm_pure_pair_share（FA 键 bundle2WalletBnbSharePct>=92；
#   2026-12-10 用户「同块 ≥2 钱包一起买的占累计买额 ≥92% 这个策略，回测了吗？」）
#   ★两臂只差代码提交——配置与新三窗基线逐键相同：对照 = 基底提交（臂不在库里）；实验 = 基底提交 + 臂补丁（git am，只落在 182 本地，不进 main）。
#   ★带 famous 卖出冻结（缺省口径）——2026-12-10 用户「效果上不支持关闭，可以再开启」。
# 用法（182 对拍工作树 /home/ubuntu/richer-js-t313a，HEAD = 基底提交、已跟踪文件干净、补丁文件放在工作树之外）：
#   setsid nohup bash scripts/tmp-t313x17-ab.sh <基底提交全 sha> <补丁文件（git format-patch）> <标签> > logs/t313x17-ab-<标签>.out 2>&1 &
# 闸门 A（对照跑之前）：HEAD == 基底提交 ∧ 已跟踪文件干净 ∧ 树内 PT145 / FP75 ∧ 普通做市币激活清单 = 四条臂（没有本臂）
# 建行：三窗各两条（对照 / 实验）= 基底的普通克隆；逐条核对配置与基底逐键相同（tmp-ab-rows-verify.cjs）；可重入（按名字复用已建的行）
# 跑批：tmp-run-backtests-serial.sh（EXPECT_FP 闸门 + 引擎横幅须含期望 PT 与主包 v112 + 完整性三条）
# 闸门 B（实验跑之前）：git am 之后 HEAD = 补丁提交 ∧ 树内 PT146 / FP76 ∧ 普通做市币激活清单 = 四条臂 + 本臂（末位）∧ 激活面恰一类
# 收尾：补丁提交打本地标签 ab/t313x17-c92-<标签> 后工作树切回基底提交；输出分类型表与逐票取数。
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$WT" || exit 1
mkdir -p logs
SHA="${1:-}"; PATCH="${2:-}"; TAG="${3:-}"
[ -n "$SHA" ] && [ -n "$PATCH" ] && [ -n "$TAG" ] && [ -f "$PATCH" ] || { echo "用法：tmp-t313x17-ab.sh <基底提交全 sha> <补丁文件> <标签>"; exit 1; }
SUM="logs/t313x17-$TAG-summary.txt"; rm -f "$SUM"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }
fail() { note "FAIL $*"; echo "T313X17_DONE $TAG rc=1" >> "$SUM"; exit 1; }
ARM=mm_pure_pair_share
MM4="mm_heavy_sell_pressure,mm_notorious_holder,mm_giant_buy_block,mm_big_buyer_dumping"
# 树内读数：PT / FP / 普通做市币激活清单 / 激活本臂的类型
# ⚠探针输出是「PROBE PT=…」（PROBE 后有空格）——取行按 '^PROBE PT='；首版按 '^PROBE=' 取行恒空、闸门 A 误判不过
probe() { node -e "
const R=require('./src/market-analysis/point-type-router.js');const FP=require('./src/market-analysis/factor-pre-buy-check.js');
const mm=R.POINT_TYPES.find(t=>t.id==='market_maker_regular_pit');
const on=R.POINT_TYPES.filter(t=>((t.policy||{}).factorCheckArmActivate||[]).includes('$ARM')).map(t=>t.id);
console.log('PROBE PT='+R.POINT_TYPE_VERSION+' FP='+FP.FACTOR_PREBUY_VERSION+' ARMS='+(mm.policy.factorCheckArmActivate||[]).join(',')+' ON='+on.join(',')+' HASARM='+FP.ACTIVATION_ONLY_ARM_CODES.has('$ARM'));
" 2>/dev/null | grep -a '^PROBE PT=' | tail -1; }

note "━━ 闸门 A：HEAD == 基底提交；已跟踪文件干净；树内 PT145 / FP75、普通做市币激活清单 = 四条臂（没有本臂）"
[ -z "$(git status --short | grep -v '^??')" ] || fail "工作树有已跟踪文件改动：$(git status --short | grep -v '^??' | head -5)"
[ "$(git rev-parse HEAD)" = "$SHA" ] || fail "HEAD $(git rev-parse HEAD) ≠ 基底 $SHA"
P=$(probe); echo "$P" | tee -a "$SUM"
echo "$P" | grep -q "PT=PT145 FP=FP75 ARMS=$MM4 ON= HASARM=false" || fail "基底提交的树内读数不对（期望 PT145 / FP75 / 四条臂 / 没有本臂）"
node test/_test_mm_regular_type.cjs > "logs/t313x17-$TAG-base-selftest.out" 2>&1 || { tail -5 "logs/t313x17-$TAG-base-selftest.out"; fail "基底提交上做市类型单测红灯"; }
note "基底提交上 _test_mm_regular_type 全绿"
for p in $(pgrep -f "node .*main.js start-experiment|node .*run-engine.js" || true); do
  CWD=$(readlink "/proc/$p/cwd" 2>/dev/null || true)
  case "$CWD" in "$WT"*) fail "对拍工作树里有别的引擎进程 pid=$p";; esac
done

find_row() { local R; R=$(node scripts/tmp-ab-rows-verify.cjs --find "$1" 2>/dev/null | grep -a '^ROW=' | tail -1); [ -n "$R" ] || fail "按名字查实验行失败：$1"; echo "$R"; }
clone() { # <src> <name> → stdout 只输出 NEW_ID
  local OUT; OUT=$(node scripts/clone-experiment.cjs --src "$1" --name "$2" --desc "$3" 2>&1) || { echo "$OUT" | grep -av "ExperimentalWarning\|trace-warnings\|^(Use " | tail -6 >&2; return 1; }
  echo "$OUT" | grep -a '^NEW_ID=' | tail -1 | cut -d= -f2
}
ensure() { # <名> <基底id> → stdout 只输出实验 id；已有同名行就复用
  local NAME="$1" SRC_ID="$2" ROW ID
  ROW=$(find_row "$NAME")
  if [ "$ROW" = "ROW=NONE" ]; then ID=$(clone "$SRC_ID" "$NAME" "$NOTE｜窗口 $3") || return 1; [ -n "$ID" ] || return 1; else ID=${ROW#ROW=}; ID=${ID%%|*}; fi
  echo "$ID"
}
NOTE="T313 续十七：做市买点帧门·同块成对买入占比过高臂（bundle2WalletBnbSharePct>=92）的两臂对拍——两臂配置与新三窗基线逐键相同、只差代码提交（实验臂=基底+臂补丁）；带 famous 卖出冻结（缺省口径）"
CTRL_IDS=(); C92_IDS=()
stage() { # <基底id> <窗标签>
  local SRC_ID="$1" W="$2" C B
  note "━━ 建行 $W（普通克隆，配置=基底；已有同名行则复用）"
  C=$(ensure "t313x17-$TAG-ctrl-$W" "$SRC_ID" "$W" 2>> "$SUM") || fail "$W 对照臂建行失败"
  B=$(ensure "t313x17-$TAG-c92-$W" "$SRC_ID" "$W" 2>> "$SUM") || fail "$W 实验臂建行失败"
  node scripts/tmp-ab-rows-verify.cjs "$C" "$SRC_ID" 2>&1 | grep -a "VERIFY_OK\|VERIFY_FAIL\|FATAL" | cut -c1-260 | tee -a "$SUM"
  node scripts/tmp-ab-rows-verify.cjs "$B" "$SRC_ID" 2>&1 | grep -a "VERIFY_OK\|VERIFY_FAIL\|FATAL" | cut -c1-260 | tee -a "$SUM"
  node scripts/tmp-ab-rows-verify.cjs "$C" "$SRC_ID" > /dev/null 2>&1 && node scripts/tmp-ab-rows-verify.cjs "$B" "$SRC_ID" > /dev/null 2>&1 || fail "$W 建行核对不过"
  CTRL_IDS+=("$C"); C92_IDS+=("$B")
  note "$W 建行完成 ctrl=$C c92=$B"
}
stage e151b162-f376-4324-af52-a71047bb038f 金狗68 || exit 1
stage 6d8ca970-8751-42c5-a8ed-e9fea9dc9e54 w1 || exit 1
stage 16e26b91-ba3e-4d8a-91ad-cb46afe9ddd1 w2 || exit 1
note "建行汇总：CTRL=${CTRL_IDS[*]}｜C92=${C92_IDS[*]}"
echo "T313X17_IDS ctrl=${CTRL_IDS[*]} c92=${C92_IDS[*]}" >> "$SUM"

note "━━ 对照臂三窗串行跑批（HEAD=基底提交；横幅须含 PT145 与主包 v112）"
EXPECT_FP=FP75 bash scripts/tmp-run-backtests-serial.sh "$SHA" "t313x17-$TAG-ctrl" 2400 PT145 v112 "${CTRL_IDS[0]}" "${CTRL_IDS[1]}" "${CTRL_IDS[2]}"
RC_CTRL=$?
cp "logs/run-serial-t313x17-$TAG-ctrl-summary.txt" "logs/t313x17-$TAG-ctrl-run.txt" 2>/dev/null || true
[ "$RC_CTRL" = "0" ] || fail "对照臂跑批失败（见 logs/t313x17-$TAG-ctrl-run.txt）"

note "━━ 实验臂：git am 臂补丁（只落 182 本地）"
git am --3way "$PATCH" > "logs/t313x17-$TAG-am.txt" 2>&1 || { git am --abort 2>/dev/null; tail -5 "logs/t313x17-$TAG-am.txt"; fail "git am 失败"; }
PSHA=$(git rev-parse HEAD)
[ -z "$(git status --short | grep -v '^??')" ] || fail "git am 之后工作树有已跟踪文件改动"
note "━━ 闸门 B：HEAD = 补丁提交 $PSHA；树内 PT146 / FP76、普通做市币激活清单 = 四条臂 + 本臂（末位）、激活面恰一类"
P=$(probe); echo "$P" | tee -a "$SUM"
echo "$P" | grep -q "PT=PT146 FP=FP76 ARMS=$MM4,$ARM ON=market_maker_regular_pit HASARM=true" || fail "补丁提交的树内读数不对（期望 PT146 / FP76 / 四条臂 + mm_pure_pair_share / 只有普通做市币激活）"
node test/_test_mm_pure_pair_arm.cjs > "logs/t313x17-$TAG-patch-selftest.out" 2>&1 || { grep -a '✗' "logs/t313x17-$TAG-patch-selftest.out" | head -8; fail "补丁提交上本臂单测红灯"; }
grep -a 'passed' "logs/t313x17-$TAG-patch-selftest.out" | tail -1 | tee -a "$SUM"
node test/_test_mm_regular_type.cjs > /dev/null 2>&1 || fail "补丁提交上做市类型单测红灯"

note "━━ 实验臂三窗串行跑批（HEAD=补丁提交；横幅须含 PT146 与主包 v112）"
EXPECT_FP=FP76 bash scripts/tmp-run-backtests-serial.sh "$PSHA" "t313x17-$TAG-c92" 2400 PT146 v112 "${C92_IDS[0]}" "${C92_IDS[1]}" "${C92_IDS[2]}"
RC_C92=$?
cp "logs/run-serial-t313x17-$TAG-c92-summary.txt" "logs/t313x17-$TAG-c92-run.txt" 2>/dev/null || true
git tag -f "ab/t313x17-c92-$TAG" "$PSHA" > /dev/null 2>&1 || true
git checkout -q --detach "$SHA" || fail "工作树切回基底提交失败"
note "补丁提交 $PSHA 已打本地标签 ab/t313x17-c92-$TAG；工作树切回基底 $(git rev-parse --short HEAD)"
[ "$RC_C92" = "0" ] || fail "实验臂跑批失败（见 logs/t313x17-$TAG-c92-run.txt）"
note "━━ 核对：对照臂日志里没有本臂拦截行、实验臂日志里有；两臂 famous_hold 拦截都 > 0（缺省带冻结）"
for ID in "${CTRL_IDS[0]}" "${CTRL_IDS[1]}" "${CTRL_IDS[2]}"; do L=$(ls -t logs/experiment-${ID}-*.log | head -1); N=$(grep -ac "factor_gate_$ARM" "$L"); [ "$N" = "0" ] || fail "对照臂 $ID 的日志里出现了本臂拒因 $N 行"; done
for ID in "${C92_IDS[0]}" "${C92_IDS[1]}" "${C92_IDS[2]}"; do L=$(ls -t logs/experiment-${ID}-*.log | head -1); echo "C92_LOG $ID 拒因行=$(grep -ac "factor_gate_$ARM" "$L") famous_hold拦截=$(grep -ac '因子卖出过滤拦截（famous_hold）' "$L")" | tee -a "$SUM"; done
node scripts/tmp-round-pnl.cjs "${CTRL_IDS[0]}" "${C92_IDS[0]}" "${CTRL_IDS[1]}" "${C92_IDS[1]}" "${CTRL_IDS[2]}" "${C92_IDS[2]}" --by-type > "logs/t313x17-$TAG-bytype.txt" 2>&1
node scripts/tmp-noconv-tokens.cjs "${CTRL_IDS[0]}" "${C92_IDS[0]}" "${CTRL_IDS[1]}" "${C92_IDS[1]}" "${CTRL_IDS[2]}" "${C92_IDS[2]}" > "logs/t313x17-$TAG-tokens.txt" 2>&1
note "分类型表 logs/t313x17-$TAG-bytype.txt｜逐票 logs/t313x17-$TAG-tokens.txt（TOKENS_RESULT 行数 $(grep -ac 'TOKENS_RESULT=' "logs/t313x17-$TAG-tokens.txt")）"
note "对拍结束 rc=0"
echo "T313X17_DONE $TAG rc=0" >> "$SUM"
