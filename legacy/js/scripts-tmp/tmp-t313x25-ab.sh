#!/bin/bash
# T313 续二十五 对拍：持续上涨·「参与密度低」显式激活臂 steady_low_density 落地 main 之前的验收
#   （actTradersPerBnb<=6.74：买点前 10 秒每 1 B 成交额的独立钱包数——成交由少数钱包贡献、没有散户参与；
#    2026-12-11 用户「“actTradersPerBnb <= 6.74” 可以先落一个门」；★仅持续上涨一个类型激活——聪明钱子集类型与疑似弱庄不带）。
#   ★两臂只差代码提交：对照 = 大单买入臂落地后的现行基线（PT148 / FP78；已跑过、不重跑）；实验 = 基线的普通克隆 + 落地补丁（git am，只落 182 本地）。
#   ★带 famous 卖出冻结（缺省口径）。
# 用法（182 对拍工作树，HEAD = 基底提交〔main 当前提交〕、已跟踪文件干净、补丁文件放在工作树之外）：
#   AB_WT=/home/ubuntu/richer-js-t313a setsid nohup bash /home/ubuntu/tmp-t313x25-ab.sh <基底提交全 sha> <补丁文件> <标签> > /home/ubuntu/t313x25-ab-<标签>.out 2>&1 &
# 闸门 A：HEAD == 基底提交 ∧ 已跟踪文件干净 ∧ 树内 PT148 / FP78 ∧ 做市七条臂 ∧ 三个家族类型清单各 16 条（没有本臂）∧ 65 门 ∧ 基底上相关单测全绿
# 建行：三窗各一条实验行 = 对照行的普通克隆；逐条核对配置与对照行逐键相同（tmp-ab-rows-verify.cjs）；可重入（按名字复用已建的行）
# 跑批：tmp-run-backtests-serial.sh（EXPECT_FP 闸门 + 引擎横幅须含期望 PT 与主包 v112 + 完整性三条）
# 闸门 B（实验跑之前）：git am 之后 HEAD = 补丁提交 ∧ 树内 PT149 / FP79 ∧ 做市七条臂不变 ∧ 持续上涨清单 17 条（末位本臂）、聪明钱 / 弱庄仍 16 条 ∧ 激活面恰持续上涨一类 ∧ 66 门 ∧ 相关单测全绿
# 收尾：补丁提交打本地标签 ab/t313x25-fb-<标签> 后工作树切回基底提交；日志核对（对照无本臂拒因行、实验有；两臂 famous_hold 拦截 > 0）；输出分类型表与逐票取数。
set -uo pipefail
WT="${AB_WT:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$WT" || exit 1
mkdir -p logs
SHA="${1:-}"; PATCH="${2:-}"; TAG="${3:-}"
[ -n "$SHA" ] && [ -n "$PATCH" ] && [ -n "$TAG" ] && [ -f "$PATCH" ] || { echo "用法：tmp-t313x25-ab.sh <基底提交全 sha> <补丁文件（git format-patch）> <标签>"; exit 1; }
[ -f "$PATCH" ] || { echo "补丁文件不存在：$PATCH"; exit 1; }
[ "$(wc -c < "$PATCH")" -gt 1000 ] || { echo "补丁文件太小（$(wc -c < "$PATCH") 字节）——上传可能不完整"; exit 1; }
SUM="logs/t313x25-$TAG-summary.txt"; rm -f "$SUM"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }
fail() { note "FAIL $*"; echo "T313X25_DONE $TAG rc=1" >> "$SUM"; exit 1; }
ARM=steady_low_density
MM7="mm_heavy_sell_pressure,mm_notorious_holder,mm_giant_buy_block,mm_big_buyer_dumping,mm_pure_pair_share,mm_fast_block_pull,mm_pulse_leg"
FAM1="steady_trend_climb"
# 对照 = 大单买入臂落地后的现行基线（T313 续二十一 续：PT148 / FP78）
CTRL_COLL=a76bdb25-b7be-49a7-a3af-90a1caa1dcac
CTRL_W1=ac78aa4e-d40c-459e-9f07-9d92a27fe13a
CTRL_W2=35fc5d4a-9c29-4ba3-83cb-0db029120fb8
probe() { node -e "
const R=require('./src/market-analysis/point-type-router.js');const FP=require('./src/market-analysis/factor-pre-buy-check.js');
const mm=R.POINT_TYPES.find(t=>t.id==='market_maker_regular_pit');
const arms=id=>((R.POINT_TYPES.find(t=>t.id===id)||{}).policy||{}).factorCheckArmActivate||[];
const on=R.POINT_TYPES.filter(t=>(arms(t.id)||[]).includes('$ARM')).map(t=>t.id);
console.log('PROBE PT='+R.POINT_TYPE_VERSION+' FP='+FP.FACTOR_PREBUY_VERSION+' ARMS='+(mm.policy.factorCheckArmActivate||[]).join(',')+' FAMN='+arms('steady_trend_climb').length+' SMN='+arms('smart_money_trend_climb').length+' WKN='+arms('suspected_weak_zhuang').length+' ON='+on.join(',')+' HAS='+FP.ACTIVATION_ONLY_ARM_CODES.has('$ARM')+' GATES='+Object.keys(FP.GATE_ARM_CODES).length);
" 2>/dev/null | grep -a '^PROBE PT=' | tail -1; }

note "━━ 闸门 A：HEAD == 基底提交；已跟踪文件干净；树内 PT148 / FP78、普通做市币激活清单 = 七条臂、三个家族类型清单各 16 条（没有本臂）、65 门"
[ -z "$(git status --short | grep -v '^??')" ] || fail "工作树有已跟踪文件改动：$(git status --short | grep -v '^??' | head -5)"
[ "$(git rev-parse HEAD)" = "$SHA" ] || fail "HEAD $(git rev-parse HEAD) ≠ 基底 $SHA"
P=$(probe); echo "$P" | tee -a "$SUM"
echo "$P" | grep -q "PT=PT148 FP=FP78 ARMS=$MM7 FAMN=16 SMN=16 WKN=16 ON= HAS=false GATES=65" || fail "基底提交的树内读数不对（期望 PT148 / FP78 / 七条做市臂 / 三个家族类型各 16 条 / 没有本臂 / 65 门）"
node test/_test_steady_big_order_arm.cjs > "logs/t313x25-$TAG-base-selftest.out" 2>&1 || { tail -5 "logs/t313x25-$TAG-base-selftest.out"; fail "基底提交上大单买入臂单测红灯"; }
node test/_test_smart_money_trend_climb.cjs > /dev/null 2>&1 || fail "基底提交上持续上涨家族单测红灯"
note "基底提交上 _test_steady_big_order_arm / _test_smart_money_trend_climb 全绿"
for p in $(pgrep -f "node .*main.js start-experiment|node .*run-engine.js" || true); do
  CWD=$(readlink "/proc/$p/cwd" 2>/dev/null || true)
  case "$CWD" in "$WT"*) fail "对拍工作树里有别的引擎进程 pid=$p";; esac
