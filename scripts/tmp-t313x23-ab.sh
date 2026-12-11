#!/bin/bash
# T313 续二十三 对拍：做市币卖出侧（捆绑拉盘离场腿 × 做市币仓位 / 做市币买入后快止损）
#   2026-12-11 用户「好，你试试卖出侧的改进吧」。对拍包 = 主包 trading-standard-v1 库内最新版的整包克隆、只动一处
#   （scripts/tmp-t313x23-ab-pack.cjs）；对照 = 七条做市门臂的现行基线（主包原样；已跑过、不重跑）；两臂同代码提交、同配置，只差策略包。
#   ★带 famous 卖出冻结（缺省口径）。
# 用法（182 对拍工作树，HEAD = 基底提交〔main 当前提交〕、已跟踪文件干净）：
#   AB_WT=/home/ubuntu/richer-js-t313a setsid nohup bash /home/ubuntu/tmp-t313x23-ab.sh <基底提交全 sha> <标签> <变体,…｜all> > /home/ubuntu/t313x23-ab-<标签>.out 2>&1 &
#   变体：nomm（捆绑拉盘离场腿不做市币仓位）/ none（该腿整条不触发，参照）/ faststop（末位追加做市币买入后快止损，引擎复核用）
# 闸门：HEAD == 基底提交 ∧ 已跟踪文件干净 ∧ 树内 PT147 / FP77 / 普通做市币七条臂 / 64 门 ∧ 主包 v112（25 买 / 18 卖）∧ 对照三行的策略包 = 主包 ∧ 对照带数据
# 建行：每变体三窗各一条 = 对照行的普通克隆 + 换成对拍包；核对配置与对照行逐键相同（只差 name / strategyResolved / strategyId，且 strategyId = 对拍包）
# 跑批：tmp-run-backtests-serial.sh（EXPECT_FP=FP77；引擎横幅须含 PT147 与对拍包「名字 版本」）→ 完整性三条
# 收尾：分类型表 + 逐票取数。结束行 T313X23_DONE <标签> rc=0
set -uo pipefail
WT="${AB_WT:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$WT" || exit 1
mkdir -p logs
SHA="${1:-}"; TAG="${2:-}"; VS="${3:-all}"
[ -n "$SHA" ] && [ -n "$TAG" ] || { echo "用法：tmp-t313x23-ab.sh <基底提交全 sha> <标签> [变体,…|all]"; exit 1; }
[ "$VS" = "all" ] && VS="nomm,none,faststop"
IFS=',' read -r -a VARIANTS <<< "$VS"
SUM="logs/t313x23-$TAG-summary.txt"; rm -f "$SUM"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }
fail() { note "FAIL $*"; echo "T313X23_DONE $TAG rc=1" >> "$SUM"; exit 1; }
CTRL_COLL=fb6103d0-d474-4b72-9476-a4f69a36e81b
CTRL_W1=ffa15e74-008d-4896-a3a1-e1a4bc002013
CTRL_W2=a3bdf473-1023-41cf-b749-9859a79093e9

note "━━ 闸门 A：HEAD == 基底提交；已跟踪文件干净；树内 PT147 / FP77 / 七条臂 / 64 门"
[ -z "$(git status --short | grep -v '^??')" ] || fail "工作树有已跟踪文件改动：$(git status --short | grep -v '^??' | head -5)"
[ "$(git rev-parse HEAD)" = "$SHA" ] || fail "HEAD $(git rev-parse HEAD) ≠ 基底 $SHA"
P=$(node -e "
const R=require('./src/market-analysis/point-type-router.js');const FP=require('./src/market-analysis/factor-pre-buy-check.js');
const mm=R.POINT_TYPES.find(t=>t.id==='market_maker_regular_pit');
console.log('PROBE PT='+R.POINT_TYPE_VERSION+' FP='+FP.FACTOR_PREBUY_VERSION+' ARMS='+(mm.policy.factorCheckArmActivate||[]).length+' GATES='+Object.keys(FP.GATE_ARM_CODES).length);" 2>/dev/null | grep -a '^PROBE PT=' | tail -1)
echo "$P" | tee -a "$SUM"
echo "$P" | grep -q "PT=PT147 FP=FP77 ARMS=7 GATES=64" || fail "基底提交的树内读数不对（期望 PT147 / FP77 / 七条臂 / 64 门）"
for p in $(pgrep -f "node .*main.js start-experiment|node .*run-engine.js" || true); do
  CWD=$(readlink "/proc/$p/cwd" 2>/dev/null || true)
  case "$CWD" in "$WT"*) fail "对拍工作树里有别的引擎进程 pid=$p";; esac
