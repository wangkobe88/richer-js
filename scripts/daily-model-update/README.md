# daily-model-update — Daily 例行画像更新（182）

迁自 pumpfun-wss-trader（2026-09-27）。cron 每日两次自动维护离线资产，供 TPA/FA 消费：

```
step3  token 分类    最新 N 个 virtual 实验的全史 ticks 离线重分类 → token_profiles
                    （build-token-profiles.cjs 逐实验跑，upsert 幂等；N=STEP3_SCOPE_LIMIT||10）
step4  钱包画像     高频钱包（tick≥3，--days 14）离线全历史 profile → wallet_offline_profiles
                    （build-wallet-profiles.cjs；须在 step3 后——依赖 token_profiles 的
                     flash_crash_period/first_tick_time 算 bad_action 靶向率）
step5  sybil 名单    过去 14 天重扫 wss_price_ticks → copy-trade-pairs.json.gz → 大簇名单
                    → config/rosters/sybil-clusters.json
                    （scan-copy-trade-clusters --days 14 不带 --commit → build-sybil-clusters
                     --commit（默认 edgeMode=and 双高判据）→ 有变化自动 git commit/push）
```

母版 step1/2/6（轮换记录/回测对比/实验轮换/ML）按迁移裁定排除；richer-js 新增 step5。

## 部署（182）

1. 建表：Supabase SQL Editor 执行 `scripts/sql/create-model-iteration-metrics.sql`（幂等）
2. `chmod +x scripts/daily-model-update/cron-run-daily.sh`
3. crontab（182 系统时区 Asia/Shanghai）：
   ```
   30 6,22 * * * /home/ubuntu/richer-js/scripts/daily-model-update/cron-run-daily.sh
   ```
4. 手动首跑（先于 cron 验证一遍）：
   ```
   cd /home/ubuntu/richer-js && NODE_OPTIONS=--max-old-space-size=12288 node scripts/daily-model-update/run-daily.js
   ```

## 断点续跑

- **step 级**：`run-daily.js` 每步前查 `metrics[stepKey].done === true` 才跳过。
  ★不是母版的「键存在即跳过」——step3 每实验增量写 metrics（done:false），键在中途就存在
- **实验级**（step3 内部）：每跑完一个实验立即落盘 `per_experiment`（tokens!=null 为已完），
  中途失败重跑时已完实验不重复拉全史 ticks
- **失败**：当前步 fail + exit(1)，下次 cron 触发 resumeOrStart 自动续跑（failed 也续）
- **僵尸**：running >24h（上次进程死了没 fail）→ fail + 新建新 iteration 从头跑

## 监控

页面 `/model-metrics`（纯只读，无手动触发——cron 专属）：每轮状态/当前步/step3·step4 核心数字/
进行中进度/详情 modal（完整 metrics JSON + error）。API：`/api/model-metrics`（status 过滤 + 分页）、
`/api/model-metrics/:id`。

## 维护要点

- **stdout 是协议**：step3/step4/step5 靠 `lib/parse.js` 正则从子进程 stdout 提取指标。改
  build-token-profiles / build-wallet-profiles / scan-copy-trade-clusters / build-sybil-clusters
  的 console.log 文案必须同步 parse.js + `test/_test_daily_parse_summary.cjs` fixture（漂移后果：
  指标静默 null，页面显 —，不崩；step4/step5 核心字段 null 会显式 throw）
- **step5 自动 commit/push**：只提交 `config/rosters/sybil-clusters.json`（**语义 diff 变化才提交**，
  忽略 generatedAt；sanity gate 拒空/异常小名单与相对上版 >50% 权重变动、build 计数不符）；
  commit 收窄到目标路径（`git commit -m ... -- <pathspec>`）；push 失败会 `pull --rebase` 重试一次
  （失败 `rebase --abort` 后 fail-loud），下轮续跑。引擎进程加载名单是启动静态快照，例行更新后
  需下次重启实验才生效。scan 不带 `--commit` → 不碰 copy-wallet-roster
- **回滚说明**：`--edge-mode or` 重建的是「当前 14 天窗的单边 OR 名单」（12-22 = 1388 钱包巨簇版，
  已证明失去选择性），**不等于** 2026-10-26 旧名单；要回滚旧实盘口径须固定旧 roster 文件：
  `git checkout 7b77bdfc -- config/rosters/sybil-clusters.json`（10-26 旧 1222 钱包）并暂停/回退
  step5（否则下次 step5 会按 AND 重建并因 sanity gate 钱包 churn>50% 拒推 fail-loud）；回滚后
  重启实验时核对启动加载日志钱包数。**注意**：名单切换会改变 `sybilClusterHolderCircPct`/
  `holdersExSybil` 驱动的已激活臂（HHR overhang / HMCT thin / early real_holders_thin）行为，
  切换前须做五窗引擎 A/B（见 case run skeptic 裁决 `loop-20261222-0850Z-sybil-and-review`）。
- 日志：`logs/daily-cron-YYYYMMDD-HHMM.log`（每触发一个文件）
- flock 锁 `/tmp/richer-daily.lock`（与 182 同机母版 pumpfun 的 `/tmp/daily-model.lock` 互相独立）
- step3 逐实验循环可能小时级（跨实验重复 token 重复拉）；间隔 15.5h + flock 不会叠跑，
  首跑后按实测可 `STEP3_SCOPE_LIMIT` 调小
