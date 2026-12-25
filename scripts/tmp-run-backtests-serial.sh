#!/bin/bash
# 串行回测跑批器（182，对拍工作树内；由 ssh 里 setsid nohup 调用）：闸门 → 逐个实验起跑到结束 → 完整性三条 → 汇总文件。
#   用法：[ENGINE=rust|js] [EXPECT_FP=FP75] setsid nohup bash scripts/tmp-run-backtests-serial.sh [--engine=rust|js] <须是 HEAD 祖先的提交> <标签> <超时秒> <期望的注册表版本 PT…> <期望的主包版本 v…> <实验id> [<实验id> …] > logs/run-serial-<标签>.out 2>&1 &
#     ENGINE/--engine（缺省 rust）：rust → `[<richer-cli>, backtest, -e <id>, --force]`；显式 js → 原 `node main.js start-experiment -e <id> --force`
#     RICHER_CLI_BIN（次选 RICHER_BIN）→ WT/rust/target/release/richer-cli；缺失/源码比二进制新时自动在 WT 内离线构建
#     `cargo build --release --offline --locked --manifest-path rust/Cargo.toml -p richer-cli --bin richer-cli`（尊重 CARGO/CARGO_TARGET_DIR）
#     EXPECT_FP（可选，缺省 FP75）：树内因子门版本须等于它——对拍臂带着别的因子门版本（如新增显式激活臂的本地补丁提交）时显式给出
#   闸门（红线 15）：指定提交是 HEAD 的祖先 ∧ 工作树已跟踪文件干净 ∧ 树内打印并断言版本（注册表 = 期望 PT、普通做市币激活；T362 起强势做市币可激活）∧ 树内没有别的回测在跑（backtest 模式；虚拟实验 virtual 独立跑、不拦——2026-12-12 用户裁定）；
#   每个实验的引擎横幅须含期望的 PT 与主包版本。
#   每个实验：起跑后等到进程退出 → 日志须有「收益统计已写入」→ [ERROR] / 落库失败 / 因子门异常 三条为 0 → 引擎横幅里的版本串留档。
#   回测跑没跑完不能看 experiments.status——看日志「收益统计已写入」+ 进程是否退出（T288 教训）。
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$WT" || exit 1
mkdir -p logs

usage() {
  echo "用法：tmp-run-backtests-serial.sh [--engine=rust|js] <须是 HEAD 祖先的提交> <标签> <超时秒> <期望 PT> <期望主包版本> <实验id>…"
}

# 解析 --engine / --help，其余保持位置参数顺序
ENGINE_CLI=""
POSITIONAL=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --help|-h) usage; exit 0 ;;
    --engine=*) ENGINE_CLI="${1#--engine=}"; shift ;;
    --engine)
      [ "$#" -ge 2 ] || { echo "--engine 缺少值（rust|js）" >&2; exit 1; }
      ENGINE_CLI="$2"; shift 2 ;;
    *) POSITIONAL+=("$1"); shift ;;
  esac
done
if [ "${#POSITIONAL[@]}" -gt 0 ]; then set -- "${POSITIONAL[@]}"; else set --; fi
ENGINE="${ENGINE_CLI:-${ENGINE:-rust}}"
case "$ENGINE" in
  rust|js) ;;
  *) echo "ENGINE 仅支持 rust|js（当前 ${ENGINE}）" >&2; exit 1 ;;
esac
export ENGINE

ANCESTOR="${1:-}"; TAG="${2:-}"; TIMEOUT_S="${3:-3600}"; EXPECT_PT="${4:-}"; EXPECT_PACK="${5:-}"; shift 5 2>/dev/null || true
EXPECT_FP="${EXPECT_FP:-FP75}"
[ -n "$ANCESTOR" ] && [ -n "$TAG" ] && [ -n "$EXPECT_PT" ] && [ -n "$EXPECT_PACK" ] && [ "$#" -ge 1 ] || { usage; exit 1; }
SUM="logs/run-serial-$TAG-summary.txt"
rm -f "$SUM"
note() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$SUM"; }
fail() { note "FAIL $*"; echo "SERIAL_DONE $TAG rc=1" >> "$SUM"; exit 1; }

