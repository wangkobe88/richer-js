#!/bin/bash
# T318 引擎 A/B 编排（182 隔离工作树 /home/ubuntu/richer-js-famous 内；由 ssh 里 setsid nohup 调用）：
#   闸门 → 逐窗「克隆对照臂 → 立即起跑 → 克隆实验臂 → 打配置补丁 → 立即起跑」→ 计划文件 logs/t318-ab-plan.txt
#   对照臂 t318-ctl-<窗> = PT163 基线的普通克隆（同提交、缺省配置：smartHold.unwoundReleasePct=0）
#   实验臂 t318-su20-<窗> = 同克隆 + fourmemeWs.factorSellFilter.smartHold.unwoundReleasePct=20（唯一差异）
#   每臂起跑走正式串行跑批器 scripts/tmp-run-backtests-serial.sh（闸门 / 完整性三条 / 横幅版本断言）；
#   起跑前等「没有别的回测在跑」（回测同一时间只跑一个；虚拟实验不受影响）。
# 用法：cd /home/ubuntu/richer-js-famous && setsid nohup bash scripts/famous-quality-study/t318-run-ab.sh <期望提交短sha> <期望主包版本> > logs/t318-ab.out 2>&1 &
set -uo pipefail
SHA="${1:?期望提交短 sha}"; PACKV="${2:?期望主包版本}"; EXPECT_PT="PT167"; EXPECT_FP="FP83"; PCT=20
cd "$(dirname "$0")/../.." || exit 1
mkdir -p logs
PLAN=logs/t318-ab-plan.txt
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$PLAN"; }
fail() { note "T318_AB_FAIL $*"; exit 1; }
note "━━ T318 A/B 开始（期望提交 $SHA / 主包 $PACKV / $EXPECT_PT / $EXPECT_FP）"

note "━━ 闸门① HEAD 前缀 + 已跟踪文件干净"
H=$(git rev-parse --short HEAD)
case "$H" in "$SHA"*) ;; *) fail "HEAD=$H 不是 $SHA";; esac
OTHER=$(git status --short | grep -v '^??' || true)
[ -z "$OTHER" ] || fail "工作树有已跟踪文件改动: $OTHER"
note "━━ 闸门② 树内版本与名单断言"
node -e "
const fs=require('fs');
const R=require('./src/market-analysis/point-type-router.js');
const FP=require('./src/market-analysis/factor-pre-buy-check.js');
const L=require('./src/trading-engine/core/factor-sell-filter.js');
const FA=require('./src/services/FourMemeFactorAggregator.js');
const noto=JSON.parse(fs.readFileSync('./config/rosters/notorious-wallets.json','utf8')).wallets.map(w=>w.toLowerCase());
const prof=JSON.parse(fs.readFileSync('./config/rosters/famous-wallet-profiles.json','utf8')).profiles;
const xg=Object.keys(prof).filter(a=>(prof[a].twitterUsername||'').toLowerCase()==='xigua0903');
const keys=new FA({}).getFactorKeys();
const n1=L.normalizeFactorSellFilterConfig({enabled:true,smartHold:{unwoundReleasePct:20}});
const n0=L.normalizeFactorSellFilterConfig({enabled:true});
const ok=R.POINT_TYPE_VERSION===process.argv[1]&&FP.FACTOR_PREBUY_VERSION===process.argv[2]&&keys.has('smartBigPosRemainPct')&&keys.has('smartBigPosWallets')
  &&xg.length===1&&noto.includes(xg[0])&&noto.length===4&&!n1.error&&n1.normalized.smartHold.unwoundReleasePct===20&&n0.normalized.smartHold.unwoundReleasePct===0
  &&R.POINT_TYPES.find(t=>t.id==='high_hold_retail').active===false&&R.POINT_TYPES.find(t=>t.id==='market_maker_regular_pit').active===true;
