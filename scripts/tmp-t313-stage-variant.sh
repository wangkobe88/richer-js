#!/bin/bash
# T313 续十：同一提交上重跑对照臂与实验臂（干净的单变量对拍）。金狗集合 + 两个 36h 窗，严格串行。
#   为什么要有它：12-08 跑的 not10 对照臂与今天的实验臂之间隔着两天的别的改动（至少 famous 名单变了——
#   小鼠航天员在两臂里买入时刻相同、盈亏不同，差在 famous_hold 拦不拦卖）。对照臂必须在同一提交上重跑。
#   两臂都从 not10 三实验克隆（集合 4a6f663f / w1 4da72246 / w2 c45de7ca），沿用包 t313-a2g80f20-b70-cd3、
#   同触发判据；两臂只差注册表 policy 的 factorCheckArmActivate。
# 用法（182，对拍工作树 /home/ubuntu/richer-js-t313a）：
#   setsid nohup bash scripts/tmp-t313-stage-variant.sh <变体> <实验名标签> <须是 HEAD 祖先的提交> <期望激活臂,逗号分隔> [点位类型激活表,逗号分隔] > logs/t313-stage-<标签>.out 2>&1 &
#   第 5 参（可选，T313 续十三 续二 起）：给了就在克隆时带 --point-types（只激活列出的类型，须含 normal）——对拍「只差实验 config.pointTypes」
#   的实验级开关（如关掉某个点位类型）；★存量实验大多带显式激活表，只改注册表缺省对它们不生效，要关某类型必须动这张表。
#   例：… a2g80f20_sp110_b70_not10 NOT10_R <perf-fix sha> mm_heavy_sell_pressure,mm_notorious_holder
#       … a2g80f20_sp110_b70_not10_bd NOT10_BD_R <perf-fix sha> mm_heavy_sell_pressure,mm_notorious_holder,mm_big_buyer_dumping
# 闸门（红线 15）：指定提交是 HEAD 的祖先 ∧ 树内打印并断言 FP 版本 / 臂注册 / FA 两键 / 性能修复标记 ∧
#   回归单测全绿 ∧ 补丁后激活清单逐字。
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$WT" || exit 1
mkdir -p logs
V="$1"; TAG="$2"; ANCESTOR="$3"; ARMS_CSV="$4"; PTCSV="${5:-}"
[ -n "$V" ] && [ -n "$TAG" ] && [ -n "$ANCESTOR" ] && [ -n "$ARMS_CSV" ] || { echo "用法：tmp-t313-stage-variant.sh <变体> <实验名标签> <须是 HEAD 祖先的提交> <期望激活臂,逗号分隔>"; exit 1; }
PACK="t313-a2g80f20-b70-cd3"
DESC="T313 续十：not10 + 大单钱包已开始出货臂 mm_big_buyer_dumping 的单变量对拍（同一提交重跑对照臂）；变体 $V；标签 $TAG${PTCSV:+；点位类型激活表=$PTCSV}"
SUM="logs/t313-stage-$TAG-summary.txt"
rm -f "$SUM"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }
fail() { note "FAIL $*"; echo "STAGE_VARIANT_DONE $TAG rc=1" >> "$SUM"; exit 1; }

note "━━ 闸门① 工作树已跟踪文件干净（注册表补丁除外）；HEAD 含指定提交 $ANCESTOR"
git checkout -q -- src/market-analysis/point-type-router.js 2>/dev/null || true   # 先清掉上一次对拍留下的注册表补丁
OTHER=$(git status --short | grep -v '^??' || true)
[ -z "$OTHER" ] || fail "工作树有已跟踪文件改动: $OTHER"
git merge-base --is-ancestor "$ANCESTOR" HEAD || fail "HEAD $(git rev-parse --short HEAD) 不含指定提交 $ANCESTOR"

