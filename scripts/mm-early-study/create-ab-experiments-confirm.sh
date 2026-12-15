#!/bin/bash
# T319 续二 A/B 建行（182 隔离工作树【打过注册表补丁】；只建行不启动）。四窗 × 两臂 = 8 条回测实验行：
#   base = 同代码同树基线：主包 v122 钉包 + 实验级激活表 = 注册表缺省的十个类型（= 停用早买类型）→ 买入前提确认机制不启用
#   arm  = 实验臂：对拍包 + 注册表缺省激活（含早买类型）→ 机制启用
# 用法：bash scripts/mm-early-study/create-ab-experiments-confirm.sh <对拍包 id> [--dry] [轮次后缀]
#   轮次后缀（如 r2）追加在窗口键后（实验名 t319x2-base-gdr2）——同一套包换引擎代码重跑时用，不覆盖上一轮的行。
# 产物：logs/mm-early-study/ab-confirm-ids[.后缀].txt（每行 <role> <窗口键> <id>），并打印跑批命令。
set -uo pipefail
PACK="${1:?用法见文件头}"; DRY="${2:-}"; SUF="${3:-}"
[ -z "$SUF" ] || [[ "$SUF" =~ ^[a-z0-9]+$ ]] || { echo "轮次后缀须为小写字母数字（如 r2）"; exit 1; }
cd "$(dirname "$0")/../.." || exit 1
node scripts/mm-early-study/patch-registry-confirm.cjs --check || { echo "注册表补丁回读断言不过——先跑 patch-registry-confirm.cjs"; exit 1; }
BASE_PACK=5d0f0a00-176b-487f-acea-bc9e2350224b
PT_MAIN='downtrend_recovery_reentry,stall_recovery_reentry,famous_holder_cold_pit,strongbacker_solo_dance,suspected_weak_zhuang,smart_money_trend_climb,steady_trend_climb,market_maker_regular_pit,unfired_low_activity,normal'
# 四个主测窗口的现行基线实验（建行来源；只取其窗口 / 集合 / 其它 config）
declare -A SRC=(
  [gd]='180dc898-6697-4d9e-b4b7-d64c57b1f249'
  [w2]='09bac035-00d3-4822-83fb-637823d8d423'
  [w3]='2f53059e-4508-45d8-854f-6973248a597d'
  [w4]='0d9ae38a-6df7-47a4-901d-c57ae4255ce0'
)
mkdir -p logs/mm-early-study
IDS=logs/mm-early-study/ab-confirm-ids${SUF:+.$SUF}.txt
[ -z "$DRY" ] && : > "$IDS"
mk() {
  local role="$1" w="$2" src="$3"; shift 3
  local out id
  # 窗口键（ids 文件 / 对拍提示用）= 窗口 + 轮次后缀；实验名在下面 --name 里只拼一次
  out=$(node scripts/clone-experiment.cjs --src "$src" --name "t319x2-$role-$w$SUF" --desc "T319 续二 A/B $role（$w$SUF）：做市币-早买待确认 + 3 秒不确认即离场${SUF:+（第 2 轮：早买腿不占冷却 / 让位 / 前提离场撤回合）}" "$@" $DRY 2>&1)
  local rc=$?
  id=$(echo "$out" | sed -n 's/^NEW_ID=//p' | head -1)
  echo "[$role $w] rc=$rc id=${id:-<dry/无>}"
  echo "$out" | grep -a -e '点位类型激活' -e '策略包' -e 'ERROR\|错误\|失败' | cut -c1-260 | sed 's/^/    /'
  [ "$rc" = "0" ] || { echo "$out" | tail -15; return 1; }
  [ -n "$id" ] && echo "$role $w$SUF $id" >> "$IDS"
  return 0
}
RC=0
for w in gd w2 w3 w4; do
  mk base "$w" "${SRC[$w]}" --pack "$BASE_PACK" --point-types "$PT_MAIN" || RC=1
  mk arm  "$w" "${SRC[$w]}" --pack "$PACK" --point-types default || RC=1
done
[ "$RC" = "0" ] || { echo "建行有失败（见上）"; exit 1; }
[ -n "$DRY" ] && { echo "[dry] 未写库"; exit 0; }
echo "━━ 实验行（$(wc -l < "$IDS" | tr -d ' ') 条）"; cat "$IDS"
SPECS=$(awk '{printf "%s:%s ", $1, $3}' "$IDS")
CMP=""
for w in gd w2 w3 w4; do
  b=$(awk -v w="$w$SUF" '$1=="base" && $2==w {print $3}' "$IDS"); a=$(awk -v w="$w$SUF" '$1=="arm" && $2==w {print $3}' "$IDS")   # 窗口键含后缀
  CMP="$CMP $w=$b:$a"
done
cat <<EOF
跑批（182，隔离工作树内）：
  setsid nohup bash scripts/mm-early-study/run-ab-confirm.sh <HEAD 短 sha> <标签> 7200 $SPECS > logs/mm-early-study/run-ab-confirm-<标签>.out 2>&1 &
对拍（跑完后，只读；⚠ heredoc 里的 awk 程序不能写 \$1/\$2——未加引号的 heredoc 会先展开它们）：
  node scripts/mm-early-study/compare-ab-confirm.cjs$CMP
EOF
