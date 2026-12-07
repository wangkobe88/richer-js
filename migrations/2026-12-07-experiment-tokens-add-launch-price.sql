-- 每票真实发行价 P₀（2026-12-07：currentVsLaunchPct 落逐票真实发行价口径）
--
-- launch_price_bnb（experiment_tokens）：per-token 真实发行价（BNB 域）。
--   four.meme = TokenManager2 _tokenInfos 读 maxRaising × 3.1888e-10 / 1e18 × quote→BNB 汇率；
--   flap = 首 ~30 笔 tick 恒积曲线反解 P₀ = R/(1e9+h)。
--   创建后不变，回填脚本/collector 写一次；nullable = 旧票未回填时引擎回落平台常量。
--
-- nullable（PG 不重写表），旧引擎/旧路由零破坏。

ALTER TABLE public.experiment_tokens ADD COLUMN IF NOT EXISTS launch_price_bnb numeric;

-- 回填脚本按 platform 过滤 + 引擎按 token 读（.eq('token_address') 已走主键/唯一索引）
CREATE INDEX IF NOT EXISTS idx_experiment_tokens_launch_price
  ON public.experiment_tokens (platform) WHERE launch_price_bnb IS NULL;
