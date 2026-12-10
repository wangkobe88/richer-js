#!/bin/bash
# T313 续十：not10 +「大单钱包已开始出货」臂 mm_big_buyer_dumping（FP74）——单变量对拍：金狗集合 + 两个 36h 窗，严格串行。
#   对照 = not10 三实验（集合 4a6f663f / w1 4da72246 / w2 c45de7ca），同包 t313-a2g80f20-b70-cd3、同触发判据；
#   本臂只差注册表 policy 的 factorCheckArmActivate 多一项 mm_big_buyer_dumping。
# 用法（182，对拍工作树 /home/ubuntu/richer-js-t313a）：
#   setsid nohup bash scripts/tmp-t313-stage-not10-bd.sh > logs/t313-stage-not10-bd.out 2>&1 &
# 闸门（红线 15）：本臂提交是 HEAD 的祖先 ∧ 树内打印并断言 FP 版本 / 臂注册 / 线值 ∧ 回归单测全绿 ∧ 补丁后激活清单逐字。
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$WT" || exit 1
mkdir -p logs
ARM_SHA="1de81d7b"        # 本臂提交（mm_big_buyer_dumping，FP74）
V="a2g80f20_sp110_b70_not10_bd"
PACK="t313-a2g80f20-b70-cd3"
DESC="T313 续十：not10 + 大单钱包已开始出货臂 mm_big_buyer_dumping（单笔买入>=1.5B 的钱包在那笔之后又卖出>=2笔且最近一笔距今<=10s）；对 not10 只差这一条臂"
SUM="logs/t313-stage-not10-bd-summary.txt"
rm -f "$SUM"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }
fail() { note "FAIL $*"; echo "STAGE_NOT10_BD_DONE rc=1" >> "$SUM"; exit 1; }

note "━━ 闸门① 工作树已跟踪文件干净（注册表补丁除外）"
git checkout -q -- src/market-analysis/point-type-router.js 2>/dev/null || true   # 先清掉上一次对拍留下的注册表补丁
OTHER=$(git status --short | grep -v '^??' || true)
[ -z "$OTHER" ] || fail "工作树有已跟踪文件改动: $OTHER"

note "━━ 闸门② HEAD 含本臂提交 $ARM_SHA + 树内版本断言"
git merge-base --is-ancestor "$ARM_SHA" HEAD || fail "HEAD $(git rev-parse --short HEAD) 不含本臂提交 $ARM_SHA"
node -e "
const FP=require('./src/market-analysis/factor-pre-buy-check.js');
const r=require('./src/market-analysis/point-type-router.js');
const ok=FP.FACTOR_PREBUY_VERSION==='FP74'&&!!FP.GATE_ARM_CODES.mm_big_buyer_dumping&&FP.ACTIVATION_ONLY_ARM_CODES.has('mm_big_buyer_dumping')
  &&FP.MM_BIG_BUYER_DUMP_MIN_BNB===1.5&&FP.MM_BIG_BUYER_DUMP_MAX_LAST_SELL_SEC===10&&FP.factorGateCategory('mm_big_buyer_dumping')==='dumping';
const FA=require('./src/services/FourMemeFactorAggregator.js');
const keys=new FA({},null).getFactorKeys();
const k2=keys.has('dumpingBuyerMaxBuyBnb')&&keys.has('dumpingBuyerLastSellSec');
console.log('VERSION_CHECK HEAD=$(git rev-parse --short HEAD) FP='+FP.FACTOR_PREBUY_VERSION+' PT='+r.POINT_TYPE_VERSION+' gates='+Object.keys(FP.GATE_ARM_CODES).length
  +' armLines='+FP.MM_BIG_BUYER_DUMP_MIN_BNB+'/'+FP.MM_BIG_BUYER_DUMP_MAX_LAST_SELL_SEC+' faKeys='+k2);
process.exit(ok&&k2?0:3);
" || fail "树内版本断言不过"

note "━━ 闸门③ 回归单测（树内）"
for t in _test_mm_big_buyer_dumping_arm _test_mm_giant_buy_block_arm _test_mm_notorious_holder_arm _test_mm_heavy_sell_pressure_arm _test_gate_layer _test_factor_prebuy_check _test_fourmeme_fa_factors; do
  node "test/$t.cjs" > "logs/t313-not10-bd-$t.out" 2>&1 || fail "回归单测红：$t"
done
note "回归单测 7 件全绿"

note "━━ 注册表补丁 $V"
node scripts/tmp-t313-patch-registry.cjs "$V" > "logs/t313-patch-$V.out" 2>&1 || { tail -3 "logs/t313-patch-$V.out"; fail "注册表补丁 $V"; }
grep -aq 'FACTOR_PREBUY_VERSION=FP74' "logs/t313-patch-$V.out" || fail "补丁输出里 FP 不是 FP74"
grep -aq 'activateArms=\["mm_heavy_sell_pressure","mm_notorious_holder","mm_big_buyer_dumping"\]' "logs/t313-patch-$V.out" || fail "补丁激活清单不是三臂"
node -e "
const mm=require('./src/market-analysis/point-type-router.js').POINT_TYPES.find(t=>t.id==='market_maker_rhythm_pit');
const a=JSON.stringify(mm.policy.factorCheckArmActivate);
console.log('POLICY_CHECK activate='+a+' active='+mm.active);
process.exit(a==='[\"mm_heavy_sell_pressure\",\"mm_notorious_holder\",\"mm_big_buyer_dumping\"]'?0:4);
" || fail "补丁后激活清单断言不过"
note "注册表补丁生效：激活清单 = 卖压偏重 / 臭名昭著钱包重仓 / 大单钱包已开始出货"

run_one() { # <tag> <基底 not10 expId> <实验名> <超时秒>
  local TAG="$1" BASE="$2" NAME="$3" TO="$4" OUT ID RC=0
  note "━━ $TAG 开始（克隆 not10 基底 $BASE，沿用包 $PACK）"
  OUT=$(node scripts/clone-experiment.cjs --src "$BASE" --name "$NAME" --desc "$DESC" 2>&1) || { echo "$OUT" | tail -5 | tee -a "$SUM"; note "FAIL $TAG 克隆"; return 1; }
  ID=$(echo "$OUT" | grep -a '^NEW_ID=' | tail -1 | cut -d= -f2)
  [ -n "$ID" ] || { echo "$OUT" | tail -5 | tee -a "$SUM"; note "FAIL $TAG 克隆无 NEW_ID"; return 1; }
  note "$TAG 实验=$ID 名称=$NAME 包=$PACK"
  bash scripts/tmp-t313-run-one.sh "$ID" "$PACK" "$TO" > "logs/t313-run-$V-$TAG.out" 2>&1 || RC=$?
  cat "logs/t313-done-$ID.txt" 2>/dev/null | tee -a "$SUM"
  note "$TAG 跑批器退出码=$RC"
  return $RC
}

RC=0
run_one coll 4a6f663f-09ce-4e34-bf18-add73fef2234 "t313B70_CD3_NOT10_BD-金狗68" 1800 || RC=1
run_one w1 4da72246-43c0-454d-86f6-cfca28fba14d "t313B70_CD3_NOT10_BD-w1-36h-1205-1206" 3600 || RC=1
run_one w2 c45de7ca-63d0-4ce9-a3cb-57c04ff3df94 "t313B70_CD3_NOT10_BD-w2-36h-1206-1208" 3600 || RC=1
note "T313 续十 对拍结束 rc=$RC"
echo "STAGE_NOT10_BD_DONE rc=$RC" >> "$SUM"
