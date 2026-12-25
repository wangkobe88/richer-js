#!/bin/bash
# T313 续十八 对拍：做市买点帧门·两条点位形态臂——mm_fast_block_pull（区块角度拉盘过快 tradedBlkChg10Pct>=50）
#   + mm_pulse_leg（整条上涨腿一个 10 秒桶拉完 riseConcentrationPct>=98）；2026-12-11 用户「从区块角度（不是时间角度），
#   拉盘速度过快的一批币，很容易高点接盘」+「进行继续优化吧，从新数据看，瓶颈在哪里？如果基于因子过滤，可以怎么做呢」
#   ★两臂只差代码提交：对照 = 「加了 mm_pure_pair_share」那一臂的三个实验（T313 续十七 的实验臂，已跑过、不重跑）；
#     实验 = 克隆对照行 + 增量补丁（git am，只落 182 本地，不进 main）——在候选 C 臂之上再叠两条臂。
#   ★带 famous 卖出冻结（缺省口径）。单臂效果由静态拆解给出（判据读 fire 因子表=买点时刻精确值、触发即消耗、被拒后没有补买）：
#     引擎对拍核对「实验臂少买的票 ≡ 静态并集命中集、其余逐票逐位相同」，核对过了单臂 = 从并集里按臂拆。
# 用法（182 对拍工作树，HEAD = 基底提交〔候选 C 臂那个提交〕、已跟踪文件干净、补丁文件放在工作树之外）：
#   AB_WT=/home/ubuntu/richer-js-t313a setsid nohup bash /home/ubuntu/tmp-t313x18-ab.sh <基底提交全 sha> <补丁文件> <标签> > /home/ubuntu/t313x18-ab-<标签>.out 2>&1 &
# 闸门 A：HEAD == 基底提交 ∧ 已跟踪文件干净 ∧ 树内 PT146 / FP76 ∧ 普通做市币激活清单 = 五条臂（没有本两条）∧ 基底上相关单测全绿
# 建行：三窗各一条实验行 = 对照行的普通克隆；逐条核对配置与对照行逐键相同（tmp-ab-rows-verify.cjs）；可重入（按名字复用已建的行）
# 跑批：tmp-run-backtests-serial.sh（EXPECT_FP 闸门 + 引擎横幅须含期望 PT 与主包 v112 + 完整性三条）
# 闸门 B（实验跑之前）：git am 之后 HEAD = 补丁提交 ∧ 树内 PT147 / FP77 ∧ 激活清单 = 五条臂 + 本两条（末位）∧ 激活面恰一类 ∧ 相关单测全绿
# 收尾：补丁提交打本地标签 ab/t313x18-fb-<标签> 后工作树切回基底提交；日志核对（对照无本两条拒因行、实验有；两臂 famous_hold 拦截 > 0）；
#   输出分类型表与逐票取数。
set -uo pipefail
WT="${AB_WT:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$WT" || exit 1
mkdir -p logs
SHA="${1:-}"; PATCH="${2:-}"; TAG="${3:-}"
[ -n "$SHA" ] && [ -n "$PATCH" ] && [ -n "$TAG" ] && [ -f "$PATCH" ] || { echo "用法：tmp-t313x18-ab.sh <基底提交全 sha> <补丁文件（git format-patch）> <标签>"; exit 1; }
[ -f "$PATCH" ] || { echo "补丁文件不存在：$PATCH"; exit 1; }
[ "$(wc -c < "$PATCH")" -gt 1000 ] || { echo "补丁文件太小（$(wc -c < "$PATCH") 字节）——上传可能不完整"; exit 1; }
SUM="logs/t313x18-$TAG-summary.txt"; rm -f "$SUM"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }
fail() { note "FAIL $*"; echo "T313X18_DONE $TAG rc=1" >> "$SUM"; exit 1; }
ARM_F=mm_fast_block_pull; ARM_B=mm_pulse_leg
MM5="mm_heavy_sell_pressure,mm_notorious_holder,mm_giant_buy_block,mm_big_buyer_dumping,mm_pure_pair_share"
# 对照 = T313 续十七 的实验臂（候选 C 臂那个提交跑出来的三窗）
CTRL_COLL=1045e06b-d578-43c4-adfa-56ebf0c79f67
CTRL_W1=32943ba8-12ec-414f-ab06-cb1bf19f86b7
CTRL_W2=983caad8-eb56-4ce9-8d11-28437efbf081
probe() { node -e "
const R=require('./src/market-analysis/point-type-router.js');const FP=require('./src/market-analysis/factor-pre-buy-check.js');
const mm=R.POINT_TYPES.find(t=>t.id==='market_maker_regular_pit');
const onF=R.POINT_TYPES.filter(t=>((t.policy||{}).factorCheckArmActivate||[]).includes('$ARM_F')).map(t=>t.id);
const onB=R.POINT_TYPES.filter(t=>((t.policy||{}).factorCheckArmActivate||[]).includes('$ARM_B')).map(t=>t.id);
console.log('PROBE PT='+R.POINT_TYPE_VERSION+' FP='+FP.FACTOR_PREBUY_VERSION+' ARMS='+(mm.policy.factorCheckArmActivate||[]).join(',')+' ONF='+onF.join(',')+' ONB='+onB.join(',')+' HASF='+FP.ACTIVATION_ONLY_ARM_CODES.has('$ARM_F')+' HASB='+FP.ACTIVATION_ONLY_ARM_CODES.has('$ARM_B')+' GATES='+Object.keys(FP.GATE_ARM_CODES).length);
" 2>/dev/null | grep -a '^PROBE PT=' | tail -1; }

note "━━ 闸门 A：HEAD == 基底提交；已跟踪文件干净；树内 PT146 / FP76、普通做市币激活清单 = 五条臂（没有本两条）"
[ -z "$(git status --short | grep -v '^??')" ] || fail "工作树有已跟踪文件改动：$(git status --short | grep -v '^??' | head -5)"
[ "$(git rev-parse HEAD)" = "$SHA" ] || fail "HEAD $(git rev-parse HEAD) ≠ 基底 $SHA"
P=$(probe); echo "$P" | tee -a "$SUM"
echo "$P" | grep -q "PT=PT146 FP=FP76 ARMS=$MM5 ONF= ONB= HASF=false HASB=false GATES=62" || fail "基底提交的树内读数不对（期望 PT146 / FP76 / 五条臂 / 没有本两条 / 62 门）"
node test/_test_mm_regular_type.cjs > "logs/t313x18-$TAG-base-selftest.out" 2>&1 || { tail -5 "logs/t313x18-$TAG-base-selftest.out"; fail "基底提交上做市类型单测红灯"; }
node test/_test_mm_pure_pair_arm.cjs > /dev/null 2>&1 || fail "基底提交上同块成对臂单测红灯"
note "基底提交上 _test_mm_regular_type / _test_mm_pure_pair_arm 全绿"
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
NOTE="T313 续十八：做市买点帧门·两条点位形态臂（区块角度拉盘过快 tradedBlkChg10Pct>=50 ∨ 整条上涨腿一个 10 秒桶拉完 riseConcentrationPct>=98）的对拍——在候选 C 臂之上叠加；配置与对照（T313 续十七 实验臂）逐键相同、只差代码提交；带 famous 卖出冻结（缺省口径）"
FB_IDS=()
stage() { # <对照id> <窗标签>
  local SRC_ID="$1" W="$2" B
  note "━━ 建行 $W（对照行的普通克隆；已有同名行则复用）"
  B=$(ensure "t313x18-$TAG-fb-$W" "$SRC_ID" "$W" 2>> "$SUM") || fail "$W 实验臂建行失败"
  node scripts/tmp-ab-rows-verify.cjs "$B" "$SRC_ID" 2>&1 | grep -a "VERIFY_OK\|VERIFY_FAIL\|FATAL" | cut -c1-260 | tee -a "$SUM"
  node scripts/tmp-ab-rows-verify.cjs "$B" "$SRC_ID" > /dev/null 2>&1 || fail "$W 建行核对不过"
  FB_IDS+=("$B")
  note "$W 建行完成 fb=$B（对照 $SRC_ID）"
}
stage "$CTRL_COLL" 金狗68 || exit 1
stage "$CTRL_W1" w1 || exit 1
stage "$CTRL_W2" w2 || exit 1
note "建行汇总：FB=${FB_IDS[*]}"
echo "T313X18_IDS fb=${FB_IDS[*]}" >> "$SUM"

note "━━ 实验臂：git am 增量补丁（只落 182 本地）"
git am --3way "$PATCH" > "logs/t313x18-$TAG-am.txt" 2>&1 || { git am --abort 2>/dev/null; tail -5 "logs/t313x18-$TAG-am.txt"; fail "git am 失败"; }
PSHA=$(git rev-parse HEAD)
[ -z "$(git status --short | grep -v '^??')" ] || fail "git am 之后工作树有已跟踪文件改动"
note "━━ 闸门 B：HEAD = 补丁提交 $PSHA；树内 PT147 / FP77、普通做市币激活清单 = 五条臂 + 本两条（末位）、激活面恰一类、64 门"
P=$(probe); echo "$P" | tee -a "$SUM"
echo "$P" | grep -q "PT=PT147 FP=FP77 ARMS=$MM5,$ARM_F,$ARM_B ONF=market_maker_regular_pit ONB=market_maker_regular_pit HASF=true HASB=true GATES=64" || fail "补丁提交的树内读数不对（期望 PT147 / FP77 / 五条臂 + 两条点位形态臂 / 只有普通做市币激活 / 64 门）"
node test/_test_mm_pull_speed_arms.cjs > "logs/t313x18-$TAG-patch-selftest.out" 2>&1 || { grep -a '✗' "logs/t313x18-$TAG-patch-selftest.out" | head -8; fail "补丁提交上本两条臂单测红灯"; }
grep -a 'passed' "logs/t313x18-$TAG-patch-selftest.out" | tail -1 | tee -a "$SUM"
node test/_test_mm_regular_type.cjs > /dev/null 2>&1 || fail "补丁提交上做市类型单测红灯"
node test/_test_mm_pure_pair_arm.cjs > /dev/null 2>&1 || fail "补丁提交上同块成对臂单测红灯"
node test/_test_fp_arm_add_mix.cjs > /dev/null 2>&1 || fail "补丁提交上显式激活臂混合单测红灯"
node test/_test_gate_layer.cjs > /dev/null 2>&1 || fail "补丁提交上统一门层单测红灯"

note "━━ 实验臂三窗串行跑批（HEAD=补丁提交；横幅须含 PT147 与主包 v112）"
EXPECT_FP=FP77 bash scripts/tmp-run-backtests-serial.sh "$PSHA" "t313x18-$TAG-fb" 2400 PT147 v112 "${FB_IDS[0]}" "${FB_IDS[1]}" "${FB_IDS[2]}"
RC=$?
cp "logs/run-serial-t313x18-$TAG-fb-summary.txt" "logs/t313x18-$TAG-fb-run.txt" 2>/dev/null || true
git tag -f "ab/t313x18-fb-$TAG" "$PSHA" > /dev/null 2>&1 || true
git checkout -q --detach "$SHA" || fail "工作树切回基底提交失败"
note "补丁提交 $PSHA 已打本地标签 ab/t313x18-fb-$TAG；工作树切回基底 $(git rev-parse --short HEAD)"
[ "$RC" = "0" ] || fail "实验臂跑批失败（见 logs/t313x18-$TAG-fb-run.txt）"
note "━━ 核对：对照臂日志里没有本两条的拦截行、实验臂日志里有；两臂 famous_hold 拦截都 > 0（缺省带冻结）"
i=0
for ID in "$CTRL_COLL" "$CTRL_W1" "$CTRL_W2"; do L=$(ls -t logs/experiment-${ID}-*.log | head -1); N=$(grep -acE "factor_gate_($ARM_F|$ARM_B)" "$L"); [ "$N" = "0" ] || fail "对照臂 $ID 的日志里出现了本两条的拒因 $N 行"; echo "CTRL_LOG $ID famous_hold拦截=$(grep -ac '因子卖出过滤拦截（famous_hold）' "$L")" | tee -a "$SUM"; i=$((i+1)); done
for ID in "${FB_IDS[0]}" "${FB_IDS[1]}" "${FB_IDS[2]}"; do L=$(ls -t logs/experiment-${ID}-*.log | head -1); echo "FB_LOG $ID 拒因行=$(grep -acE "factor_gate_($ARM_F|$ARM_B)" "$L") 拉盘过快=$(grep -ac "factor_gate_$ARM_F" "$L") 一桶拉完=$(grep -ac "factor_gate_$ARM_B" "$L") famous_hold拦截=$(grep -ac '因子卖出过滤拦截（famous_hold）' "$L")" | tee -a "$SUM"; done
node scripts/tmp-round-pnl.cjs "$CTRL_COLL" "${FB_IDS[0]}" "$CTRL_W1" "${FB_IDS[1]}" "$CTRL_W2" "${FB_IDS[2]}" --by-type > "logs/t313x18-$TAG-bytype.txt" 2>&1
node scripts/tmp-noconv-tokens.cjs "$CTRL_COLL" "${FB_IDS[0]}" "$CTRL_W1" "${FB_IDS[1]}" "$CTRL_W2" "${FB_IDS[2]}" > "logs/t313x18-$TAG-tokens.txt" 2>&1
note "分类型表 logs/t313x18-$TAG-bytype.txt｜逐票 logs/t313x18-$TAG-tokens.txt（TOKENS_RESULT 行数 $(grep -ac 'TOKENS_RESULT=' "logs/t313x18-$TAG-tokens.txt")）"
note "对拍结束 rc=0"
echo "T313X18_DONE $TAG rc=0" >> "$SUM"