note "◆ 串行跑批标签=$TAG | ENGINE=$ENGINE | 超时 ${TIMEOUT_S}s"
note "━━ 闸门① 工作树已跟踪文件干净；HEAD 含指定提交 $ANCESTOR"
OTHER=$(git status --short | grep -v '^??' || true)
[ -z "$OTHER" ] || fail "工作树有已跟踪文件改动: $OTHER"
git merge-base --is-ancestor "$ANCESTOR" HEAD || fail "HEAD $(git rev-parse --short HEAD) 不含指定提交 $ANCESTOR"
note "━━ 闸门② 树内版本断言"
node -e "
const R=require('./src/market-analysis/point-type-router.js');
const FP=require('./src/market-analysis/factor-pre-buy-check.js');
const S=require('./src/market-analysis/sell-point-type-router.js');
console.log('VERSION_CHECK HEAD='+process.argv[1]+' PT='+R.POINT_TYPE_VERSION+' FP='+FP.FACTOR_PREBUY_VERSION+' SPT='+S.SELL_POINT_TYPE_VERSION
  +' active='+R.POINT_TYPES.filter(t=>t.active!==false).map(t=>t.id).join(','));
const mm=R.POINT_TYPES.find(t=>t.id==='market_maker_regular_pit');
const ok=R.POINT_TYPE_VERSION===process.argv[2]&&!!mm&&mm.active===true&&!!R.POINT_TYPES.find(t=>t.id==='market_maker_rhythm_pit')&&FP.FACTOR_PREBUY_VERSION===process.argv[3];
console.log('  普通做市币因子门激活臂='+JSON.stringify(mm.policy.factorCheckArmActivate));
process.exit(ok?0:3);
" "$(git rev-parse --short HEAD)" "$EXPECT_PT" "$EXPECT_FP" || fail "树内版本断言不过（期望 $EXPECT_PT / $EXPECT_FP / 普通做市币激活；T362 起强势做市币可激活，不再要求其停用）"
# 只检查「别的回测在跑」（backtest 模式）——虚拟实验（virtual）独立跑、不拦
# （2026-12-12 用户裁定「虚拟实验不能被回测影响，回测同一时间只跑一个」）
RUNNING_BT=$(node scripts/tmp-check-running-backtest.cjs 2>/dev/null || true)
[ -z "$RUNNING_BT" ] || fail "有别的回测在跑（同一时间只跑一个回测）：$RUNNING_BT"
note "闸门通过：HEAD=$(git rev-parse --short HEAD)"

RUST_BIN=""
if [ "$ENGINE" = "rust" ]; then
  note "━━ 闸门④ Rust 引擎二进制解析（RICHER_CLI_BIN → WT/rust/target/release/richer-cli；缺失/过期自动离线构建）"
  BIN_JSON=$(node scripts/lib/richer-tool-dispatch.cjs --resolve-bin --wt "$WT") || fail "Rust 引擎二进制不可用（构建/解析失败，见上方输出）"
  BIN_INFO=$(printf '%s' "$BIN_JSON" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const j=JSON.parse(s);process.stdout.write([j.path,j.sha256,j.head||'?',j.source,j.built?'1':'0',j.asserted?'WT-COMMIT':'EXTERNAL'].join('\\t'));}catch(e){process.stderr.write(String(e));process.exit(1);}})") || fail "Rust 二进制解析输出异常"
  IFS=$'\t' read -r RUST_BIN RUST_SHA RUST_HEAD RUST_SOURCE RUST_BUILT RUST_ASSERT <<< "$BIN_INFO"
  [ -n "$RUST_BIN" ] && [ -x "$RUST_BIN" ] || fail "Rust 二进制不可执行: ${RUST_BIN:-<empty>}"
  note "Rust 二进制审计: PATH=$RUST_BIN SHA256=$RUST_SHA HEAD=$RUST_HEAD SOURCE=$RUST_SOURCE BUILT=$RUST_BUILT ASSERT=$RUST_ASSERT"
