#!/bin/bash
# T313 续二十六 续（方向四）对拍：「未火低活 活跃度门直通 + 买点最新一笔是卖出 + 过小的买单」两条显式激活臂（合并成一个对拍臂）
#   （注册表 unfired_low_activity 的 policy 加 actFront:'pass'，激活清单末位追加 sell_tick_entry + tiny_entry_buy；对拍臂专用版本后缀 PT151-AB27 / FP80-AB27，不占正式版本号）。
#   2026-12-11 用户「方向四可以落，虽然数据少，但是说的通」。上一轮（直通 + 卖单臂，tmp-t313x26b-ab.sh）三窗净额 +0.74 B、胜率持平、收益率 34.4% → 25.2%；
#   回看买入触发的未火成交，fire tick 那笔买入 <0.06 B 的两窗各 4 回合都亏，≥0.06 B 的两窗约 58% / 54% 胜——再砍「小单顶价」。
#   ★两臂只差代码提交：对照 = 现行全线基线（PT151 / FP80，续二十七落地版；已跑过、不重跑）；实验 = 基线的普通克隆 + 一个补丁提交（git am，只落 182 本地）。
#   ★带 famous 卖出冻结（缺省口径）。
# 用法（182 对拍工作树，HEAD = 基底提交、已跟踪文件干净、补丁与脚本都放在工作树之外）：
#   AB_WT=/home/ubuntu/richer-js-t313a setsid nohup bash /home/ubuntu/tmp-t313x26c-ab.sh <基底提交全 sha> <标签> <补丁> > /home/ubuntu/t313x26c-ab-<标签>.out 2>&1 &
# 闸门 A：HEAD == 基底提交 ∧ 已跟踪文件干净 ∧ 树内 PT151 / FP80 ∧ 未火低活 policy 不带 actFront、激活清单三条臂 ∧ actFront=pass 的类型恰 16 个
#        ∧ 普通做市币八条臂（含 mm_burst_then_dry）∧ 67 门 ∧ 基底上六件相关单测全绿 ∧ 树内没有别的引擎进程 ∧ 对照三行在场且带数据
# 建行：三窗各一条实验行 = 对照行的普通克隆；逐键核对配置与对照行相同（tmp-ab-rows-verify.cjs）；可重入（按名字复用已建的行）
# 闸门 B（实验跑之前）：git am 之后恰 1 个提交 ∧ 树内 PT151-AB27 / FP80-AB27 ∧ 未火低活 policy 带 actFront:'pass' ∧ 激活清单五条臂（末两位 sell_tick_entry / tiny_entry_buy）
#        ∧ 两条臂的激活方都恰未火低活一个 ∧ 普通做市币八条臂不变 ∧ 69 门 ∧ 本案单测 21 条全绿
#        ⚠对拍臂不同步其余钉版本的既有测试（落地时同步）：闸门 B 只跑本案单测。
# 跑批：tmp-run-backtests-serial.sh（EXPECT_FP=FP80-AB27 + 引擎横幅须含 PT151-AB27 与主包 v112 + 完整性三条）
# 收尾：补丁提交打本地标签 ab/t313x26c-<标签> 后工作树切回基底提交；tick 缓存基础包指纹跑前跑后相同；日志核对（两臂 famous_hold 拦截 > 0、
#       实验臂完整性三条为 0、对照日志没有两条臂的拒因行）；输出分类型表与逐票取数；六个实验各出一份审计取数（实验臂 → <审计目录>-fb）。
set -uo pipefail
WT="${AB_WT:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$WT" || exit 1
mkdir -p logs
SHA="${1:-}"; TAG="${2:-}"; PATCH="${3:-}"; AUDIT_BASE="${4:-/home/ubuntu/mm-audit-20261211-x26c}"
[ -n "$SHA" ] && [ -n "$TAG" ] && [ -n "$PATCH" ] || { echo "用法：tmp-t313x26-ab.sh <基底提交全 sha> <标签> <补丁> [审计输出目录（实验臂另存 <目录>-fb）]"; exit 1; }
[ -f "$PATCH" ] || { echo "补丁文件不存在：$PATCH"; exit 1; }
[ "$(wc -c < "$PATCH")" -gt 1000 ] || { echo "补丁文件太小（$PATCH：$(wc -c < "$PATCH") 字节）——上传可能不完整"; exit 1; }
SUM="logs/t313x26c-$TAG-summary.txt"; rm -f "$SUM"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }
fail() { note "FAIL $*"; echo "T313X26C_DONE $TAG rc=1" >> "$SUM"; exit 1; }
MM8="mm_heavy_sell_pressure,mm_notorious_holder,mm_giant_buy_block,mm_big_buyer_dumping,mm_pure_pair_share,mm_fast_block_pull,mm_pulse_leg,mm_burst_then_dry"
TYPE=unfired_low_activity
# 对照 = 现行全线基线（PT151 / FP80，续二十七落地版）
CTRL_COLL=3c876df1-9daa-442a-a2cf-53268952d1c5
CTRL_W1=9987ea9e-c894-4861-8b3b-fb1a163b8c10
CTRL_W2=7c7b737c-8f18-43fe-9151-9791a9f2649f
CACHE_COLL=data/tick-cache/backtest/case-afd3c34f-19d7-431a-a13f-19d94f9aab0c
CACHE_W1=data/tick-cache/backtest/win-20261205t031914000z_20261207t000000000z
CACHE_W2=data/tick-cache/backtest/win-20261207t000000000z_20261208t160000000z
probe() { node -e "
const R=require('./src/market-analysis/point-type-router.js');const FP=require('./src/market-analysis/factor-pre-buy-check.js');
const u=R.POINT_TYPES.find(t=>t.id==='$TYPE');
const mm=R.POINT_TYPES.find(t=>t.id==='market_maker_regular_pit');
console.log('PROBE PT='+R.POINT_TYPE_VERSION+' FP='+FP.FACTOR_PREBUY_VERSION+' UAF='+(u.policy.actFront||'none')+' UFEX='+JSON.stringify(u.policy.factorCheckArmExempt)+' UFACT='+JSON.stringify(u.policy.factorCheckArmActivate)
 +' PASSN='+R.POINT_TYPES.filter(t=>t.policy&&t.policy.actFront==='pass').length+' MMARMS='+(mm.policy.factorCheckArmActivate||[]).join(',')+' GATES='+Object.keys(FP.GATE_ARM_CODES).length+' ONS='+R.POINT_TYPES.filter(t=>((t.policy||{}).factorCheckArmActivate||[]).includes('sell_tick_entry')).map(t=>t.id).join(',')+' ONT='+R.POINT_TYPES.filter(t=>((t.policy||{}).factorCheckArmActivate||[]).includes('tiny_entry_buy')).map(t=>t.id).join(',')+' HAS='+(FP.ACTIVATION_ONLY_ARM_CODES.has('sell_tick_entry')&&FP.ACTIVATION_ONLY_ARM_CODES.has('tiny_entry_buy')));
" 2>/dev/null | grep -a '^PROBE PT=' | tail -1; }
sig() { # tick 缓存指纹（跑前跑后各取一次）：只取基础包 *.jsonl.gz——窗内 tick 全在基础包里（建包后不改写）。
  #   ★增量侧车 *.delta.jsonl 不进指纹：它存的是窗口内这些票在窗口结束之后的 tick，随时间自然增长，跑前跑后必然不同
  #   （首版把它算进指纹，报了一条「缓存被改写」的假警报；核对结论：四份增量文件里落在窗口内的行数都是 0）。
  for D in "$CACHE_COLL" "$CACHE_W1" "$CACHE_W2"; do for F in "$D"/*.jsonl.gz; do [ -f "$F" ] && md5sum "$F"; done; done | sed "s#$PWD/##"
}

note "━━ 闸门 A：HEAD == 基底提交；已跟踪文件干净；树内 PT151 / FP80、未火低活 policy 不带 actFront、actFront=pass 的类型恰 16 个、普通做市币八条臂、67 门"
[ -z "$(git status --short | grep -v '^??')" ] || fail "工作树有已跟踪文件改动：$(git status --short | grep -v '^??' | head -5)"
[ "$(git rev-parse HEAD)" = "$SHA" ] || fail "HEAD $(git rev-parse HEAD) ≠ 基底 $SHA"
P=$(probe); echo "$P" | tee -a "$SUM"
echo "$P" | grep -qF 'PT=PT151 FP=FP80 UAF=none UFEX=["act_low"] UFACT=["crowd_buy_in","rise_leg_absent","spike_end_entry"] PASSN=16 MMARMS='"$MM8"' GATES=67 ONS= ONT= HAS=false' || fail "基底提交的树内读数不对（期望 PT151 / FP80 / 未火低活不带 actFront / 16 个直通类型 / 八条做市臂 / 67 门）"
for T in _test_point_type_router _test_fp_arm_add_mix _test_gate_layer _test_act_front_gate _test_steady_low_density_arm _test_mm_regular_type; do
  node test/$T.cjs > "logs/t313x26c-$TAG-base-$T.out" 2>&1 || { grep -a '✗\|FAIL\|Error' "logs/t313x26c-$TAG-base-$T.out" | head -5; fail "基底提交上 $T 红灯"; }
done
note "基底提交上六件相关单测全绿"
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
sig > "logs/t313x26c-$TAG-cache-before.md5"
note "tick 缓存基础包指纹（跑前）：$(wc -l < "logs/t313x26c-$TAG-cache-before.md5") 个文件"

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
NOTE="T313 续二十六 续（方向四）：未火低活「活跃度门直通 + 买点最新一笔是卖出 + 过小的买单」引擎对拍实验臂——unfired_low_activity 的 policy 加 actFront:'pass'，激活清单末位追加 sell_tick_entry + tiny_entry_buy（对拍臂专用版本后缀 PT151-AB27 / FP80-AB27，不占正式版本号）；配置与现行全线基线逐键相同、只差代码提交；带 famous 卖出冻结（缺省口径）"
FB_IDS=()
stage() { # <对照id> <窗标签>
  local SRC_ID="$1" W="$2" B
  note "━━ 建行 $W（对照行的普通克隆；已有同名行则复用）"
  B=$(ensure "t313x26c-$TAG-selltick-$W" "$SRC_ID" "$W" 2>> "$SUM") || fail "$W 实验臂建行失败"
  node scripts/tmp-ab-rows-verify.cjs "$B" "$SRC_ID" 2>&1 | grep -a "VERIFY_OK\|VERIFY_FAIL\|FATAL" | cut -c1-260 | tee -a "$SUM"
  node scripts/tmp-ab-rows-verify.cjs "$B" "$SRC_ID" > /dev/null 2>&1 || fail "$W 建行核对不过"
  FB_IDS+=("$B")
  note "$W 建行完成 fb=$B（对照 $SRC_ID）"
}
stage "$CTRL_COLL" 金狗68 || exit 1
stage "$CTRL_W1" w1 || exit 1
stage "$CTRL_W2" w2 || exit 1
note "建行汇总：FB=${FB_IDS[*]}"
echo "T313X26C_IDS fb=${FB_IDS[*]}" >> "$SUM"

note "━━ 实验臂：git am 一个补丁（只落 182 本地）"
git am --3way "$PATCH" > "logs/t313x26c-$TAG-am.txt" 2>&1 || { git am --abort 2>/dev/null; tail -5 "logs/t313x26c-$TAG-am.txt"; fail "git am 失败"; }
[ "$(git rev-list --count "$SHA..HEAD")" = "1" ] || fail "git am 之后应有且只有 1 个提交（实际 $(git rev-list --count "$SHA..HEAD")）"
PSHA=$(git rev-parse HEAD)
[ -z "$(git status --short | grep -v '^??')" ] || fail "git am 之后工作树有已跟踪文件改动"
note "━━ 闸门 B：HEAD = 补丁提交 $PSHA；树内 PT151-AB27 / FP80-AB27、未火低活 policy 带 actFront:'pass'、激活清单五条臂（末两位 sell_tick_entry / tiny_entry_buy）、激活方都恰未火低活、67 → 69 门"
P=$(probe); echo "$P" | tee -a "$SUM"
echo "$P" | grep -qF 'PT=PT151-AB27 FP=FP80-AB27 UAF=pass UFEX=["act_low"] UFACT=["crowd_buy_in","rise_leg_absent","spike_end_entry","sell_tick_entry","tiny_entry_buy"] PASSN=17 MMARMS='"$MM8"' GATES=69 ONS=unfired_low_activity ONT=unfired_low_activity HAS=true' || fail "补丁提交的树内读数不对（期望 PT151-AB27 / FP80-AB27〔对拍臂后缀〕/ 未火低活 actFront=pass + 五条臂 / 激活方都恰一类 / 17 个直通类型 / 八条做市臂 / 69 门）"
node test/_test_unfired_af_pass.cjs > "logs/t313x26c-$TAG-patch-selftest.out" 2>&1 || { grep -a '✗\|FATAL' "logs/t313x26c-$TAG-patch-selftest.out" | head -8; fail "补丁提交上本桢单测红灯"; }
grep -a 'passed' "logs/t313x26c-$TAG-patch-selftest.out" | tail -1 | tee -a "$SUM"
grep -aq '21 passed, 0 failed' "logs/t313x26c-$TAG-patch-selftest.out" || fail "补丁提交上本桢单测不是 21 条全绿"
note "对拍臂不同步其余钉版本的既有测试（落地时同步）——闸门 B 只跑本案单测"

note "━━ 实验臂三窗串行跑批（HEAD=补丁提交；横幅须含 PT151-AB27 与主包 v112）"
EXPECT_FP=FP80-AB27 bash scripts/tmp-run-backtests-serial.sh "$PSHA" "t313x26c-$TAG" 2400 PT151-AB27 v112 "${FB_IDS[0]}" "${FB_IDS[1]}" "${FB_IDS[2]}"
RC=$?
cp "logs/run-serial-t313x26c-$TAG-summary.txt" "logs/t313x26c-$TAG-all-run.txt" 2>/dev/null || true
git tag -f "ab/t313x26c-$TAG" "$PSHA" > /dev/null 2>&1 || true
git checkout -q --detach "$SHA" || fail "工作树切回基底提交失败"
note "补丁提交 $PSHA 已打本地标签 ab/t313x26c-$TAG；工作树切回基底 $(git rev-parse --short HEAD)"
sig > "logs/t313x26c-$TAG-cache-after.md5"
if ! cmp -s "logs/t313x26c-$TAG-cache-before.md5" "logs/t313x26c-$TAG-cache-after.md5"; then note "⚠ tick 缓存在跑批期间被改写（跑前跑后指纹不同）——两臂可能不是同一份 tick 数据，判读前先核对"; diff "logs/t313x26c-$TAG-cache-before.md5" "logs/t313x26c-$TAG-cache-after.md5" | head -10 | tee -a "$SUM"; else note "tick 缓存指纹跑前跑后相同（两臂同一份 tick 数据）"; fi
[ "$RC" = "0" ] || fail "实验臂跑批失败（见 logs/t313x26c-$TAG-all-run.txt）"
note "━━ 核对：两臂 famous_hold 拦截都 > 0（缺省带冻结）；两条臂拒因行 对照 0、实验臂 w1 / w2 > 0；活跃度门拒买行 对照有、实验臂只剩别的类型"
i=0
for ID in "$CTRL_COLL" "$CTRL_W1" "$CTRL_W2"; do L=$(ls -t logs/experiment-${ID}-*.log | head -1); N=$(grep -ac 'factor_gate_sell_tick_entry|factor_gate_tiny_entry_buy' "$L"); [ "$N" = "0" ] || fail "对照臂 $ID 的日志里出现了两条臂的拒因 $N 行"; echo "CTRL_LOG $ID famous_hold拦截=$(grep -ac '因子卖出过滤拦截（famous_hold）' "$L") 活跃度门拒买行=$(grep -ac '拒 act_front_low' "$L") 两臂拒因行=$N" | tee -a "$SUM"; i=$((i+1)); done
for ID in "${FB_IDS[0]}" "${FB_IDS[1]}" "${FB_IDS[2]}"; do L=$(ls -t logs/experiment-${ID}-*.log | head -1); echo "FB_LOG $ID famous_hold拦截=$(grep -ac '因子卖出过滤拦截（famous_hold）' "$L") 活跃度门拒买行=$(grep -ac '拒 act_front_low' "$L") 卖单臂拒因行=$(grep -ac 'factor_gate_sell_tick_entry' "$L") 小额臂拒因行=$(grep -ac 'factor_gate_tiny_entry_buy' "$L") ERROR=$(grep -ac '\[ERROR\]' "$L") 落库失败=$(grep -ac '落库失败' "$L") 因子门异常=$(grep -ac '因子门异常' "$L")" | tee -a "$SUM"; done
node scripts/tmp-round-pnl.cjs "$CTRL_COLL" "${FB_IDS[0]}" "$CTRL_W1" "${FB_IDS[1]}" "$CTRL_W2" "${FB_IDS[2]}" --by-type > "logs/t313x26c-$TAG-bytype.txt" 2>&1
node scripts/tmp-noconv-tokens.cjs "$CTRL_COLL" "${FB_IDS[0]}" "$CTRL_W1" "${FB_IDS[1]}" "$CTRL_W2" "${FB_IDS[2]}" > "logs/t313x26c-$TAG-tokens.txt" 2>&1
node scripts/tmp-round-pnl.cjs "$CTRL_COLL" "${FB_IDS[0]}" "$CTRL_W1" "${FB_IDS[1]}" "$CTRL_W2" "${FB_IDS[2]}" > "logs/t313x26c-$TAG-roundpnl.txt" 2>&1
note "分类型表 logs/t313x26c-$TAG-bytype.txt｜逐票 logs/t313x26c-$TAG-tokens.txt（TOKENS_RESULT 行数 $(grep -ac 'TOKENS_RESULT=' "logs/t313x26c-$TAG-tokens.txt")）｜回合盈亏 logs/t313x26c-$TAG-roundpnl.txt"

note "━━ 审计取数（audit.cjs，只读）：对照 → $AUDIT_BASE｜实验 → ${AUDIT_BASE}-fb"
mkdir -p "$AUDIT_BASE" "${AUDIT_BASE}-fb"
audit() { # <实验id> <缓存目录> <输出目录> <窗>
  local O; O="logs/t313x26c-$TAG-audit-$(basename "$3")-$4.out"
  RJ_ROOT="$WT" node scripts/mm-gate-audit/audit.cjs "$1" "$2" "$3/audit-$4.jsonl.gz" > "$O" 2>&1 || { tail -3 "$O" | tee -a "$SUM"; fail "审计取数失败：$1"; }
  grep -a 'AUDIT_OK\|FATAL' "$O" | tail -1 | cut -c1-300 | tee -a "$SUM"
}
audit "$CTRL_COLL" "$CACHE_COLL" "$AUDIT_BASE" coll
audit "$CTRL_W1" "$CACHE_W1" "$AUDIT_BASE" w1
audit "$CTRL_W2" "$CACHE_W2" "$AUDIT_BASE" w2
audit "${FB_IDS[0]}" "$CACHE_COLL" "${AUDIT_BASE}-fb" coll
audit "${FB_IDS[1]}" "$CACHE_W1" "${AUDIT_BASE}-fb" w1
audit "${FB_IDS[2]}" "$CACHE_W2" "${AUDIT_BASE}-fb" w2
ls -la "$AUDIT_BASE" "${AUDIT_BASE}-fb" | tee -a "$SUM"
note "对拍结束 rc=0"
echo "T313X26C_DONE $TAG rc=0" >> "$SUM"
