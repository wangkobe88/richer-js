#!/bin/bash
# T290 对拍串行跑批器（182；一次一个引擎——别的回测引擎在跑就等它退出）。
# plan 行：name|基底实验id|arm|窗口标签      arm=base → 工作树 /home/ubuntu/richer-js-t290base（主包 trading-standard-v1 现行版 + main 代码）
#                                              arm=ab   → 工作树 /home/ubuntu/richer-js-t290ab（对拍包 t290-ab-endpass + 注册表放行臂补丁 <版本>-AB290）
# 每臂：闸门（HEAD / 已跟踪文件干净 / 注册表判据与版本串 / 因子键）→ 等无其它回测引擎 → 核对基底与窗口、同名实验不得已存在
#       → 克隆（--point-types 显式清单：现行缺省激活类型 minus 未正式发布的做市类型）→ 启动（setsid nohup）→ 启动 90s 核对
#       → 按 PID 等退出 → 完整性三条（ERROR / 落库失败 / 因子门异常）→ 汇总行落 results.txt（行：name|arm|label|实验id|提交|秒|退出码|ERROR|落库失败|因子门异常|OK/CHECK）
# 目标提交 / 基底版本串 / 窗口表：/home/ubuntu/scratch-t290/{want-base,want-ab,want-base-version,windows}.txt（windows.txt 行格式：窗口标签|起始|结束）
# 用法（182）：cd /home/ubuntu/richer-js-t290base && (setsid nohup bash scripts/t290-serial-run.sh > /home/ubuntu/scratch-t290/serial.out 2>&1 < /dev/null &)
set -u
S=${S:-/home/ubuntu/scratch-t290}
WT_BASE=${WT_BASE:-/home/ubuntu/richer-js-t290base}
WT_AB=${WT_AB:-/home/ubuntu/richer-js-t290ab}
DRY=${DRY:-0}                        # DRY=1：闸门 / 基底 / 同名检查走到克隆前为止（本地冒烟用，不写库不启动）
LOG=$S/serial.log
RESULTS=$S/results.txt
PLAN=${PLAN:-$S/plan.txt}
AB_PACK=t290-ab-endpass
MAIN_PACK=trading-standard-v1
POINT_TYPES=normal,famous_holder_cold_pit,strongbacker_solo_dance,famous_conviction_pit,steady_trend_climb,suspected_weak_zhuang,unfired_low_activity,high_activity_pullback_low
MAXWAIT_S=${MAXWAIT_S:-21600}        # 单臂最长等待（秒）；超时只标记、不杀进程
export NODE_OPTIONS=--max-old-space-size=8192
ts() { date -u '+%m-%d %H:%M:%S'; }
say() { echo "[$(ts)] $*"; }
# 只认 node 真身：ps -eo pid=,comm=,args= 的列是 $1=PID $2=COMM $3="node" $4="src/run-engine.js"（不用 pgrep -f——会匹配到别的会话的等待命令行）
other_engines() { ps -eo pid=,comm=,args= | awk '($2=="node"||$2=="MainThread") && $4=="src/run-engine.js" {print $1}' | tr '\n' ' '; }
alive() { local s; s=$(ps -o stat= -p "$1" 2>/dev/null | tr -d ' '); [ -n "$s" ] && [ "${s:0:1}" != "Z" ]; }
versions() { grep -ao 'PT[0-9][0-9A-Za-z-]*' "$1" 2>/dev/null | sort | uniq -c | tr '\n' ' '; }

