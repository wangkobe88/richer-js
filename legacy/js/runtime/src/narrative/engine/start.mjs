/**
 * 叙事分析引擎启动脚本（带环境变量预加载）
 *
 * 这个文件专门用于先加载环境变量，然后再导入实际引擎代码
 * 解决 ESM 模块加载时环境变量尚未设置的问题
 */

// 封存守卫（2026-12-25）：legacy JS 服务默认禁止触发；仅明确指令下 RICHER_ENABLE_LEGACY_JS=1 才可运行。
if (process.env.RICHER_ENABLE_LEGACY_JS !== '1') {
  console.error('⛔ JS 旧版叙事引擎已封存（Gate 0 不迁移），默认禁止触发；仅在明确指令下设置 RICHER_ENABLE_LEGACY_JS=1。');
  process.exit(2);
}

// 步骤1: 导入并配置 dotenv（必须在导入任何其他模块之前）
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import dotenv from 'dotenv';

// 获取当前模块的目录（ESM 中没有 __dirname）
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// 使用绝对路径加载环境变量
dotenv.config({ path: resolve(__dirname, '../../../config/.env') });

// 步骤2: 验证环境变量已加载
if (!process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) {
  console.error('❌ SUPABASE_URL 和 SUPABASE_ANON_KEY 环境变量必须设置');
  console.error('请检查 config/.env 文件是否正确配置');
  process.exit(1);
}

// 步骤3: 导入并启动引擎
import('./engine.mjs').catch(err => {
  console.error('❌ 引擎启动失败:', err.message);
  process.exit(1);
});