done
# 对照行在场且带数据（BUY 信号行 >= 100）——对照不重跑，先确认它们就是跑过的那三个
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
NOTE="T313 续二十五：持续上涨·「参与密度低」显式激活臂（actTradersPerBnb<=6.74——买点前 10 秒每 1 B 成交额的独立钱包数，成交由少数钱包贡献、没有散户参与）落地前的验收对拍；仅持续上涨一个类型激活；配置与大单臂落地后的现行基线逐键相同、只差代码提交；带 famous 卖出冻结（缺省口径）"
FB_IDS=()
stage() { # <对照id> <窗标签>
  local SRC_ID="$1" W="$2" B
  note "━━ 建行 $W（对照行的普通克隆；已有同名行则复用）"
  B=$(ensure "t313x25-$TAG-fb-$W" "$SRC_ID" "$W" 2>> "$SUM") || fail "$W 实验臂建行失败"
  node scripts/tmp-ab-rows-verify.cjs "$B" "$SRC_ID" 2>&1 | grep -a "VERIFY_OK\|VERIFY_FAIL\|FATAL" | cut -c1-260 | tee -a "$SUM"
  node scripts/tmp-ab-rows-verify.cjs "$B" "$SRC_ID" > /dev/null 2>&1 || fail "$W 建行核对不过"
  FB_IDS+=("$B")
  note "$W 建行完成 fb=$B（对照 $SRC_ID）"
}
stage "$CTRL_COLL" 金狗68 || exit 1
stage "$CTRL_W1" w1 || exit 1
stage "$CTRL_W2" w2 || exit 1
note "建行汇总：FB=${FB_IDS[*]}"
echo "T313X25_IDS fb=${FB_IDS[*]}" >> "$SUM"

