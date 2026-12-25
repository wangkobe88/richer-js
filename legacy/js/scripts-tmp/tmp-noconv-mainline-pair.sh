#!/bin/bash
# T313 续十三 续二「信念坑类型关闭」主线对拍（182，对拍工作树 /home/ubuntu/richer-js-t313a；由 ssh 里 setsid nohup 调用）。
#   对照 = 基底实验原样克隆——继承它自己的 config.pointTypes.active（存量实验的激活表里信念坑=true；
#          ★注册表缺省改成 false 对它不生效，这一臂同时用来实证这件事）；
#   实验臂 = 同一基底克隆 + --point-types <现行激活类型去掉信念坑>。
#   两臂同一提交、同一主包（strategyId 不动，解析库内最新版），只差实验 config.pointTypes 里信念坑一个开关。
# 用法：setsid nohup bash scripts/tmp-noconv-mainline-pair.sh <须是 HEAD 祖先的提交> <基底实验id> [实验名标签=NOCONV_ML] [超时秒=3600] > logs/t313-noconv-mainline-<标签>.out 2>&1 &
# 闸门（红线 15）：指定提交是 HEAD 的祖先 ∧ 工作树已跟踪文件干净（不留注册表补丁）∧ 树内打印并断言 PT143 + 信念坑 active:false
#   ∧ 克隆产物逐臂核对有效激活表（tmp-noconv-exptypes.cjs）∧ 跑完完整性三条为 0。
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$WT" || exit 1
mkdir -p logs
ANCESTOR="${1:-}"; BASE="${2:-}"; TAG="${3:-NOCONV_ML}"; TIMEOUT_S="${4:-3600}"
[ -n "$ANCESTOR" ] && [ -n "$BASE" ] || { echo "用法：tmp-noconv-mainline-pair.sh <须是 HEAD 祖先的提交> <基底实验id> [实验名标签] [超时秒]"; exit 1; }
SUM="logs/t313-noconv-mainline-$TAG-summary.txt"
rm -f "$SUM"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }
fail() { note "FAIL $*"; echo "MAINLINE_DONE $TAG rc=1" >> "$SUM"; exit 1; }
DESC="T313 续十三 续二：信念坑（famous_conviction_pit）类型关闭的主线对拍——同一提交、同一主包，只差实验 config.pointTypes 里信念坑一个开关；标签 $TAG"

note "━━ 闸门① 工作树已跟踪文件干净（主线：不留注册表补丁）；HEAD 含指定提交 $ANCESTOR"
git checkout -q -- src/market-analysis/point-type-router.js 2>/dev/null || true
OTHER=$(git status --short | grep -v '^??' || true)
[ -z "$OTHER" ] || fail "工作树有已跟踪文件改动: $OTHER"
git merge-base --is-ancestor "$ANCESTOR" HEAD || fail "HEAD $(git rev-parse --short HEAD) 不含指定提交 $ANCESTOR"
note "━━ 闸门② 树内版本断言（PT143 + 信念坑 active:false）"
node -e "
const r=require('./src/market-analysis/point-type-router.js');
const c=r.POINT_TYPES.find(t=>t.id==='famous_conviction_pit');
const ids=r.POINT_TYPES.filter(t=>t.active!==false).map(t=>t.id);
console.log('VERSION_CHECK HEAD='+process.argv[1]+' PT='+r.POINT_TYPE_VERSION+' convictionActive='+c.active+' armed='+JSON.stringify(c.policy.factorCheckArmActivate||[])+' registryActive='+ids.join(','));
process.exit(r.POINT_TYPE_VERSION==='PT143'&&c.active===false?0:3);
" "$(git rev-parse --short HEAD)" || fail "树内版本断言不过（PT143 / 信念坑 active:false）"
# 期望激活清单：对照臂=现行激活类型 + 信念坑（基底激活表里它是开的）；实验臂=现行激活类型去掉信念坑
CTRL_PT=$(node -e "const r=require('./src/market-analysis/point-type-router.js');console.log(r.POINT_TYPES.filter(t=>t.active!==false||t.id==='famous_conviction_pit').map(t=>t.id).join(','))")
ARM_PT=$(node -e "const r=require('./src/market-analysis/point-type-router.js');console.log(r.POINT_TYPES.filter(t=>t.active!==false&&t.id!=='famous_conviction_pit').map(t=>t.id).join(','))")
note "期望激活清单：对照=$CTRL_PT"
note "期望激活清单：实验=$ARM_PT"

