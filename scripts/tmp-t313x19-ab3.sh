#!/bin/bash
# T313 续十九 对拍：三条做市币显式激活臂落地 main 之前的验收——候选 C 臂 mm_pure_pair_share（FP76 / PT146）+
#   mm_fast_block_pull + mm_pulse_leg（FP77 / PT147）+ 买入块表按块号闭合修复，三个提交一起落。
#   2026-12-11 用户「好，那就落 mm_pulse_leg/mm_fast_block_pull」+「这个要落的」（mm_pure_pair_share）。
#   ★两臂只差代码提交：对照 = 新三窗基线（未加任何新臂；已跑过、不重跑）；实验 = 基线的普通克隆 + 三个落地补丁（git am，只落 182 本地）。
#   ★带 famous 卖出冻结（缺省口径）。
#   实验臂三个实验须与 T313 续十八 的实验臂（C + 两条臂、块表未修：3dc2bbc3 / 27bb023e / ad11dea7）逐票逐位相同
#   ——块表修复在直推 / 链上序下不改变读数；这一条由对拍产物在本地逐票核对（scripts/mm-gate-audit/51-ab-decompose.js）。
# 用法（182 对拍工作树，HEAD = 基底提交〔main 当前提交〕、已跟踪文件干净、补丁文件放在工作树之外）：
#   AB_WT=/home/ubuntu/richer-js-t313a setsid nohup bash /home/ubuntu/tmp-t313x19-ab3.sh <基底提交全 sha> <标签> <补丁1> <补丁2> <补丁3> > /home/ubuntu/t313x19-ab3-<标签>.out 2>&1 &
# 闸门 A：HEAD == 基底提交 ∧ 已跟踪文件干净 ∧ 树内 PT145 / FP75 ∧ 普通做市币激活清单 = 四条臂 ∧ 61 门 ∧ 基底上做市类型单测全绿
# 建行：三窗各一条实验行 = 对照行的普通克隆；逐条核对配置与对照行逐键相同（tmp-ab-rows-verify.cjs）；可重入（按名字复用已建的行）
# 跑批：tmp-run-backtests-serial.sh（EXPECT_FP 闸门 + 引擎横幅须含期望 PT 与主包 v112 + 完整性三条）
# 闸门 B（实验跑之前）：git am 之后恰 3 个提交 ∧ HEAD = 第三个补丁提交 ∧ 树内 PT147 / FP77 ∧ 激活清单 = 四条做市门臂 + C + 两条点位形态臂 ∧ 激活面恰一类 ∧ 64 门 ∧ 相关单测全绿
# 收尾：第三个补丁提交打本地标签 ab/t313x19-all-<标签> 后工作树切回基底提交；日志核对（对照无三条臂的拒因行、实验有；两臂 famous_hold 拦截 > 0）；输出分类型表与逐票取数。
set -uo pipefail
WT="${AB_WT:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$WT" || exit 1
mkdir -p logs
SHA="${1:-}"; TAG="${2:-}"; shift 2; PATCHES=("$@")
[ -n "$SHA" ] && [ -n "$TAG" ] && [ "${#PATCHES[@]}" -eq 3 ] || { echo "用法：tmp-t313x19-ab3.sh <基底提交全 sha> <标签> <补丁1> <补丁2> <补丁3>"; exit 1; }
for PF in "${PATCHES[@]}"; do [ -f "$PF" ] || { echo "补丁文件不存在：$PF"; exit 1; }; [ "$(wc -c < "$PF")" -gt 1000 ] || { echo "补丁文件太小（$PF：$(wc -c < "$PF") 字节）——上传可能不完整"; exit 1; }; done
SUM="logs/t313x19-$TAG-summary.txt"; rm -f "$SUM"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }
fail() { note "FAIL $*"; echo "T313X19_DONE $TAG rc=1" >> "$SUM"; exit 1; }
ARM_C=mm_pure_pair_share; ARM_F=mm_fast_block_pull; ARM_B=mm_pulse_leg
MM4="mm_heavy_sell_pressure,mm_notorious_holder,mm_giant_buy_block,mm_big_buyer_dumping"
# 对照 = 新三窗基线（T313 续十四 落地版：PT145 / FP75 / 四条做市门臂，未加任何新臂）
CTRL_COLL=e151b162-f376-4324-af52-a71047bb038f
CTRL_W1=6d8ca970-8751-42c5-a8ed-e9fea9dc9e54
CTRL_W2=16e26b91-ba3e-4d8a-91ad-cb46afe9ddd1
probe() { node -e "
const R=require('./src/market-analysis/point-type-router.js');const FP=require('./src/market-analysis/factor-pre-buy-check.js');
const mm=R.POINT_TYPES.find(t=>t.id==='market_maker_regular_pit');
const onC=R.POINT_TYPES.filter(t=>((t.policy||{}).factorCheckArmActivate||[]).includes('$ARM_C')).map(t=>t.id);
const onF=R.POINT_TYPES.filter(t=>((t.policy||{}).factorCheckArmActivate||[]).includes('$ARM_F')).map(t=>t.id);
const onB=R.POINT_TYPES.filter(t=>((t.policy||{}).factorCheckArmActivate||[]).includes('$ARM_B')).map(t=>t.id);
console.log('PROBE PT='+R.POINT_TYPE_VERSION+' FP='+FP.FACTOR_PREBUY_VERSION+' ARMS='+(mm.policy.factorCheckArmActivate||[]).join(',')+' ONC='+onC.join(',')+' ONF='+onF.join(',')+' ONB='+onB.join(',')+' HASC='+FP.ACTIVATION_ONLY_ARM_CODES.has('$ARM_C')+' HASF='+FP.ACTIVATION_ONLY_ARM_CODES.has('$ARM_F')+' HASB='+FP.ACTIVATION_ONLY_ARM_CODES.has('$ARM_B')+' GATES='+Object.keys(FP.GATE_ARM_CODES).length);
" 2>/dev/null | grep -a '^PROBE PT=' | tail -1; }

note "━━ 闸门 A：HEAD == 基底提交；已跟踪文件干净；树内 PT145 / FP75、普通做市币激活清单 = 四条臂（没有 C / 两条点位形态臂）"
[ -z "$(git status --short | grep -v '^??')" ] || fail "工作树有已跟踪文件改动：$(git status --short | grep -v '^??' | head -5)"
[ "$(git rev-parse HEAD)" = "$SHA" ] || fail "HEAD $(git rev-parse HEAD) ≠ 基底 $SHA"
P=$(probe); echo "$P" | tee -a "$SUM"
echo "$P" | grep -q "PT=PT145 FP=FP75 ARMS=$MM4 ONC= ONF= ONB= HASC=false HASF=false HASB=false GATES=61" || fail "基底提交的树内读数不对（期望 PT145 / FP75 / 四条臂 / 没有三条新臂 / 61 门）"
node test/_test_mm_regular_type.cjs > "logs/t313x19-$TAG-base-selftest.out" 2>&1 || { tail -5 "logs/t313x19-$TAG-base-selftest.out"; fail "基底提交上做市类型单测红灯"; }
note "基底提交上 _test_mm_regular_type 全绿"
for p in $(pgrep -f "node .*main.js start-experiment|node .*run-engine.js" || true); do
  CWD=$(readlink "/proc/$p/cwd" 2>/dev/null || true)
  case "$CWD" in "$WT"*) fail "对拍工作树里有别的引擎进程 pid=$p";; esac
