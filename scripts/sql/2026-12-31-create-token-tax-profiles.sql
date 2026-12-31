-- 新表：token_tax_profiles（代币级税率档案；全局资产，不挂 experiment_id FK）
-- 数据来源：链上 view（flap Portal.getTokenV8Safe；four.meme Helper3.getTokenInfo
--   + TokenManager2._tokenInfos + token 合约 feeRate/feeRateBuy/feeRateSell）
-- 写入口：richer-cli token-tax-backfill（历史回填；--commit 才写）
-- 口径：buy_tax_bps / sell_tax_bps 统一 bps（100 = 1%）；确认无税=0；读失败=NULL
--   （read_status='failed'，绝不冒充 0）。raw 保存链上原始字段以便口径修正重放。

CREATE TABLE IF NOT EXISTS token_tax_profiles (
    token_address    TEXT PRIMARY KEY,
    platform         TEXT NOT NULL,
    chain_id         INTEGER NOT NULL DEFAULT 56,
    buy_tax_bps      INTEGER,
    sell_tax_bps     INTEGER,
    is_tax_token     BOOLEAN,
    protocol_fee_bps INTEGER,
    raw_version      TEXT,
    creator_type     INTEGER,
    template         NUMERIC,
    x_mode           BOOLEAN,
    tax_duration_sec BIGINT,
    tax_expires_at   TIMESTAMPTZ,
    lp_fee_profile   INTEGER,
    dex_id           INTEGER,
    quote_token      TEXT,
    raw              JSONB NOT NULL,
    read_status      TEXT NOT NULL,
    read_error       TEXT,
    source           TEXT NOT NULL,
    schema_version   INTEGER NOT NULL DEFAULT 1,
    observed_block   BIGINT,
    first_seen_at    TIMESTAMPTZ DEFAULT now(),
    last_verified_at TIMESTAMPTZ DEFAULT now(),
    updated_at       TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_token_tax_profiles_platform_tax
    ON token_tax_profiles (platform, is_tax_token);