run_one() {
  local name=$1 src=$2 arm=$3 label=$4 WT WANT BASEVER
  BASEVER=$(cat "$S/want-base-version.txt")
  case "$arm" in
    base) WT=$WT_BASE; WANT=$(cat "$S/want-base.txt");;
    ab) WT=$WT_AB; WANT=$(cat "$S/want-ab.txt");;
    *) say "⛔ $name 未知臂 $arm"; return 2;;
  esac
  say "▶ ${name}（$arm @ ${WANT}，窗口 ${label}）开始"
  # ── 闸门 ──
  local H; H=$(git -C "$WT" rev-parse --short HEAD)
  [ "$H" = "$WANT" ] || { say "⛔ $name 工作树 HEAD=$H ≠ $WANT"; return 2; }
  local dirty; dirty=$(git -C "$WT" status --porcelain --untracked-files=no)
  [ -z "$dirty" ] || { say "⛔ $name 工作树已跟踪文件不干净：$dirty"; return 2; }
  (cd "$WT" && node scripts/tmp-t290-ab-patch.cjs --check --expect "$arm" --base-version "$BASEVER") || { say "⛔ $name 闸门（判据 / 版本串 / 因子键）未过"; return 2; }
  # ── 等别的回测引擎 ──
  local w=0 P
  while :; do P=$(other_engines); [ -z "$P" ] && break; [ "$w" -eq 0 ] && say "   等其它回测引擎退出（PID ${P}）"; sleep 20; w=$((w+20)); [ "$w" -ge "$MAXWAIT_S" ] && { say "⛔ $name 等待超时"; return 2; }; done
  # ── 基底 / 同名 ──
  # 两段查询的输出都带前缀、按前缀取行——dbManager 初始化会往 stdout 打「数据库客户端已初始化」，不能整段捕获
  local info; info=$(cd "$WT" && node -e '
const { dbManager } = require("./src/services/dbManager");
(async () => { const c = dbManager.getClient(); const r = await c.from("experiments").select("trading_mode,status,experiment_name,config").eq("id", process.argv[1]).single();
  if (r.error) { console.log("INFO|ERR " + r.error.message); return; }
  if (!r.data) { console.log("INFO|MISSING"); return; } const b = (r.data.config || {}).backtest || {};
  console.log("INFO|" + [r.data.trading_mode, r.data.status, r.data.experiment_name, b.startTime, b.endTime, String((r.data.config || {}).strategyId || "").slice(0, 8)].join("|")); })().catch((e) => { console.log("INFO|ERR " + e.message); });' "$src" | grep -a '^INFO|' | tail -1 | cut -d'|' -f2-)
  say "   基底 $src → $info"
  local mode; mode=${info%%|*}
  [ "$mode" = "backtest" ] || { say "⛔ $name 基底不是回测实验（${info}）"; return 2; }
  local wstart wend; wstart=$(grep -a "^$label|" "$S/windows.txt" | tail -1 | cut -d'|' -f2); wend=$(grep -a "^$label|" "$S/windows.txt" | tail -1 | cut -d'|' -f3)
  { [ -n "$wstart" ] && [ -n "$wend" ]; } || { say "⛔ windows.txt（行格式 label|start|end）里没有窗口 $label"; return 2; }
  case "$info" in *"|$wstart|$wend|"*) ;; *) say "⛔ $name 基底窗口与 windows.txt 的 ${label}（${wstart} ~ ${wend}）不符：$info"; return 2;; esac
  local dup; dup=$(cd "$WT" && node -e '
const { dbManager } = require("./src/services/dbManager");
(async () => { const c = dbManager.getClient(); const r = await c.from("experiments").select("id,status").eq("experiment_name", process.argv[1]);
  if (r.error) { console.log("DUP|ERR " + r.error.message); return; }
  console.log("DUP|" + (r.data || []).map((x) => x.id.slice(0, 8) + ":" + x.status).join(",")); })().catch((e) => { console.log("DUP|ERR " + e.message); });' "$name" | grep -a '^DUP|' | tail -1 | cut -d'|' -f2-)
  case "$dup" in ""|ERR*) ;; *) say "⛔ $name 同名实验已存在（${dup}）——不重复克隆"; return 2;; esac
  if [ "$DRY" = "1" ]; then say "   DRY：闸门 / 基底 / 同名检查通过，到此为止（将在这里克隆：arm=$arm pack=$( [ "$arm" = "ab" ] && echo "$AB_PACK" || echo "${MAIN_PACK}（继承基底）" )）"; return 0; fi
  # ── 克隆（只建行）──
  local cargs=(--src "$src" --name "$name" --point-types "$POINT_TYPES")
  if [ "$arm" = "ab" ]; then cargs+=(--pack "$AB_PACK"); fi
  (cd "$WT" && node scripts/clone-experiment.cjs "${cargs[@]}") > "$S/clone-$name.log" 2>&1
  local rc=$?
  [ "$rc" -eq 0 ] || { say "⛔ $name 克隆失败（rc=${rc}）："; tail -6 "$S/clone-$name.log" | cut -c1-220; return 2; }
  local ID; ID=$(grep -a '^NEW_ID=' "$S/clone-$name.log" | tail -1 | cut -d= -f2)
  [ -n "$ID" ] || { say "⛔ $name 克隆未产出 NEW_ID："; tail -6 "$S/clone-$name.log" | cut -c1-220; return 2; }
  local packline wantpack; wantpack=$MAIN_PACK; [ "$arm" = "ab" ] && wantpack=$AB_PACK
  packline=$(grep -a '^引用策略包: ' "$S/clone-$name.log" | tail -1)
  case "$packline" in "引用策略包: $wantpack v"*) ;; *) say "⛔ $name 引用策略包不符：$packline"; return 2;; esac
  local ptline act; ptline=$(grep -a '^点位类型激活（实验级覆盖）: ' "$S/clone-$name.log" | tail -1)
  act=$(printf '%s' "$ptline" | sed -E 's/^.*: 激活 (.*?) \| 未激活 .*$/\1/' | tr '/' ',')
  case ",$act," in *",market_maker_rhythm_pit,"*) say "⛔ $name 做市类型被激活：$ptline"; return 2;; esac
  case ",$act," in *",high_activity_pullback_low,"*) ;; *) say "⛔ $name 激活清单缺 high_activity_pullback_low：$ptline"; return 2;; esac
  say "   克隆 $name = ${ID}｜${packline}｜${ptline}｜$(grep -a '^窗口: ' "$S/clone-$name.log" | tail -1)"
  # ── 启动 ──
  local out="$S/$name.out" pid
  cd "$WT" || return 2
  setsid nohup node src/run-engine.js "$ID" > "$out" 2>&1 < /dev/null &
  pid=$!
  echo "$pid" > "$S/$name.pid"
  say "   已启动 $name = ${ID}（PID ${pid}，${WT}，NODE_OPTIONS=${NODE_OPTIONS}）"
  local i; for i in 1 2 3 4 5 6; do sleep 2; ps -o args= -p "$pid" 2>/dev/null | grep -q 'src/run-engine.js' && break; done
  ps -o args= -p "$pid" 2>/dev/null | grep -q 'src/run-engine.js' || say "   ⚠ PID $pid 不是回测引擎进程（$(ps -o args= -p "$pid" 2>/dev/null | cut -c1-80)）——按 PID 等待可能失效"
  sleep 90
  if alive "$pid"; then
    say "   90s：在跑｜回测引擎标记 $(grep -ac '\[BacktestEngine\]' "$out")｜时间范围通道 $(grep -ac '时间范围通道' "$out")｜实时采集标记 $(grep -ac 'AnkrWsCollector 新代币入池' "$out")｜版本串 $(versions "$out")"
    say "   $(grep -a '策略包解析' "$out" | tail -1 | cut -c1-260)"
    if grep -aq 'AnkrWsCollector 新代币入池' "$out"; then say "   ⚠⚠ 出现实时采集标记=误跑实时虚拟盘，请人工处置（未自动 kill）"; fi
  else
    say "   ⚠ 启动 90s 内进程已退出，日志尾部："; tail -15 "$out" | cut -c1-220
  fi
  # ── 等退出 ──
  local t0 el; t0=$(date +%s)
  while alive "$pid"; do
    sleep 20
    el=$(( $(date +%s) - t0 ))
    if [ $((el % 600)) -lt 20 ]; then say "   …已跑 $((el / 60)) 分钟｜$(tail -1 "$out" | cut -c1-170)"; fi
    if [ "$el" -ge "$MAXWAIT_S" ]; then say "⛔ $name 超过 ${MAXWAIT_S}s 仍在跑——停止等待（进程未动），串行中止"; return 2; fi
  done
  wait "$pid" 2>/dev/null; rc=$?
  sleep 12
  el=$(( $(date +%s) - t0 ))
  local e f g done_line flag; e=$(grep -ac "\[ERROR\]" "$out"); f=$(grep -ac "落库失败" "$out"); g=$(grep -ac "因子门异常" "$out")
  done_line=$(grep -a "收益统计已写入\|回放完成" "$out" | tail -1 | cut -c1-220)
  flag=OK; { [ "$e" != "0" ] || [ "$f" != "0" ] || [ "$g" != "0" ] || [ -z "$done_line" ]; } && flag=CHECK
  say "■ $name 完成（${flag}）：用时 $((el / 60)) 分 $((el % 60)) 秒｜退出码 ${rc}｜ERROR=$e 落库失败=$f 因子门异常=${g}｜版本串 $(versions "$out")｜$done_line"
  echo "$name|$arm|$label|$ID|$WANT|$el|$rc|$e|$f|$g|$flag" >> "$RESULTS"
  if [ "$flag" != "OK" ]; then say "   ⚠ 完整性 / 完成标记未全过，日志尾部："; tail -12 "$out" | cut -c1-220; fi
  return 0
}

{
  say "T290 串行开始｜plan=${PLAN}｜point-types=${POINT_TYPES}｜MAXWAIT_S=$MAXWAIT_S"
  while IFS='|' read -r -u 3 name src arm label || [ -n "${name:-}" ]; do
    [ -z "${name:-}" ] && continue
    case "$name" in '#'*) continue;; esac
    run_one "$name" "$src" "$arm" "$label"; rc=$?
    if [ "$rc" -eq 2 ]; then say "串行中止（结构性失败）"; break; fi
  done 3< "$PLAN"
  say "T290-SERIAL-DONE"
} >> "$LOG" 2>&1