done
# 对照行在场且带数据（BUY 信号行 >= 100）——对照不重跑，先确认它们就是跑过的那三个
#   （首版写死了各窗 BUY 信号数的字面形状、又忘了过滤 signal_type：金狗 68 那个实验含卖信号的行数是 341，闸门 A 误判不过）
for ID in "$CTRL_COLL" "$CTRL_W1" "$CTRL_W2"; do
  N=$(node -e "
require('dotenv').config({path:'config/.env'});const {dbManager}=require('./src/services/dbManager.js');const db=dbManager.getClient();
db.from('strategy_signals').select('id',{count:'exact',head:true}).eq('experiment_id','$ID').eq('signal_type','BUY').then(r=>{console.log('N='+(r.count===null?'ERR':r.count));process.exit(0);}).catch(e=>{console.log('N=ERR');process.exit(0);});" 2>/dev/null | grep -a '^N=' | tail -1)
  echo "CTRL $ID BUY 信号行 $N" | tee -a "$SUM"
  case "$N" in N=ERR) fail "对照行 $ID 信号行数查询失败";; esac
  [ "${N#N=}" -ge 100 ] 2>/dev/null || fail "对照行 $ID BUY 信号行数不对（$N，期望 >= 100）——对照实验不是跑过的那三个"
done

