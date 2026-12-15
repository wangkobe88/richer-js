#!/bin/bash
# T320 验收编排（182 隔离工作树内；由 ssh 里 setsid nohup 调用）——famous 行为分组十六键
#   A. 真数据对账（14-behavior-factors-check.cjs，四窗现行缺省基线）：① FA 重放 ≡ 独立参考实现 ② 重放合计键 ≡ 引擎落库 fire 快照
#   B. w1 引擎 parity：现行缺省基线 e1e50720 克隆一条在新代码上重跑（正式串行跑批器：闸门 / 完整性三条 / 横幅版本）→ 成交逐票对比 = 缺省行为不变
#   C. 新实验上再对一次账：③ 引擎落库快照里的十六键 ≡ 重放
# 用法：cd <工作树> && setsid nohup bash scripts/famous-quality-study/t320-verify.sh <期望提交短sha> <期望注册表版本> <期望主包版本> > logs/t320-verify.out 2>&1 &
#   （A 不占回测名额，可以先出；B 起跑前等别的回测跑完）
set -uo pipefail
SHA="${1:?期望提交短 sha}"; EXPECT_PT="${2:?期望 PT}"; PACKV="${3:?期望主包版本}"; EXPECT_FP="FP83"
BASE_W1="e1e50720-3b7e-440e-83b9-f984399618ee"   # 现行缺省 w1 基线（T318 缺省开验收臂；引用前与记忆 current-baseline-experiments 对一遍）
cd "$(dirname "$0")/../.." || exit 1
mkdir -p logs
PLAN=logs/t320-verify-plan.txt
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$PLAN"; }
fail() { note "T320_VERIFY_FAIL $*"; exit 1; }

note "━━ T320 验收开始（期望提交 $SHA / $EXPECT_PT / $EXPECT_FP / 主包 $PACKV）"
note "━━ 闸门① HEAD 前缀 + 已跟踪文件干净"
H=$(git rev-parse --short HEAD)
case "$H" in "$SHA"*) ;; *) fail "HEAD=$H 不是 $SHA";; esac
OTHER=$(git status --short | grep -v '^??' || true)
[ -z "$OTHER" ] || fail "工作树有已跟踪文件改动: $OTHER"
note "━━ 闸门② 树内断言：真名单加载出分组表 / FA 键集含十六键 / 注册表判据零引用"
node -e "
const FA=require('./src/services/FourMemeFactorAggregator.js');
const R=require('./src/market-analysis/point-type-router.js');
const need=['Scalper','Swing','Holder','Partial'].flatMap(g=>['BuyN','BuyBnb','HoldSharePct','SinceBuySec'].map(k=>'famous'+g+k));
(async()=>{
  await FA.loadFamousCopyWallets(); const m=await FA.loadFamousBehaviorGroups();
  const keys=new FA({}).getFactorKeys();
  const have=need.filter(k=>keys.has(k));
  const refs=need.filter(k=>JSON.stringify(R.POINT_TYPES).includes(k));
  console.log('VERSION_CHECK HEAD='+process.argv[1]+' PT='+R.POINT_TYPE_VERSION+' groups='+m.size+' FAKeys='+keys.size+' newKeys='+have.length+'/'+need.length+' registryRefs='+refs.length);
  process.exit(m.size>0&&have.length===16&&refs.length===0&&R.POINT_TYPE_VERSION===process.argv[2]?0:3);
})().catch(e=>{console.error(e.stack||e);process.exit(4);});
" "$(git rev-parse --short HEAD)" "$EXPECT_PT" || fail "树内断言不过"
note "闸门通过 HEAD=$(git rev-parse --short HEAD)"

# ── A. 真数据对账（不占回测名额）──
if [ ! -f logs/t320-bf-check.ok ]; then
  node scripts/famous-quality-study/14-behavior-factors-check.cjs --json > logs/t320-bf-check.out 2>&1
  RC=$?
  if [ "$RC" != "0" ]; then note "A 对账不过 rc=$RC（见 logs/t320-bf-check.out）"; sed -n '1,40p' logs/t320-bf-check.out; fail "A 对账不符"; fi
  grep -a '^\[bf\]' logs/t320-bf-check.out | head -8 | while read -r l; do note "A $l"; done
  date -u +%FT%TZ > logs/t320-bf-check.ok
else note "━━ A 已完成，跳过"; fi

wait_idle() {
  local n=0 running
  while :; do
    running=$(node scripts/tmp-check-running-backtest.cjs 2>/dev/null || true)
    [ -z "$running" ] && return 0
    n=$((n+1)); [ $((n % 10)) -eq 1 ] && note "…等别的回测跑完（$running）"
    sleep 30
  done
}

# ── B. w1 引擎 parity ──
NAME="t320-par-w1"
ID=$(grep -a "^ROW $NAME " "$PLAN" 2>/dev/null | tail -1 | awk '{print $3}')
if [ -z "$ID" ]; then
  wait_idle
  OUT=$(node scripts/clone-experiment.cjs --src "$BASE_W1" --name "$NAME" --desc "T320 famous 行为分组十六键 parity：缺省行为不变｜基底 ${BASE_W1:0:8}" 2>&1) || { echo "$OUT"; fail "克隆 $NAME 失败"; }
  ID=$(echo "$OUT" | grep -a '^NEW_ID=' | tail -1 | cut -d= -f2)
  [ -n "$ID" ] || { echo "$OUT"; fail "克隆 $NAME 没拿到 NEW_ID"; }
  echo "ROW $NAME $ID" >> "$PLAN"
else note "━━ $NAME 已建行 $ID"; fi
if ! grep -aq " $NAME $ID 完成$" "$PLAN" 2>/dev/null; then
  wait_idle
  EXPECT_FP="$EXPECT_FP" bash scripts/tmp-run-backtests-serial.sh "$SHA" t320-par 21600 "$EXPECT_PT" "$PACKV" "$ID" > logs/t320-par-serial.out 2>&1
  grep -aq "SERIAL_DONE t320-par rc=0" logs/run-serial-t320-par-summary.txt || { tail -20 logs/run-serial-t320-par-summary.txt; fail "B parity 回测没跑完"; }
  grep -a '跑批完成' logs/run-serial-t320-par-summary.txt | tail -1 | while read -r l; do note "B $l"; done
  note " $NAME $ID 完成"
fi

# ── C. 成交逐票对比 + 新实验快照十六键对账 ──
node scripts/famous-quality-study/t318-ab-report.cjs --ctl "$BASE_W1" --arm "$ID" --label w1 > logs/t320-par-report.out 2>&1 || { tail -20 logs/t320-par-report.out; fail "C parity 报告失败"; }
LINE=$(grep -a '对照 vs 实验' logs/t320-par-report.out | head -1)
note "C $LINE"
echo "$LINE" | grep -aq "变好 0 / 变差 0" || { sed -n '1,40p' logs/t320-par-report.out; fail "C 成交不是逐票相同（见 logs/t320-par-report.out）"; }
echo "$LINE" | grep -aq "Δ +0.0000 B" || fail "C Δ 不为 0"
node scripts/famous-quality-study/14-behavior-factors-check.cjs --exps "$ID" > logs/t320-bf-par.out 2>&1 || { sed -n '1,40p' logs/t320-bf-par.out; fail "C 新实验快照十六键对账不过"; }
grep -a '^\[bf\]' logs/t320-bf-par.out | head -8 | while read -r l; do note "C $l"; done
note "T320_VERIFY_DONE"