else
  note "引擎：JS 回退（node main.js start-experiment；ENGINE=js / --engine=js）"
fi

RC=0
for ID in "$@"; do
  note "━━ $ID 开始（ENGINE=${ENGINE}）"
  if [ "$ENGINE" = "rust" ]; then
    "$RUST_BIN" backtest -e "$ID" --force > "logs/run-serial-$TAG-$ID.out" 2>&1 &
  else
    node main.js start-experiment -e "$ID" --force > "logs/run-serial-$TAG-$ID.out" 2>&1 &
  fi
  PID=$!; T0=$(date +%s)
  while kill -0 "$PID" 2>/dev/null; do
    if [ $(( $(date +%s) - T0 )) -gt "$TIMEOUT_S" ]; then kill "$PID" 2>/dev/null; fail "$ID 超时 ${TIMEOUT_S}s，已 kill"; fi
    sleep 5
  done
  wait "$PID"; ERC=$?
  LOG=$(ls -t logs/experiment-${ID}-*.log 2>/dev/null | head -1)
  [ -n "$LOG" ] || { note "FAIL $ID 找不到日志"; RC=1; continue; }
  E=$(grep -ac '\[ERROR\]' "$LOG"); W=$(grep -ac '落库失败' "$LOG"); G=$(grep -ac '因子门异常' "$LOG")
  STATS=$(grep -a '收益统计已写入' "$LOG" | tail -1 | sed 's/.*📊 //')
  REPLAY=$(grep -a '回放完成' "$LOG" | tail -1 | sed 's/.*✅ //')
  PACKLINE=$(grep -a '策略包解析' "$LOG" | tail -1 | sed 's/^.*\] //' | cut -c1-260)
  PTLINE=$(grep -a 'pointType 模块启用' "$LOG" | tail -1 | sed 's/^.*\] //' | cut -c1-200)
  TYPES=$(grep -a '点位类型\|pointType' "$LOG" | grep -a '激活\|不激活\|停用' | head -4 | sed 's/^.*\] //' | cut -c1-300)
  { echo "EXP=$ID"; echo "HEAD=$(git rev-parse --short HEAD)"; echo "RC=$ERC"; echo "LOG=$LOG"; echo "ERROR=$E WRITE_FAIL=$W GATE_EXC=$G"; echo "REPLAY=$REPLAY"; echo "STATS=$STATS"; echo "PACK=$PACKLINE"; echo "PT=$PTLINE"; echo "TYPES=$TYPES"; echo "ENGINE=$ENGINE"; } | tee "logs/run-serial-$TAG-$ID-done.txt" | tee -a "$SUM"
  OK=1
  [ "$ERC" = "0" ] || { note "FAIL $ID 引擎退出码 ${ERC}（见 logs/run-serial-$TAG-$ID.out 尾部）"; OK=0; }
  { [ "$E" = "0" ] && [ "$W" = "0" ] && [ "$G" = "0" ]; } || { note "FAIL $ID 完整性三条不为 0"; OK=0; }
  grep -aq '收益统计已写入' "$LOG" || { note "FAIL $ID 日志无「收益统计已写入」"; OK=0; }
  grep -aq "$EXPECT_PACK" "$LOG" || { note "FAIL $ID 引擎横幅没有主包 $EXPECT_PACK"; OK=0; }
  grep -aq "$EXPECT_PT" "$LOG" || { note "FAIL $ID 引擎横幅没有 $EXPECT_PT"; OK=0; }
  [ "$OK" = "1" ] && note "$ID 跑批完成（用时 $(( $(date +%s) - T0 ))s）" || RC=1
done
note "串行回测结束 rc=$RC"
echo "SERIAL_DONE $TAG rc=$RC" >> "$SUM"
exit $RC