find_row() { local R; R=$(node scripts/tmp-ab-rows-verify.cjs --find "$1" 2>/dev/null | grep -a '^ROW=' | tail -1); [ -n "$R" ] || fail "按名字查实验行失败：$1"; echo "$R"; }
clone() { # <src> <name> <desc> → stdout 只输出 NEW_ID
  local OUT; OUT=$(node scripts/clone-experiment.cjs --src "$1" --name "$2" --desc "$3" 2>&1) || { echo "$OUT" | grep -av "ExperimentalWarning\|trace-warnings\|^(Use " | tail -6 >&2; return 1; }
  echo "$OUT" | grep -a '^NEW_ID=' | tail -1 | cut -d= -f2
}
ensure() { # <名> <对照id> <窗> → stdout 只输出实验 id；已有同名行就复用
  local NAME="$1" SRC_ID="$2" ROW ID
  ROW=$(find_row "$NAME")
  if [ "$ROW" = "ROW=NONE" ]; then ID=$(clone "$SRC_ID" "$NAME" "$NOTE｜窗口 $3") || return 1; [ -n "$ID" ] || return 1; else ID=${ROW#ROW=}; ID=${ID%%|*}; fi
  echo "$ID"
}
NOTE="T313 续十九：三条做市币显式激活臂落地前的验收对拍——候选 C 臂 mm_pure_pair_share（同块成对买入占比 >=92）+ mm_fast_block_pull（近 10 个有交易块涨 >=50）+ mm_pulse_leg（上涨腿一跳成形）+ 买入块表按块号闭合修复；配置与新三窗基线逐键相同、只差代码提交；带 famous 卖出冻结（缺省口径）"
FB_IDS=()
stage() { # <对照id> <窗标签>
  local SRC_ID="$1" W="$2" B
  note "━━ 建行 $W（对照行的普通克隆；已有同名行则复用）"
  B=$(ensure "t313x19-$TAG-all-$W" "$SRC_ID" "$W" 2>> "$SUM") || fail "$W 实验臂建行失败"
  node scripts/tmp-ab-rows-verify.cjs "$B" "$SRC_ID" 2>&1 | grep -a "VERIFY_OK\|VERIFY_FAIL\|FATAL" | cut -c1-260 | tee -a "$SUM"
  node scripts/tmp-ab-rows-verify.cjs "$B" "$SRC_ID" > /dev/null 2>&1 || fail "$W 建行核对不过"
  FB_IDS+=("$B")
  note "$W 建行完成 fb=$B（对照 $SRC_ID）"
}
stage "$CTRL_COLL" 金狗68 || exit 1
stage "$CTRL_W1" w1 || exit 1
stage "$CTRL_W2" w2 || exit 1
note "建行汇总：FB=${FB_IDS[*]}"
echo "T313X19_IDS fb=${FB_IDS[*]}" >> "$SUM"

note "━━ 实验臂：git am 三个落地补丁（只落 182 本地）"
git am --3way "${PATCHES[@]}" > "logs/t313x19-$TAG-am.txt" 2>&1 || { git am --abort 2>/dev/null; tail -5 "logs/t313x19-$TAG-am.txt"; fail "git am 失败"; }
[ "$(git rev-list --count "$SHA..HEAD")" = "3" ] || fail "git am 之后应有且只有 3 个提交（实际 $(git rev-list --count "$SHA..HEAD")）"
PSHA=$(git rev-parse HEAD)
[ -z "$(git status --short | grep -v '^??')" ] || fail "git am 之后工作树有已跟踪文件改动"
note "━━ 闸门 B：HEAD = 补丁提交 $PSHA；树内 PT147 / FP77、普通做市币激活清单 = 四条做市门臂 + C + 两条点位形态臂、激活面恰一类、64 门"
P=$(probe); echo "$P" | tee -a "$SUM"
echo "$P" | grep -q "PT=PT147 FP=FP77 ARMS=$MM4,$ARM_C,$ARM_F,$ARM_B ONC=market_maker_regular_pit ONF=market_maker_regular_pit ONB=market_maker_regular_pit HASC=true HASF=true HASB=true GATES=64" || fail "补丁提交的树内读数不对（期望 PT147 / FP77 / 四条做市门臂 + C + 两条点位形态臂 / 只有普通做市币激活 / 64 门）"
node test/_test_mm_pull_speed_arms.cjs > "logs/t313x19-$TAG-patch-selftest.out" 2>&1 || { grep -a '✗' "logs/t313x19-$TAG-patch-selftest.out" | head -8; fail "补丁提交上本两条臂单测红灯"; }
grep -a 'passed' "logs/t313x19-$TAG-patch-selftest.out" | tail -1 | tee -a "$SUM"
for T in _test_mm_pure_pair_arm _test_bundle_block_density _test_mm_regular_type _test_fp_arm_add_mix _test_gate_layer; do node test/$T.cjs > /dev/null 2>&1 || fail "补丁提交上 $T 红灯"; done
note "补丁提交上六件相关单测全绿"
node test/_test_mm_regular_type.cjs > /dev/null 2>&1 || fail "补丁提交上做市类型单测红灯"
node test/_test_fp_arm_add_mix.cjs > /dev/null 2>&1 || fail "补丁提交上显式激活臂混合单测红灯"
node test/_test_gate_layer.cjs > /dev/null 2>&1 || fail "补丁提交上统一门层单测红灯"

note "━━ 实验臂三窗串行跑批（HEAD=补丁提交；横幅须含 PT147 与主包 v112）"
EXPECT_FP=FP77 bash scripts/tmp-run-backtests-serial.sh "$PSHA" "t313x19-$TAG-all" 2400 PT147 v112 "${FB_IDS[0]}" "${FB_IDS[1]}" "${FB_IDS[2]}"
RC=$?
cp "logs/run-serial-t313x19-$TAG-all-summary.txt" "logs/t313x19-$TAG-all-run.txt" 2>/dev/null || true
git tag -f "ab/t313x19-all-$TAG" "$PSHA" > /dev/null 2>&1 || true
git checkout -q --detach "$SHA" || fail "工作树切回基底提交失败"
note "补丁提交 $PSHA 已打本地标签 ab/t313x19-all-$TAG；工作树切回基底 $(git rev-parse --short HEAD)"
[ "$RC" = "0" ] || fail "实验臂跑批失败（见 logs/t313x19-$TAG-all-run.txt）"
note "━━ 核对：对照臂日志里没有本两条的拦截行、实验臂日志里有；两臂 famous_hold 拦截都 > 0（缺省带冻结）"
i=0
for ID in "$CTRL_COLL" "$CTRL_W1" "$CTRL_W2"; do L=$(ls -t logs/experiment-${ID}-*.log | head -1); N=$(grep -acE "factor_gate_($ARM_C|$ARM_F|$ARM_B)" "$L"); [ "$N" = "0" ] || fail "对照臂 $ID 的日志里出现了三条新臂的拒因 $N 行"; echo "CTRL_LOG $ID famous_hold拦截=$(grep -ac '因子卖出过滤拦截（famous_hold）' "$L")" | tee -a "$SUM"; i=$((i+1)); done
for ID in "${FB_IDS[0]}" "${FB_IDS[1]}" "${FB_IDS[2]}"; do L=$(ls -t logs/experiment-${ID}-*.log | head -1); echo "ALL_LOG $ID 拒因行=$(grep -acE "factor_gate_($ARM_C|$ARM_F|$ARM_B)" "$L") 同块成对=$(grep -ac "factor_gate_$ARM_C" "$L") 拉盘过快=$(grep -ac "factor_gate_$ARM_F" "$L") 一跳成形=$(grep -ac "factor_gate_$ARM_B" "$L") famous_hold拦截=$(grep -ac '因子卖出过滤拦截（famous_hold）' "$L")" | tee -a "$SUM"; done
node scripts/tmp-round-pnl.cjs "$CTRL_COLL" "${FB_IDS[0]}" "$CTRL_W1" "${FB_IDS[1]}" "$CTRL_W2" "${FB_IDS[2]}" --by-type > "logs/t313x19-$TAG-bytype.txt" 2>&1
node scripts/tmp-noconv-tokens.cjs "$CTRL_COLL" "${FB_IDS[0]}" "$CTRL_W1" "${FB_IDS[1]}" "$CTRL_W2" "${FB_IDS[2]}" > "logs/t313x19-$TAG-tokens.txt" 2>&1
note "分类型表 logs/t313x19-$TAG-bytype.txt｜逐票 logs/t313x19-$TAG-tokens.txt（TOKENS_RESULT 行数 $(grep -ac 'TOKENS_RESULT=' "logs/t313x19-$TAG-tokens.txt")）"
note "对拍结束 rc=0"
echo "T313X19_DONE $TAG rc=0" >> "$SUM"