note "━━ 闸门② 树内版本断言（FP75 / PT143 / 出货臂 + 前期买家已跑光臂注册 / 信念坑已关闭〔PT143 active:false〕/ 冷寂坑激活清单 / FA 两键 / 性能修复标记）"
node -e "
const FP=require('./src/market-analysis/factor-pre-buy-check.js');
const r=require('./src/market-analysis/point-type-router.js');
const FA=require('./src/services/FourMemeFactorAggregator.js');
const keys=new FA({},null).getFactorKeys();
const armed=(id)=>((r.POINT_TYPES.find(t=>t.id===id)||{}).policy||{}).factorCheckArmActivate||[];
const conv=r.POINT_TYPES.find(t=>t.id==='famous_conviction_pit')||{};
const ok=FP.FACTOR_PREBUY_VERSION==='FP75'&&r.POINT_TYPE_VERSION==='PT143'&&conv.active===false
  &&!!FP.GATE_ARM_CODES.mm_big_buyer_dumping&&FP.ACTIVATION_ONLY_ARM_CODES.has('mm_big_buyer_dumping')
  &&FP.MM_BIG_BUYER_DUMP_MIN_BNB===1.5&&FP.MM_BIG_BUYER_DUMP_MAX_LAST_SELL_SEC===10
  &&!!FP.GATE_ARM_CODES.prior_buyers_gone&&FP.ACTIVATION_ONLY_ARM_CODES.has('prior_buyers_gone')
  &&FP.PRIOR_BUYERS_GONE_MAX_HOLD_PCT===25&&FP.PRIOR_BUYERS_GONE_DECENT_BNB===0.03&&FP.PRIOR_BUYERS_GONE_MIN_WALLETS===5
  &&JSON.stringify(armed('famous_conviction_pit'))==='[\"prior_buyers_gone\"]'&&JSON.stringify(armed('famous_holder_cold_pit'))==='[\"prior_buyers_gone\"]'
  &&keys.has('dumpingBuyerMaxBuyBnb')&&keys.has('dumpingBuyerLastSellSec')
  &&typeof FA.prototype._dumpTouch==='function'&&typeof FA.prototype._dumpScan==='function';
console.log('VERSION_CHECK HEAD='+process.argv[1]+' FP='+FP.FACTOR_PREBUY_VERSION+' PT='+r.POINT_TYPE_VERSION
  +' gates='+Object.keys(FP.GATE_ARM_CODES).length+' armLines='+FP.MM_BIG_BUYER_DUMP_MIN_BNB+'/'+FP.MM_BIG_BUYER_DUMP_MAX_LAST_SELL_SEC
  +' goneLines='+FP.PRIOR_BUYERS_GONE_DECENT_BNB+'/'+FP.PRIOR_BUYERS_GONE_MIN_WALLETS+'/'+FP.PRIOR_BUYERS_GONE_MAX_HOLD_PCT
  +' convictionActive='+conv.active+' conviction='+JSON.stringify(armed('famous_conviction_pit'))+' coldPit='+JSON.stringify(armed('famous_holder_cold_pit'))
  +' faKeys='+(keys.has('dumpingBuyerMaxBuyBnb')&&keys.has('dumpingBuyerLastSellSec'))+' perfFix='+(typeof FA.prototype._dumpTouch==='function'));
process.exit(ok?0:3);
" "$(git rev-parse --short HEAD)" || fail "树内版本断言不过（FP75 / PT143 / 两臂注册 / 信念坑已关闭 / 冷寂坑激活 / 性能修复标记 _dumpTouch）"

note "━━ 闸门③ 回归单测（树内）"
for t in _test_prior_buyers_gone_arm _test_famous_conviction_pit _test_point_type_router _test_factor_gate_categories _test_mm_big_buyer_dumping_arm _test_fa_factor_map_hot_path _test_mm_giant_buy_block_arm _test_mm_notorious_holder_arm _test_mm_heavy_sell_pressure_arm _test_gate_layer _test_factor_prebuy_check _test_fourmeme_fa_factors; do
  node "test/$t.cjs" > "logs/t313-$TAG-$t.out" 2>&1 || fail "回归单测红：$t"
done
note "回归单测 12 件全绿"

