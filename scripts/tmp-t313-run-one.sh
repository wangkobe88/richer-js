#!/bin/bash
# T313 对拍单臂跑批器（182，对拍工作树内；由 tmp-t313-stage*.sh 或手工 setsid nohup 调用）
#   闸门 → 实验行核对（引用包名）→ 跑引擎到结束 → 完整性三条 → 写 logs/t313-done-<expId>.txt
# 用法：bash scripts/tmp-t313-run-one.sh <expId> <期望包名> [超时秒，缺省 1800]
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
ID="$1"; PACK_NAME="$2"; TIMEOUT_S="${3:-1800}"
cd "$WT" || exit 1
mkdir -p logs
DONE="logs/t313-done-$ID.txt"
rm -f "$DONE"
fail() { echo "RUN_FAIL $ID: $*" | tee -a "logs/t313-run-$ID.out"; echo "FAIL $*" > "$DONE"; exit 1; }

echo "== T313 跑批器 $(date -u +%FT%TZ) exp=$ID pack=$PACK_NAME"
H=$(git rev-parse --short HEAD); echo "HEAD=$H"
git merge-base --is-ancestor 47183b36 HEAD || fail "HEAD $H 不含 47183b36"
OTHER=$(git status --short | grep -v '^??' | grep -v 'point-type-router.js' || true)
[ -z "$OTHER" ] || fail "工作树有别的已跟踪文件改动: $OTHER"
node -e "
const r=require('./src/market-analysis/point-type-router.js');
const mm=r.POINT_TYPES.find(t=>t.id==='market_maker_rhythm_pit');
console.log('REGISTRY POINT_TYPE_VERSION='+r.POINT_TYPE_VERSION+' active='+mm.active);
console.log('REGISTRY_MM_COND='+mm.condition);
if(mm.condition.includes('bundleBlockDensityPct')){console.error('注册表判据仍含捆绑密度——补丁未生效');process.exit(3);}
" || fail "注册表补丁未生效"
node -e "
require('dotenv').config({path:'config/.env'});
const {dbManager}=require('./src/services/dbManager.js');
const {POINT_TYPES}=require('./src/market-analysis/point-type-router.js');
const TYPE='market_maker_rhythm_pit';
(async()=>{const db=dbManager.getClient();
 const EXP=process.argv[1], PACK_NAME=process.argv[2];
 const e=await db.from('experiments').select('id,experiment_name,status,trading_mode,config').eq('id',EXP).limit(1);
 if(e.error||!e.data.length){console.log('EXP_MISSING '+(e.error&&e.error.message));process.exit(4);}
 const x=e.data[0];const sid=x.config&&x.config.strategyId;
 const p=await db.from('strategy_library').select('id,name,version,definition').eq('id',sid).limit(1);
 const pk=p.data&&p.data[0];
 const p20=pk&&pk.definition.buyLegs.filter(l=>l.pointType===TYPE);
 const regCond=POINT_TYPES.find(t=>t.id===TYPE).condition;
 const same=p20&&p20.length===1&&p20[0].condition===regCond;
 console.log('EXP_CHECK name='+x.experiment_name+' mode='+x.trading_mode+' status='+x.status+' pack='+(pk&&pk.name)+' v'+(pk&&pk.version)+' backtest='+JSON.stringify(x.config.backtest)+' caseCollection='+(x.config.backtest&&x.config.backtest.caseCollectionId)+' p20EqualsRegistry='+same);
 if(!pk||pk.name!==PACK_NAME){console.log('PACK_MISMATCH 期望 '+PACK_NAME);process.exit(5);}
 if(!same){console.log('P20_COND_MISMATCH 包内 P20 ≠ 工作树注册表判据（补丁与实验不配套）');process.exit(7);}
 process.exit(0);})();
" "$ID" "$PACK_NAME" || fail "实验行/引用包核对不过"
node -e "
const FA=require('./src/services/FourMemeFactorAggregator.js');
const { ConditionEvaluator } = require('./src/strategies/ConditionEvaluator.js');
const r=require('./src/market-analysis/point-type-router.js');
const mm=r.POINT_TYPES.find(t=>t.id==='market_maker_rhythm_pit');
const keys=new Set(new FA({},null).getFactorKeys());
const ev=new ConditionEvaluator();
const chk=ev.validateCondition(ev.parseCondition(mm.condition),keys);
console.log('COND_VALIDATE='+JSON.stringify(chk));
if(!chk.valid)process.exit(6);
" || fail "判据未通过未知因子校验"

echo "== 启动引擎 $(date -u +%FT%TZ)"
node main.js start-experiment -e "$ID" --force > "logs/t313-engine-$ID.out" 2>&1 &
PID=$!
T0=$(date +%s)
while kill -0 "$PID" 2>/dev/null; do
  if [ $(( $(date +%s) - T0 )) -gt "$TIMEOUT_S" ]; then kill "$PID" 2>/dev/null; fail "超时 ${TIMEOUT_S}s，已 kill"; fi
  sleep 5
done
wait "$PID"; RC=$?
echo "== 引擎退出 rc=$RC $(date -u +%FT%TZ) 用时 $(( $(date +%s) - T0 ))s"
LOG=$(ls -t logs/experiment-${ID}-*.log 2>/dev/null | head -1)
[ -n "$LOG" ] || fail "找不到日志 logs/experiment-${ID}-*.log"
E=$(grep -ac '\[ERROR\]' "$LOG"); W=$(grep -ac '落库失败' "$LOG"); G=$(grep -ac '因子门异常' "$LOG")
STATS=$(grep -a '收益统计已写入' "$LOG" | tail -1 | sed 's/.*📊 //')
REPLAY=$(grep -a '回放完成' "$LOG" | tail -1 | sed 's/.*✅ //')
PACKLINE=$(grep -a '策略包解析' "$LOG" | tail -1 | cut -c1-300)
{
  echo "EXP=$ID"
  echo "HEAD=$H"
  echo "RC=$RC"
  echo "LOG=$LOG"
  echo "ERROR=$E WRITE_FAIL=$W GATE_EXC=$G"
  echo "REPLAY=$REPLAY"
  echo "STATS=$STATS"
  echo "PACKLINE=$PACKLINE"
} | tee "$DONE"
[ "$RC" = "0" ] || fail "引擎退出码 $RC（见 logs/t313-engine-$ID.out 尾部）"
[ "$E" = "0" ] && [ "$W" = "0" ] && [ "$G" = "0" ] || fail "完整性三条不为 0：ERROR=$E 落库失败=$W 因子门异常=$G"
grep -aq '收益统计已写入' "$LOG" || fail "日志无「收益统计已写入」"
echo "RUN_OK $ID"