console.log('VERSION_CHECK PT='+R.POINT_TYPE_VERSION+' FP='+FP.FACTOR_PREBUY_VERSION+' FAKeys='+keys.size+' notorious='+noto.length+'（含西瓜 '+xg.length+'）unwoundDefault='+n0.normalized.smartHold.unwoundReleasePct+' unwoundOn='+(!n1.error&&n1.normalized.smartHold.unwoundReleasePct));
process.exit(ok?0:3);
" "$EXPECT_PT" "$EXPECT_FP" || fail "树内版本 / 名单 / 配置键断言不过"
note "闸门通过 HEAD=$(git rev-parse --short HEAD)"

declare -A BASE=(
  [w1]=e3dd7b72-4cd0-4508-b592-f2214748d241
  [w2]=09bac035-00d3-4822-83fb-637823d8d423
  [w3]=2f53059e-4508-45d8-854f-6973248a597d
  [w4]=0d9ae38a-6df7-47a4-901d-c57ae4255ce0
  [gd190]=180dc898-6697-4d9e-b4b7-d64c57b1f249
)
wait_idle() {
  local n=0 running
  while :; do
    running=$(node scripts/tmp-check-running-backtest.cjs 2>/dev/null || true)
    [ -z "$running" ] && return 0
    n=$((n+1)); [ $((n % 10)) -eq 1 ] && note "…等别的回测跑完（$running）"
    sleep 30
  done
}
# 续跑：计划文件里已有 ROW 且标「完成」的臂跳过；有 ROW 未完成的沿用该行（不重复克隆）
for W in w1 w2 w3 w4 gd190; do
  for ROLE in ctl su20; do
    NAME="t318-${ROLE}-${W}"
    if grep -aq " $NAME [0-9a-f-]* 完成$" "$PLAN" && grep -aq "^ROW $W $ROLE $NAME " "$PLAN"; then note "━━ $NAME 已完成，跳过"; continue; fi
    wait_idle
    ID=$(grep -a "^ROW $W $ROLE $NAME " "$PLAN" 2>/dev/null | tail -1 | awk '{print $5}')
    if [ -n "$ID" ]; then
      note "━━ $NAME 沿用已建行 $ID（续跑）"
      node -e "require('dotenv').config({path:'config/.env'});const {dbManager}=require('./src/services/dbManager.js');(async()=>{const {data,error}=await dbManager.getClient().from('experiments').select('id,experiment_name,trading_mode').eq('id',process.argv[1]).maybeSingle();if(error||!data||data.experiment_name!==process.argv[2]||data.trading_mode!=='backtest'){console.error('续跑行不符',JSON.stringify(error||data));process.exit(1)}process.exit(0)})().catch(e=>{console.error(e.message);process.exit(1)})" "$ID" "$NAME" || fail "续跑行 $ID 不符"
    else
      if [ "$ROLE" = ctl ]; then ROLEDESC="同提交对照·缺省配置"; else ROLEDESC="unwoundReleasePct=${PCT}"; fi
      OUT=$(node scripts/clone-experiment.cjs --src "${BASE[$W]}" --name "$NAME" --desc "T318 smart_hold 大持仓基本卖完放行 A/B：$ROLEDESC｜基底 ${BASE[$W]:0:8}" 2>&1) || { echo "$OUT"; fail "克隆 $NAME 失败"; }
      ID=$(echo "$OUT" | grep -a '^NEW_ID=' | tail -1 | cut -d= -f2)
      [ -n "$ID" ] || { echo "$OUT"; fail "克隆 $NAME 没拿到 NEW_ID"; }
      echo "ROW $W $ROLE $NAME $ID" >> "$PLAN"
    fi
    if [ "$ROLE" = su20 ]; then
      node scripts/famous-quality-study/t318-patch-config.cjs "$ID" "$PCT" >> "$PLAN" 2>&1 || fail "配置补丁 $NAME ($ID) 失败"
    fi
    note "━━ $NAME $ID 起跑"
    EXPECT_FP="$EXPECT_FP" bash scripts/tmp-run-backtests-serial.sh "$SHA" "t318-${ROLE}-${W}" 5400 "$EXPECT_PT" "$PACKV" "$ID" >> "$PLAN" 2>&1 || fail "$NAME ($ID) 跑批失败，见 logs/run-serial-t318-${ROLE}-${W}-summary.txt"
    note "$NAME $ID 完成"
  done
done
note "T318_AB_DONE"