note "━━ 注册表补丁 $V"
node scripts/tmp-t313-patch-registry.cjs "$V" > "logs/t313-patch-$V-$TAG.out" 2>&1 || { tail -3 "logs/t313-patch-$V-$TAG.out"; fail "注册表补丁 $V"; }
grep -aq 'FACTOR_PREBUY_VERSION=FP75' "logs/t313-patch-$V-$TAG.out" || fail "补丁输出里 FP 不是 FP75"
grep -aq 'POINT_TYPE_VERSION=PT143' "logs/t313-patch-$V-$TAG.out" || fail "补丁输出里 PT 不是 PT143"
ARMS_JSON=$(node -e "console.log(JSON.stringify(process.argv[1].split(',')))" "$ARMS_CSV")
node -e "
const mm=require('./src/market-analysis/point-type-router.js').POINT_TYPES.find(t=>t.id==='market_maker_rhythm_pit');
const a=JSON.stringify(mm.policy.factorCheckArmActivate);
console.log('POLICY_CHECK activate='+a+' active='+mm.active+' expect='+process.argv[1]);
process.exit(a===process.argv[1]?0:4);
" "$ARMS_JSON" || fail "补丁后激活清单 ≠ 期望（$ARMS_JSON）"
note "注册表补丁生效：激活清单 = $ARMS_JSON"

run_one() { # <tag> <基底 not10 expId> <实验名> <超时秒>
  local T="$1" BASE="$2" NAME="$3" TO="$4" OUT ID RC=0
  note "━━ $T 开始（克隆 not10 基底 $BASE，沿用包 $PACK）"
  OUT=$(node scripts/clone-experiment.cjs --src "$BASE" --name "$NAME" --desc "$DESC" ${PTCSV:+--point-types "$PTCSV"} 2>&1) || { echo "$OUT" | tail -5 | tee -a "$SUM"; note "FAIL $T 克隆"; return 1; }
  ID=$(echo "$OUT" | grep -a '^NEW_ID=' | tail -1 | cut -d= -f2)
  [ -n "$ID" ] || { echo "$OUT" | tail -5 | tee -a "$SUM"; note "FAIL $T 克隆无 NEW_ID"; return 1; }
  # 带了 --point-types：克隆后、起跑前核对产物的有效激活表（★要在 ID 取到之后再查——首版把核对放在取 ID 之前，
  #   set -u 下 ID 未绑定直接判失败，白建三条从未起跑的实验行）
  if [ -n "$PTCSV" ]; then
    node scripts/tmp-noconv-exptypes.cjs "$ID" "$PTCSV" > "logs/t313-$TAG-$T-exptypes.out" 2>&1 || { grep -a '^EXP_POINTTYPES' "logs/t313-$TAG-$T-exptypes.out" | tee -a "$SUM"; note "FAIL $T 克隆产物的点位类型激活表 ≠ 期望（实验 $ID 未起跑）"; return 1; }
    grep -a '^EXP_POINTTYPES' "logs/t313-$TAG-$T-exptypes.out" | tee -a "$SUM"
  fi
  note "$T 实验=$ID 名称=$NAME 包=$PACK"
  bash scripts/tmp-t313-run-one.sh "$ID" "$PACK" "$TO" > "logs/t313-run-$TAG-$T.out" 2>&1 || RC=$?
  cat "logs/t313-done-$ID.txt" 2>/dev/null | tee -a "$SUM"
  note "$T 跑批器退出码=$RC"
  return $RC
}

RC=0
run_one coll 4a6f663f-09ce-4e34-bf18-add73fef2234 "t313B70_CD3_$TAG-金狗68" 1800 || RC=1
run_one w1 4da72246-43c0-454d-86f6-cfca28fba14d "t313B70_CD3_$TAG-w1-36h-1205-1206" 3600 || RC=1
run_one w2 c45de7ca-63d0-4ce9-a3cb-57c04ff3df94 "t313B70_CD3_$TAG-w2-36h-1206-1208" 3600 || RC=1
note "T313 续十 对拍结束 variant=$V rc=$RC"
echo "STAGE_VARIANT_DONE $TAG rc=$RC" >> "$SUM"
exit "$RC" # 任一窗失败退出码非 0（此前无论成败都返回 0，编排器读不到失败）
