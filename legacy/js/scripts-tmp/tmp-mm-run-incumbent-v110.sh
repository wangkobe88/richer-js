#!/bin/bash
# 「现行在跑策略」两窗基线回测（182，worktree /home/ubuntu/richer-js-v110 = 提交 989ba53a 的代码；setsid nohup 调用）：
#   闸门 → 逐个起跑到结束 → 完整性三条 → 引擎横幅版本断言（钉住的 v110 包 / PT141 / FP72 / SPT3 / 实验级激活表含旧做市类型）→ 汇总文件。
# 用法：复制到 182 后 setsid nohup bash <路径> > <输出> 2>&1 &（须在 989ba53a 的隔离 worktree /home/ubuntu/richer-js-v110 里跑；
#   包 id 与实验 id 是 2026-12-10 那一次的，重用须改）。配套：scripts/tmp-pin-v110.cjs（钉包）/ scripts/tmp-mm-create-incumbent.cjs（建行）。
set -uo pipefail
WT=/home/ubuntu/richer-js-v110
cd "$WT" || exit 1
SUM="logs/run-incumbent-summary.txt"; rm -f "$SUM"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }
fail() { note "FAIL $*"; echo "INCUMBENT_DONE rc=1" >> "$SUM"; exit 1; }
PACK_ID=d36a8c91-8b3b-4b42-9101-f779877701d6
IDS="62437e3b-bef6-40cc-9514-d43701bd3d54 e6e9f7e6-1837-4e34-b36d-c46570bd60e8"
note "━━ 闸门：HEAD=989ba53a ∧ 工作树干净 ∧ 树内 PT141 / FP72 / SPT3 ∧ 只有一个做市类型且激活"
H=$(git rev-parse --short HEAD)
case "$H" in 989ba53*) ;; *) fail "HEAD=$H 不是 989ba53a";; esac
[ -z "$(git status --short | grep -v '^??')" ] || fail "工作树有已跟踪文件改动"
node -e "
const R=require('./src/market-analysis/point-type-router.js');const FP=require('./src/market-analysis/factor-pre-buy-check.js');const S=require('./src/market-analysis/sell-point-type-router.js');
const mm=R.POINT_TYPES.filter(t=>t.id.startsWith('market_maker'));
const ok=R.POINT_TYPE_VERSION==='PT141'&&FP.FACTOR_PREBUY_VERSION==='FP72'&&S.SELL_POINT_TYPE_VERSION==='SPT3'&&mm.length===1&&mm[0].id==='market_maker_rhythm_pit'&&mm[0].active===true&&mm[0].condition.includes('bundleBlockDensityPct >= 55');
console.log('VERSION_CHECK HEAD='+process.argv[1]+' PT='+R.POINT_TYPE_VERSION+' FP='+FP.FACTOR_PREBUY_VERSION+' SPT='+S.SELL_POINT_TYPE_VERSION+' 类型数='+R.POINT_TYPES.length+' 做市类型='+JSON.stringify(mm.map(t=>[t.id,t.active]))+' 旧做市判据含捆绑密度='+(mm[0].condition.includes('bundleBlockDensityPct >= 55')));
process.exit(ok?0:3);" "$H" || fail "树内版本断言不过（须 = 现行虚拟实验启动时的代码）"
for p in $(pgrep -f "node .*main.js start-experiment|node .*run-engine.js" || true); do
  CWD=$(readlink "/proc/$p/cwd" 2>/dev/null || true)
  case "$CWD" in "$WT"*) fail "本工作树里有别的引擎进程 pid=$p";; esac
done
# 实验行与包条目在位
node -e "
(async()=>{ require('dotenv').config({path:'config/.env'}); const { dbManager }=require('./src/services/dbManager.js'); const db=dbManager.getClient();
 const p=await db.from('strategy_library').select('id,name,version,definition').eq('id','$PACK_ID').limit(1); if(p.error||!p.data.length){console.error('钉住包不在库');process.exit(4);}
 const d=p.data[0]; console.log('PACK '+d.name+' v'+d.version+'｜买 '+d.definition.buyLegs.length+' 腿 / 卖 '+d.definition.sellLegs.length+' 腿');
 process.exit(d.definition.buyLegs.length===24&&d.definition.sellLegs.length===18?0:5); })().catch(e=>{console.error(e.message);process.exit(6);});
