#!/bin/bash
# T313 续二十七 对拍：「做市买点帧门·短时突拉后流动性消减」显式激活臂 mm_burst_then_dry 落地 main 之前的验收
#   （maxBlockBuyBnb>=1.41 ∧ postPeakLiqPct<15：一个区块的买入总额把价格短时顶上去、峰值那一秒之后每一秒的成交额只剩峰值的不到 15%——
#    突拉之后买盘没跟上；2026-12-11 用户看完 LOOP 0xbea9b8e531b1e09f136fdae080915b688d5f7777 的买点后「A/B 同时满足我认为就是一个短时间上涨后流动性消减，
#    把 A/B 同时满足 落成一个门吧」；PT149 → PT151、FP79 → FP80，普通做市币激活清单七条 → 八条）。
#   ★两臂只差代码提交：对照 = 现行全线基线（PT149 / FP79；已跑过、不重跑）；实验 = 基线的普通克隆 + 一个补丁提交（git am，只落 182 本地）。
#   ★带 famous 卖出冻结（缺省口径）。
# 用法（182 对拍工作树，HEAD = 基底提交〔origin/main 当前提交〕、已跟踪文件干净、补丁与脚本都放在工作树之外）：
#   AB_WT=/home/ubuntu/richer-js-x27 setsid nohup bash /home/ubuntu/tmp-t313x27-ab.sh <基底提交全 sha> <标签> <补丁> > /home/ubuntu/t313x27-ab-<标签>.out 2>&1 &
#   新工作树要先备好：node_modules / config/.env 软链主树、data/tick-cache/backtest/ 下三个窗的缓存从别的对拍工作树拷过来（tick 缓存按工作树路径找）；对照行日志见下方 CTRL_LOG_DIR
# 闸门 A：HEAD == 基底提交 ∧ 已跟踪文件干净 ∧ 树内 PT149 / FP79 ∧ 普通做市币七条臂 ∧ 没有任何类型激活本臂 ∧ 显式激活臂集不含本臂 ∧ 66 门
#        ∧ 基底上六件相关单测全绿 ∧ 树内没有别的引擎进程 ∧ 对照三行在场且带数据
# 建行：三窗各一条实验行 = 对照行的普通克隆；逐键核对配置与对照行相同（tmp-ab-rows-verify.cjs）；可重入（按名字复用已建的行）
# 闸门 B（实验跑之前）：git am 之后恰 1 个提交 ∧ 树内 PT151 / FP80 ∧ 普通做市币八条臂（末位本臂）∧ 激活面恰普通做市币一类 ∧ 67 门
#        ∧ 本臂单测 38 条 + 七件相关单测全绿
# 跑批：tmp-run-backtests-serial.sh（EXPECT_FP=FP80 + 引擎横幅须含 PT151 与主包 v112 + 完整性三条）
# 收尾：补丁提交打本地标签 ab/t313x27-bd-<标签> 后工作树切回基底提交；tick 缓存跑前跑后指纹相同；日志核对（对照臂没有本臂的拒因行、实验臂有；两臂 famous_hold 拦截 > 0）；
#       输出分类型表与逐票取数；六个实验各出一份审计取数（audit.cjs：对照 → <审计目录>/audit-<窗>.jsonl.gz、实验 → <审计目录>-fb/audit-<窗>.jsonl.gz）。
set -uo pipefail
WT="${AB_WT:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$WT" || exit 1
mkdir -p logs
SHA="${1:-}"; TAG="${2:-}"; PATCH="${3:-}"; AUDIT_BASE="${4:-/home/ubuntu/mm-audit-20261211-x27}"
[ -n "$SHA" ] && [ -n "$TAG" ] && [ -n "$PATCH" ] || { echo "用法：tmp-t313x27-ab.sh <基底提交全 sha> <标签> <补丁> [审计输出目录（实验臂另存 <目录>-fb）]"; exit 1; }
[ -f "$PATCH" ] || { echo "补丁文件不存在：$PATCH"; exit 1; }
[ "$(wc -c < "$PATCH")" -gt 1000 ] || { echo "补丁文件太小（$PATCH：$(wc -c < "$PATCH") 字节）——上传可能不完整"; exit 1; }
SUM="logs/t313x27-$TAG-summary.txt"; rm -f "$SUM"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }
fail() { note "FAIL $*"; echo "T313X27_DONE $TAG rc=1" >> "$SUM"; exit 1; }
ARM=mm_burst_then_dry
MM7="mm_heavy_sell_pressure,mm_notorious_holder,mm_giant_buy_block,mm_big_buyer_dumping,mm_pure_pair_share,mm_fast_block_pull,mm_pulse_leg"
MM8="$MM7,mm_burst_then_dry"
# 对照 = 现行全线基线（PT149 / FP79：七条做市门臂 + 持续上涨家族大单买入臂 + 参与密度低臂）
#   对照行的引擎日志在跑它们的那个对拍工作树里（缺省 t313a 的 logs/）——收尾核对按 CTRL_LOG_DIR 找；对照行换了工作树跑时用环境变量指过去
CTRL_LOG_DIR="${CTRL_LOG_DIR:-/home/ubuntu/richer-js-t313a/logs}"
CTRL_COLL=e9fddad2-cee8-489f-91de-b0805111f2c3
CTRL_W1=717c5a3e-66e5-4024-bfbb-ecf915503cc6
CTRL_W2=4c19b194-db11-48ff-a92b-263e4b8dfb5b
CACHE_COLL=data/tick-cache/backtest/case-afd3c34f-19d7-431a-a13f-19d94f9aab0c
CACHE_W1=data/tick-cache/backtest/win-20261205t031914000z_20261207t000000000z
CACHE_W2=data/tick-cache/backtest/win-20261207t000000000z_20261208t160000000z
probe() { node -e "
const R=require('./src/market-analysis/point-type-router.js');const FP=require('./src/market-analysis/factor-pre-buy-check.js');
const mm=R.POINT_TYPES.find(t=>t.id==='market_maker_regular_pit');
const arms=id=>((R.POINT_TYPES.find(t=>t.id===id)||{}).policy||{}).factorCheckArmActivate||[];
const on=R.POINT_TYPES.filter(t=>(arms(t.id)||[]).includes('$ARM')).map(t=>t.id);
console.log('PROBE PT='+R.POINT_TYPE_VERSION+' FP='+FP.FACTOR_PREBUY_VERSION+' MMARMS='+(mm.policy.factorCheckArmActivate||[]).join(',')+' MMN='+(mm.policy.factorCheckArmActivate||[]).length
 +' ON='+on.join(',')+' HAS='+FP.ACTIVATION_ONLY_ARM_CODES.has('$ARM')+' STEADYN='+arms('steady_trend_climb').length+' SMARTN='+arms('smart_money_trend_climb').length+' WKN='+arms('suspected_weak_zhuang').length
 +' OLDMM='+(arms('market_maker_rhythm_pit')||[]).length+' GATES='+Object.keys(FP.GATE_ARM_CODES).length);
" 2>/dev/null | grep -a '^PROBE PT=' | tail -1; }
sig() { # tick 缓存指纹（跑前跑后各取一次）：只取基础包 *.jsonl.gz——窗内 tick 全在基础包里（建包后不改写）；增量侧车 *.delta.jsonl 不进指纹
  for D in "$CACHE_COLL" "$CACHE_W1" "$CACHE_W2"; do for F in "$D"/*.jsonl.gz; do [ -f "$F" ] && md5sum "$F"; done; done | sed "s#$PWD/##"
}
busy() { # 树内没有别的引擎进程（按进程 cwd 判，不用 pgrep -f 路径——ssh 外壳命令行里会出现这个路径）
  for p in $(pgrep -f "node .*main.js start-experiment|node .*run-engine.js" || true); do
    CWD=$(readlink "/proc/$p/cwd" 2>/dev/null || true)
    case "$CWD" in "$WT"*) fail "对拍工作树里有别的引擎进程 pid=$p";; esac
  done
}

note "━━ 闸门 A：HEAD == 基底提交；已跟踪文件干净；树内 PT149 / FP79、普通做市币七条臂、没有任何类型激活本臂、66 门"
[ -z "$(git status --short | grep -v '^??')" ] || fail "工作树有已跟踪文件改动：$(git status --short | grep -v '^??' | head -5)"
[ "$(git rev-parse HEAD)" = "$SHA" ] || fail "HEAD $(git rev-parse HEAD) ≠ 基底 $SHA"
P=$(probe); echo "$P" | tee -a "$SUM"
echo "$P" | grep -qF 'PT=PT149 FP=FP79 MMARMS='"$MM7"' MMN=7 ON= HAS=false STEADYN=17 SMARTN=16 WKN=16 OLDMM=0 GATES=66' || fail "基底提交的树内读数不对（期望 PT149 / FP79 / 七条做市臂 / 没有类型激活本臂 / 66 门）"
for T in _test_point_type_router _test_fp_arm_add_mix _test_gate_layer _test_mm_pull_speed_arms _test_steady_low_density_arm _test_mm_regular_type; do
  node test/$T.cjs > "logs/t313x27-$TAG-base-$T.out" 2>&1 || { grep -a '✗\|FAIL\|Error' "logs/t313x27-$TAG-base-$T.out" | head -5; fail "基底提交上 $T 红灯"; }
done
note "基底提交上六件相关单测全绿"
busy
# 对照行在场且带数据（BUY 信号行 >= 100）——对照不重跑，先确认它们就是跑过的那三个
for ID in "$CTRL_COLL" "$CTRL_W1" "$CTRL_W2"; do
  N=$(node -e "
require('dotenv').config({path:'config/.env'});const {dbManager}=require('./src/services/dbManager.js');const db=dbManager.getClient();
db.from('strategy_signals').select('id',{count:'exact',head:true}).eq('experiment_id','$ID').eq('signal_type','BUY').then(r=>{console.log('N='+(r.count===null?'ERR':r.count));process.exit(0);}).catch(e=>{console.log('N=ERR');process.exit(0);});" 2>/dev/null | grep -a '^N=' | tail -1)
  echo "CTRL $ID BUY 信号行 $N" | tee -a "$SUM"
  case "$N" in N=ERR) fail "对照行 $ID 信号行数查询失败";; esac
  [ "${N#N=}" -ge 100 ] 2>/dev/null || fail "对照行 $ID BUY 信号行数不对（$N，期望 >= 100）——对照实验不是跑过的那三个"
done
sig > "logs/t313x27-$TAG-cache-before.md5"
note "tick 缓存基础包指纹（跑前）：$(wc -l < "logs/t313x27-$TAG-cache-before.md5") 个文件"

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
NOTE="T313 续二十七：普通做市币「短时突拉后流动性消减」显式激活臂（maxBlockBuyBnb>=1.41 ∧ postPeakLiqPct<15——一个区块的买入总额把价格短时顶上去、峰值那一秒之后每一秒的成交额只剩峰值的不到 15%）落地前的验收对拍实验臂；仅普通做市币一个类型激活（七条 → 八条）；配置与现行全线基线逐键相同、只差代码提交；带 famous 卖出冻结（缺省口径）"
FB_IDS=()
stage() { # <对照id> <窗标签>
  local SRC_ID="$1" W="$2" B
  note "━━ 建行 $W（对照行的普通克隆；已有同名行则复用）"
  B=$(ensure "t313x27-$TAG-bd-$W" "$SRC_ID" "$W" 2>> "$SUM") || fail "$W 实验臂建行失败"
  node scripts/tmp-ab-rows-verify.cjs "$B" "$SRC_ID" 2>&1 | grep -a "VERIFY_OK\|VERIFY_FAIL\|FATAL" | cut -c1-260 | tee -a "$SUM"
  node scripts/tmp-ab-rows-verify.cjs "$B" "$SRC_ID" > /dev/null 2>&1 || fail "$W 建行核对不过"
  FB_IDS+=("$B")
  note "$W 建行完成 fb=$B（对照 $SRC_ID）"
}
stage "$CTRL_COLL" 金狗68 || exit 1
stage "$CTRL_W1" w1 || exit 1
stage "$CTRL_W2" w2 || exit 1
note "建行汇总：FB=${FB_IDS[*]}"
echo "T313X27_IDS fb=${FB_IDS[*]}" >> "$SUM"

note "━━ 实验臂：git am 一个补丁（只落 182 本地）"
git am --3way "$PATCH" > "logs/t313x27-$TAG-am.txt" 2>&1 || { git am --abort 2>/dev/null; tail -5 "logs/t313x27-$TAG-am.txt"; fail "git am 失败"; }
[ "$(git rev-list --count "$SHA..HEAD")" = "1" ] || fail "git am 之后应有且只有 1 个提交（实际 $(git rev-list --count "$SHA..HEAD")）"
PSHA=$(git rev-parse HEAD)
[ -z "$(git status --short | grep -v '^??')" ] || fail "git am 之后工作树有已跟踪文件改动"
note "━━ 闸门 B：HEAD = 补丁提交 $PSHA；树内 PT151 / FP80、普通做市币八条臂（末位本臂）、激活面恰普通做市币一类、67 门"
P=$(probe); echo "$P" | tee -a "$SUM"
echo "$P" | grep -qF 'PT=PT151 FP=FP80 MMARMS='"$MM8"' MMN=8 ON=market_maker_regular_pit HAS=true STEADYN=17 SMARTN=16 WKN=16 OLDMM=0 GATES=67' || fail "补丁提交的树内读数不对（期望 PT151 / FP80 / 八条做市臂〔末位本臂〕/ 只有普通做市币激活 / 67 门）"
node test/_test_mm_burst_then_dry_arm.cjs > "logs/t313x27-$TAG-patch-selftest.out" 2>&1 || { grep -a '✗\|FATAL' "logs/t313x27-$TAG-patch-selftest.out" | head -8; fail "补丁提交上本臂单测红灯"; }
grep -a '通过' "logs/t313x27-$TAG-patch-selftest.out" | tail -1 | tee -a "$SUM"
grep -aq '38 通过，0 失败' "logs/t313x27-$TAG-patch-selftest.out" || fail "补丁提交上本臂单测不是 38 条全绿"
for T in _test_point_type_router _test_fp_arm_add_mix _test_gate_layer _test_mm_pull_speed_arms _test_steady_low_density_arm _test_mm_regular_type _test_factor_gate_categories; do node test/$T.cjs > /dev/null 2>&1 || fail "补丁提交上 $T 红灯"; done
note "补丁提交上七件相关单测全绿"

note "━━ 实验臂三窗串行跑批（HEAD=补丁提交；横幅须含 PT151 与主包 v112）"
EXPECT_FP=FP80 bash scripts/tmp-run-backtests-serial.sh "$PSHA" "t313x27-$TAG-bd" 2400 PT151 v112 "${FB_IDS[0]}" "${FB_IDS[1]}" "${FB_IDS[2]}"
RC=$?
cp "logs/run-serial-t313x27-$TAG-bd-summary.txt" "logs/t313x27-$TAG-all-run.txt" 2>/dev/null || true
git tag -f "ab/t313x27-bd-$TAG" "$PSHA" > /dev/null 2>&1 || true
git checkout -q --detach "$SHA" || fail "工作树切回基底提交失败"
note "补丁提交 $PSHA 已打本地标签 ab/t313x27-bd-$TAG；工作树切回基底 $(git rev-parse --short HEAD)"
sig > "logs/t313x27-$TAG-cache-after.md5"
if ! cmp -s "logs/t313x27-$TAG-cache-before.md5" "logs/t313x27-$TAG-cache-after.md5"; then note "⚠ tick 缓存在跑批期间被改写（跑前跑后指纹不同）——两臂可能不是同一份 tick 数据，判读前先核对"; diff "logs/t313x27-$TAG-cache-before.md5" "logs/t313x27-$TAG-cache-after.md5" | head -10 | tee -a "$SUM"; else note "tick 缓存指纹跑前跑后相同（两臂同一份 tick 数据）"; fi
[ "$RC" = "0" ] || fail "实验臂跑批失败（见 logs/t313x27-$TAG-all-run.txt）"
note "━━ 核对：对照臂日志里没有本臂的拒因行、实验臂里有；两臂 famous_hold 拦截都 > 0（缺省带冻结）；实验臂完整性三条为 0"
i=0
# ⚠对照行是在别的对拍工作树（缺省 t313a）里跑的——本工作树的 logs/ 里没有它们的日志：先找本工作树、找不到再找 CTRL_LOG_DIR
#   （首版直接 ls 本工作树：日志不存在 → 拒因行数为空 → 被当成「对照臂出现了本臂的拒因」而中止，回测都跑完了却没出分类型表与审计取数）
for ID in "$CTRL_COLL" "$CTRL_W1" "$CTRL_W2"; do L=$(ls -t logs/experiment-${ID}-*.log 2>/dev/null | head -1); [ -n "$L" ] || L=$(ls -t "$CTRL_LOG_DIR"/experiment-${ID}-*.log 2>/dev/null | head -1); [ -n "$L" ] || fail "找不到对照臂 $ID 的日志（本工作树与 $CTRL_LOG_DIR 都没有——对照行是在哪个工作树跑的就用 CTRL_LOG_DIR 指过去）"; N=$(grep -ac "factor_gate_$ARM" "$L"); [ "$N" = "0" ] || fail "对照臂 $ID 的日志里出现了本臂的拒因 $N 行"; echo "CTRL_LOG $ID famous_hold拦截=$(grep -ac '因子卖出过滤拦截（famous_hold）' "$L") 日志=$L" | tee -a "$SUM"; i=$((i+1)); done
for ID in "${FB_IDS[0]}" "${FB_IDS[1]}" "${FB_IDS[2]}"; do L=$(ls -t logs/experiment-${ID}-*.log | head -1); echo "FB_LOG $ID 本臂拒因行=$(grep -ac "factor_gate_$ARM" "$L") famous_hold拦截=$(grep -ac '因子卖出过滤拦截（famous_hold）' "$L") ERROR=$(grep -ac '\[ERROR\]' "$L") 落库失败=$(grep -ac '落库失败' "$L") 因子门异常=$(grep -ac '因子门异常' "$L")" | tee -a "$SUM"; done
[ "$(grep -ac "factor_gate_$ARM" "$(ls -t logs/experiment-${FB_IDS[1]}-*.log | head -1)")" -ge 1 ] || fail "窗口一实验臂日志里没有本臂的拒因行（静态预期至少 2：LOOP / 小股东）——先怀疑代码版本"
[ "$(grep -ac "factor_gate_$ARM" "$(ls -t logs/experiment-${FB_IDS[2]}-*.log | head -1)")" -ge 1 ] || fail "窗口二实验臂日志里没有本臂的拒因行（静态预期至少 3）——先怀疑代码版本"
node scripts/tmp-round-pnl.cjs "$CTRL_COLL" "${FB_IDS[0]}" "$CTRL_W1" "${FB_IDS[1]}" "$CTRL_W2" "${FB_IDS[2]}" --by-type > "logs/t313x27-$TAG-bytype.txt" 2>&1
node scripts/tmp-noconv-tokens.cjs "$CTRL_COLL" "${FB_IDS[0]}" "$CTRL_W1" "${FB_IDS[1]}" "$CTRL_W2" "${FB_IDS[2]}" > "logs/t313x27-$TAG-tokens.txt" 2>&1
node scripts/tmp-round-pnl.cjs "$CTRL_COLL" "${FB_IDS[0]}" "$CTRL_W1" "${FB_IDS[1]}" "$CTRL_W2" "${FB_IDS[2]}" > "logs/t313x27-$TAG-roundpnl.txt" 2>&1
note "分类型表 logs/t313x27-$TAG-bytype.txt｜逐票 logs/t313x27-$TAG-tokens.txt（TOKENS_RESULT 行数 $(grep -ac 'TOKENS_RESULT=' "logs/t313x27-$TAG-tokens.txt")）｜回合盈亏 logs/t313x27-$TAG-roundpnl.txt"

note "━━ 审计取数（audit.cjs，只读）：对照 → $AUDIT_BASE｜实验 → ${AUDIT_BASE}-fb"
mkdir -p "$AUDIT_BASE" "${AUDIT_BASE}-fb"
audit() { # <实验id> <缓存目录> <输出目录> <窗>
  local O; O="logs/t313x27-$TAG-audit-$(basename "$3")-$4.out"
  RJ_ROOT="$WT" node scripts/mm-gate-audit/audit.cjs "$1" "$2" "$3/audit-$4.jsonl.gz" > "$O" 2>&1 || { tail -3 "$O" | tee -a "$SUM"; fail "审计取数失败：$1"; }
  grep -a 'AUDIT_OK\|FATAL' "$O" | tail -1 | cut -c1-300 | tee -a "$SUM"
}
audit "$CTRL_COLL" "$CACHE_COLL" "$AUDIT_BASE" coll
audit "$CTRL_W1" "$CACHE_W1" "$AUDIT_BASE" w1
audit "$CTRL_W2" "$CACHE_W2" "$AUDIT_BASE" w2
audit "${FB_IDS[0]}" "$CACHE_COLL" "$AUDIT_BASE-fb" coll
audit "${FB_IDS[1]}" "$CACHE_W1" "$AUDIT_BASE-fb" w1
audit "${FB_IDS[2]}" "$CACHE_W2" "$AUDIT_BASE-fb" w2
ls -la "$AUDIT_BASE" "$AUDIT_BASE-fb" | tee -a "$SUM"
note "对拍结束 rc=0"
echo "T313X27_DONE $TAG rc=0" >> "$SUM"