done

note "━━ 闸门 B：主包 v112（25 买 / 18 卖）；对照三行的策略包 = 主包且带数据（BUY 信号行 >= 100）"
MAIN=$(node -e "
require('dotenv').config({path:'config/.env'});const {dbManager}=require('./src/services/dbManager.js');const db=dbManager.getClient();
(async()=>{const m=await db.from('strategy_library').select('id,name,version,definition').eq('name','trading-standard-v1').limit(1);if(m.error) throw new Error(m.error.message);
const p=m.data[0];if(!p) throw new Error('no main pack');const b=p.definition.buyLegs.length,s=p.definition.sellLegs.length;
const bp=p.definition.sellLegs.filter(l=>String(l.condition||'').includes('entryBundleBuyClusters'));if(bp.length!==1) throw new Error('bp legs '+bp.length);
const e=await db.from('experiments').select('id,status,trading_mode,config').in('id',['$CTRL_COLL','$CTRL_W1','$CTRL_W2']);if(e.error) throw new Error(e.error.message);
let same=0;for(const x of e.data){if(x.config&&x.config.strategyId===p.id&&x.trading_mode==='backtest') same++;}
console.log('MAIN id='+p.id+' v='+p.version+' buy='+b+' sell='+s+' ctrlSamePack='+same+'/'+e.data.length+' bpCond='+bp[0].condition);process.exit(0);})().catch(e=>{console.error('MAIN_ERR '+e.message);process.exit(1);});" 2>&1 | grep -a '^MAIN ' | tail -1)
[ -n "$MAIN" ] || fail "读主包 / 对照行失败"
echo "$MAIN" | cut -c1-300 | tee -a "$SUM"
echo "$MAIN" | grep -q " v=112 buy=25 sell=18 ctrlSamePack=3/3" || fail "主包不是 v112（25 买 / 18 卖），或对照三行不是都挂在主包上——对照臂已过期，须先重跑对照"
echo "$MAIN" | grep -q "bpCond=entryBundleBuyClusters >= 2 AND entryBundlePairGapSec <= 30 AND anchorTickIsBuy == 0 AND (marketCap < 27 OR marketCap IS NULL)" || fail "主包捆绑拉盘离场腿的 condition 不是预期现行文"
MAIN_ID=$(echo "$MAIN" | sed 's/^MAIN id=\([^ ]*\).*/\1/')
for ID in "$CTRL_COLL" "$CTRL_W1" "$CTRL_W2"; do
  N=$(node -e "
require('dotenv').config({path:'config/.env'});const {dbManager}=require('./src/services/dbManager.js');const db=dbManager.getClient();
db.from('strategy_signals').select('id',{count:'exact',head:true}).eq('experiment_id','$ID').eq('signal_type','BUY').then(r=>{console.log('N='+(r.count===null?'ERR':r.count));process.exit(0);}).catch(e=>{console.log('N=ERR');process.exit(0);});" 2>/dev/null | grep -a '^N=' | tail -1)
  echo "CTRL $ID BUY 信号行 $N" | tee -a "$SUM"
  case "$N" in N=ERR) fail "对照行 $ID 信号行数查询失败";; esac
  [ "${N#N=}" -ge 100 ] 2>/dev/null || fail "对照行 $ID BUY 信号行数不对（$N，期望 >= 100）——对照实验不是跑过的那三个"
done

find_row() { local R; R=$(node scripts/tmp-ab-rows-verify.cjs --find "$1" 2>/dev/null | grep -a '^ROW=' | tail -1); [ -n "$R" ] || fail "按名字查实验行失败：$1"; echo "$R"; }
clone() { # <src> <name> <desc> <packId> → stdout 只输出 NEW_ID
  local OUT; OUT=$(node scripts/clone-experiment.cjs --src "$1" --name "$2" --desc "$3" --pack "$4" 2>&1) || { echo "$OUT" | grep -av "ExperimentalWarning\|trace-warnings\|^(Use " | tail -6 >&2; return 1; }
  echo "$OUT" | grep -a '^NEW_ID=' | tail -1 | cut -d= -f2
}
stage() { # <变体> <窗标签> <对照id> <packId> → stdout 只输出实验 id
  local NAME="t313x23-$TAG-$1-$2" ROW ID
  ROW=$(find_row "$NAME")
  if [ "$ROW" = "ROW=NONE" ]; then ID=$(clone "$3" "$NAME" "T313 续二十三：做市币卖出侧对拍 $1｜窗口 $2｜配置与七条臂基线逐键相同、只换对拍包（$4）｜带 famous 卖出冻结（缺省口径）" "$4") || return 1; [ -n "$ID" ] || return 1; else ID=${ROW#ROW=}; ID=${ID%%|*}; fi
  echo "$ID"
}
RUNRC=0
for V in "${VARIANTS[@]}"; do
  note "━━ 变体 $V：建对拍包"
  PK=$(node scripts/tmp-t313x23-ab-pack.cjs "$V" 2>&1 | grep -a '^PACK_RESULT=' | tail -1)
  [ -n "$PK" ] || fail "$V：建对拍包失败（没有 PACK_RESULT）"
  echo "$PK" | cut -c1-420 | tee -a "$SUM"
  PACK_ID=$(echo "$PK" | sed 's/.*"packId":"\([^"]*\)".*/\1/'); PACK_NAME=$(echo "$PK" | sed 's/.*"name":"\([^"]*\)".*/\1/'); PACK_VER=$(echo "$PK" | sed 's/.*"version":\([0-9]*\).*/\1/')
  [ -n "$PACK_ID" ] && [ "$PACK_ID" != "$PK" ] && [ -n "$PACK_NAME" ] && [ "$PACK_NAME" != "$PK" ] && [ -n "$PACK_VER" ] && [ "$PACK_VER" != "$PK" ] || fail "$V：解析 PACK_RESULT 失败"
  [ "$PACK_ID" != "$MAIN_ID" ] || fail "$V：对拍包 id 竟等于主包 id"
  note "━━ 变体 $V：建行（对照行的普通克隆 + 换成对拍包 $PACK_NAME v$PACK_VER）"
  IDS=()
  for P in "金狗68 $CTRL_COLL" "w1 $CTRL_W1" "w2 $CTRL_W2"; do
    set -- $P
    B=$(stage "$V" "$1" "$2" "$PACK_ID") || fail "$V $1 建行失败"
    node scripts/tmp-ab-rows-verify.cjs "$B" "$2" --allow-diff strategyId > /dev/null 2>&1 || fail "$V $1 建行核对不过（配置须与对照行只差 name / strategyResolved / strategyId）"
    SID=$(node -e "
require('dotenv').config({path:'config/.env'});const {dbManager}=require('./src/services/dbManager.js');const db=dbManager.getClient();
db.from('experiments').select('config').eq('id','$B').limit(1).then(r=>{console.log('SID='+(r.data&&r.data[0]&&r.data[0].config?r.data[0].config.strategyId:'NONE'));process.exit(0);}).catch(e=>{console.log('SID=ERR');process.exit(0);});" 2>/dev/null | grep -a '^SID=' | tail -1)
    [ "$SID" = "SID=$PACK_ID" ] || fail "$V $1 新行的 strategyId（$SID）不是对拍包"
    note "$V $1 建行完成 fb=$B"
    IDS+=("$B")
  done
  note "━━ 变体 $V：三窗串行跑批（引擎横幅须含 PT147 与 $PACK_NAME v$PACK_VER）"
  EXPECT_FP=FP77 bash scripts/tmp-run-backtests-serial.sh "$SHA" "t313x23-$TAG-$V" 2400 PT147 "$PACK_NAME v$PACK_VER" "${IDS[0]}" "${IDS[1]}" "${IDS[2]}"
  RC=$?
  cp "logs/run-serial-t313x23-$TAG-$V-summary.txt" "logs/t313x23-$TAG-$V-run.txt" 2>/dev/null || true
  node scripts/tmp-round-pnl.cjs "$CTRL_COLL" "${IDS[0]}" "$CTRL_W1" "${IDS[1]}" "$CTRL_W2" "${IDS[2]}" --by-type > "logs/t313x23-$TAG-$V-bytype.txt" 2>&1
  node scripts/tmp-noconv-tokens.cjs "$CTRL_COLL" "${IDS[0]}" "$CTRL_W1" "${IDS[1]}" "$CTRL_W2" "${IDS[2]}" > "logs/t313x23-$TAG-$V-tokens.txt" 2>&1
  note "变体 $V：分类型表 logs/t313x23-$TAG-$V-bytype.txt｜逐票 logs/t313x23-$TAG-$V-tokens.txt"
  [ "$RC" = "0" ] && note "变体 $V 跑批完成 rc=0" || { note "变体 $V 跑批失败（见 logs/t313x23-$TAG-$V-run.txt）"; RUNRC=1; }
done
note "对拍结束 rc=$RUNRC"
echo "T313X23_DONE $TAG rc=$RUNRC" >> "$SUM"
exit $RUNRC