" 2>&1 | grep -av "ExperimentalWarning\|trace-warnings\|^(Use \|数据库客户端" | tee -a "$SUM"
[ "${PIPESTATUS[0]}" = "0" ] || fail "钉住包条目核对不过"
note "闸门通过：HEAD=$H"
RC=0
for ID in $IDS; do
  note "━━ $ID 开始"
  node main.js start-experiment -e "$ID" --force > "logs/run-incumbent-$ID.out" 2>&1 &
  PID=$!; T0=$(date +%s)
  while kill -0 "$PID" 2>/dev/null; do
    if [ $(( $(date +%s) - T0 )) -gt 3600 ]; then kill "$PID" 2>/dev/null; fail "$ID 超时 3600s"; fi
    sleep 5
  done
  wait "$PID"; ERC=$?
  LOG=$(ls -t logs/experiment-${ID}-*.log 2>/dev/null | head -1)
  [ -n "$LOG" ] || { note "FAIL $ID 找不到日志"; RC=1; continue; }
  E=$(grep -ac '\[ERROR\]' "$LOG"); W=$(grep -ac '落库失败' "$LOG"); G=$(grep -ac '因子门异常' "$LOG")
  STATS=$(grep -a '收益统计已写入' "$LOG" | tail -1 | sed 's/.*📊 //')
  REPLAY=$(grep -a '回放完成' "$LOG" | tail -1 | sed 's/.*✅ //')
  PACKLINE=$(grep -a '策略包解析' "$LOG" | tail -1 | sed 's/^.*\] //' | cut -c1-300)
  PTLINE=$(grep -a 'pointType 激活' "$LOG" | tail -1 | sed 's/^.*\] //' | cut -c1-420)
  { echo "EXP=$ID"; echo "HEAD=$H"; echo "RC=$ERC"; echo "LOG=$LOG"; echo "ERROR=$E WRITE_FAIL=$W GATE_EXC=$G"; echo "REPLAY=$REPLAY"; echo "STATS=$STATS"; echo "PACK=$PACKLINE"; echo "PT=$PTLINE"; } | tee "logs/run-incumbent-$ID-done.txt" | tee -a "$SUM"
  OK=1
  [ "$ERC" = "0" ] || { note "FAIL $ID 引擎退出码 $ERC"; OK=0; }
  { [ "$E" = "0" ] && [ "$W" = "0" ] && [ "$G" = "0" ]; } || { note "FAIL $ID 完整性三条不为 0"; OK=0; }
  grep -aq '收益统计已写入' "$LOG" || { note "FAIL $ID 日志无「收益统计已写入」"; OK=0; }
  grep -aq 'baseline-incumbent-v110-pt141 v1 | 买20/18 腿（包 24 买腿' "$LOG" || { note "FAIL $ID 引擎横幅不是钉住的 v110 包"; OK=0; }
  grep -aq 'modules=pointType:PT141 cheatCheck:CF1 factorCheck:FP72 ' "$LOG" || { note "FAIL $ID 引擎横幅不是 PT141 / FP72"; OK=0; }
  grep -aq '卖出点位类型 SPT3' "$LOG" || { note "FAIL $ID 引擎横幅不是 SPT3"; OK=0; }
  grep -aq 'pointType 激活（实验级覆盖）| 激活 .*market_maker_rhythm_pit' "$LOG" || { note "FAIL $ID 激活表不含旧做市类型"; OK=0; }
  grep -aq 'market_maker_regular_pit' "$LOG" && { note "FAIL $ID 横幅里出现了新做市类型（不是现行在跑的代码）"; OK=0; }
  [ "$OK" = "1" ] && note "$ID 跑批完成（用时 $(( $(date +%s) - T0 ))s）" || RC=1
done
note "现行在跑策略两窗基线结束 rc=$RC"
echo "INCUMBENT_DONE rc=$RC" >> "$SUM"
exit $RC