note "━━ 实验臂：git am 增量补丁（只落 182 本地）"
git am --3way "$PATCH" > "logs/t313x25-$TAG-am.txt" 2>&1 || { git am --abort 2>/dev/null; tail -5 "logs/t313x25-$TAG-am.txt"; fail "git am 失败"; }
PSHA=$(git rev-parse HEAD)
[ -z "$(git status --short | grep -v '^??')" ] || fail "git am 之后工作树有已跟踪文件改动"
note "━━ 闸门 B：HEAD = 补丁提交 $PSHA；树内 PT149 / FP79、做市清单七条不变、持续上涨清单 17 条（末位本臂）、聪明钱 / 弱庄仍 16 条、激活面恰持续上涨一类、66 门"
P=$(probe); echo "$P" | tee -a "$SUM"
echo "$P" | grep -q "PT=PT149 FP=FP79 ARMS=$MM7 FAMN=17 SMN=16 WKN=16 ON=$FAM1 HAS=true GATES=66" || fail "补丁提交的树内读数不对（期望 PT149 / FP79 / 七条做市臂不变 / 持续上涨 17 条、聪明钱与弱庄 16 条 / 只有持续上涨激活 / 66 门）"
node test/_test_steady_low_density_arm.cjs > "logs/t313x25-$TAG-patch-selftest.out" 2>&1 || { grep -a '✗' "logs/t313x25-$TAG-patch-selftest.out" | head -8; fail "补丁提交上本臂单测红灯"; }
node test/_test_steady_big_order_arm.cjs > /dev/null 2>&1 || fail "补丁提交上大单买入臂单测红灯"
grep -a '通过' "logs/t313x25-$TAG-patch-selftest.out" | tail -1 | tee -a "$SUM"
node test/_test_smart_money_trend_climb.cjs > /dev/null 2>&1 || fail "补丁提交上持续上涨家族单测红灯"
node test/_test_weak_zhuang_system.cjs > /dev/null 2>&1 || fail "补丁提交上弱庄体系单测红灯"
node test/_test_fp_arm_add_mix.cjs > /dev/null 2>&1 || fail "补丁提交上显式激活臂混合单测红灯"
node test/_test_gate_layer.cjs > /dev/null 2>&1 || fail "补丁提交上统一门层单测红灯"

note "━━ 实验臂三窗串行跑批（HEAD=补丁提交；横幅须含 PT149 与主包 v112）"
EXPECT_FP=FP79 bash scripts/tmp-run-backtests-serial.sh "$PSHA" "t313x25-$TAG-fb" 2400 PT149 v112 "${FB_IDS[0]}" "${FB_IDS[1]}" "${FB_IDS[2]}"
RC=$?
cp "logs/run-serial-t313x25-$TAG-fb-summary.txt" "logs/t313x25-$TAG-fb-run.txt" 2>/dev/null || true
git tag -f "ab/t313x25-fb-$TAG" "$PSHA" > /dev/null 2>&1 || true
git checkout -q --detach "$SHA" || fail "工作树切回基底提交失败"
note "补丁提交 $PSHA 已打本地标签 ab/t313x25-fb-$TAG；工作树切回基底 $(git rev-parse --short HEAD)"
[ "$RC" = "0" ] || fail "实验臂跑批失败（见 logs/t313x25-$TAG-fb-run.txt）"
note "━━ 核对：对照臂日志里没有本臂的拦截行、实验臂日志里有；两臂 famous_hold 拦截都 > 0（缺省带冻结）"
i=0
for ID in "$CTRL_COLL" "$CTRL_W1" "$CTRL_W2"; do L=$(ls -t logs/experiment-${ID}-*.log | head -1); N=$(grep -ac "factor_gate_$ARM" "$L"); [ "$N" = "0" ] || fail "对照臂 $ID 的日志里出现了本臂的拒因 $N 行"; echo "CTRL_LOG $ID famous_hold拦截=$(grep -ac '因子卖出过滤拦截（famous_hold）' "$L")" | tee -a "$SUM"; i=$((i+1)); done
for ID in "${FB_IDS[0]}" "${FB_IDS[1]}" "${FB_IDS[2]}"; do L=$(ls -t logs/experiment-${ID}-*.log | head -1); echo "FB_LOG $ID 拒因行=$(grep -ac "factor_gate_$ARM" "$L") famous_hold拦截=$(grep -ac '因子卖出过滤拦截（famous_hold）' "$L")" | tee -a "$SUM"; done
node scripts/tmp-round-pnl.cjs "$CTRL_COLL" "${FB_IDS[0]}" "$CTRL_W1" "${FB_IDS[1]}" "$CTRL_W2" "${FB_IDS[2]}" --by-type > "logs/t313x25-$TAG-bytype.txt" 2>&1
node scripts/tmp-noconv-tokens.cjs "$CTRL_COLL" "${FB_IDS[0]}" "$CTRL_W1" "${FB_IDS[1]}" "$CTRL_W2" "${FB_IDS[2]}" > "logs/t313x25-$TAG-tokens.txt" 2>&1
note "分类型表 logs/t313x25-$TAG-bytype.txt｜逐票 logs/t313x25-$TAG-tokens.txt（TOKENS_RESULT 行数 $(grep -ac 'TOKENS_RESULT=' "logs/t313x25-$TAG-tokens.txt")）"
note "对拍结束 rc=0"
echo "T313X25_DONE $TAG rc=0" >> "$SUM"