run_ml() { # <tag> <实验名> <期望激活清单> <是否带 --point-types>
  local T="$1" NAME="$2" PT="$3" WITHPT="$4" OUT ID RC=0 LOG E W G STATS PACKLINE PTLINE PID T0
  note "━━ $T 开始（克隆 $BASE，$( [ "$WITHPT" = yes ] && echo '带 --point-types' || echo '原样克隆、继承基底激活表' )）"
  OUT=$(node scripts/clone-experiment.cjs --src "$BASE" --name "$NAME" --desc "$DESC" $( [ "$WITHPT" = yes ] && echo --point-types "$PT" ) 2>&1) || { echo "$OUT" | tail -5 | tee -a "$SUM"; note "FAIL $T 克隆"; return 1; }
  ID=$(echo "$OUT" | grep -a '^NEW_ID=' | tail -1 | cut -d= -f2)
  [ -n "$ID" ] || { echo "$OUT" | tail -5 | tee -a "$SUM"; note "FAIL $T 克隆无 NEW_ID"; return 1; }
  node scripts/tmp-noconv-exptypes.cjs "$ID" "$PT" > "logs/t313-noconv-mainline-$T-exptypes.out" 2>&1 || { tail -3 "logs/t313-noconv-mainline-$T-exptypes.out" | tee -a "$SUM"; note "FAIL $T 克隆产物的有效激活表 ≠ 期望"; return 1; }
  grep -a '^EXP_POINTTYPES' "logs/t313-noconv-mainline-$T-exptypes.out" | tee -a "$SUM"
  note "$T 实验=$ID 名称=$NAME"
  node main.js start-experiment -e "$ID" --force > "logs/t313-noconv-mainline-$ID.out" 2>&1 &
  PID=$!; T0=$(date +%s)
  while kill -0 "$PID" 2>/dev/null; do
    if [ $(( $(date +%s) - T0 )) -gt "$TIMEOUT_S" ]; then kill "$PID" 2>/dev/null; fail "$T 超时 ${TIMEOUT_S}s，已 kill"; fi
    sleep 5
  done
  wait "$PID"; RC=$?
  LOG=$(ls -t logs/experiment-${ID}-*.log 2>/dev/null | head -1)
  [ -n "$LOG" ] || fail "$T 找不到日志 logs/experiment-${ID}-*.log"
  E=$(grep -ac '\[ERROR\]' "$LOG"); W=$(grep -ac '落库失败' "$LOG"); G=$(grep -ac '因子门异常' "$LOG")
  STATS=$(grep -a '收益统计已写入' "$LOG" | tail -1 | sed 's/.*📊 //')
  REPLAY=$(grep -a '回放完成' "$LOG" | tail -1 | sed 's/.*✅ //')
  PACKLINE=$(grep -a '策略包解析' "$LOG" | tail -1 | cut -c1-300)
  PTLINE=$(grep -a 'pointType 模块启用' "$LOG" | tail -1 | sed 's/^.*\] //' | cut -c1-200)
  { echo "EXP=$ID"; echo "HEAD=$(git rev-parse --short HEAD)"; echo "RC=$RC"; echo "LOG=$LOG"; echo "ERROR=$E WRITE_FAIL=$W GATE_EXC=$G"; echo "REPLAY=$REPLAY"; echo "STATS=$STATS"; echo "PACKLINE=$PACKLINE"; echo "PTLINE=$PTLINE"; } | tee "logs/t313-noconv-mainline-$T-done.txt" | tee -a "$SUM"
  [ "$RC" = "0" ] || { note "FAIL $T 引擎退出码 $RC"; return 1; }
  { [ "$E" = "0" ] && [ "$W" = "0" ] && [ "$G" = "0" ]; } || { note "FAIL $T 完整性三条不为 0"; return 1; }
  grep -aq '收益统计已写入' "$LOG" || { note "FAIL $T 日志无「收益统计已写入」"; return 1; }
  grep -aq "PT143" "$LOG" || { note "FAIL $T 引擎横幅没有 PT143"; return 1; }
  note "$T 跑批完成"
  return 0
}

RC=0
run_ml ctrl "t313B70_NOCONVML_${TAG}-w1-ctrl-信念坑开" "$CTRL_PT" no || RC=1
run_ml arm "t313B70_NOCONVML_${TAG}-w1-arm-信念坑关" "$ARM_PT" yes || RC=1
note "T313 续十三 续二 主线对拍结束 rc=$RC"
echo "MAINLINE_DONE $TAG rc=$RC" >> "$SUM"
exit $RC
