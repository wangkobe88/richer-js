#!/usr/bin/env node
'use strict';
/**
 * 插件配置加载：config.default.json ← .claude/strategy-loop.json（项目覆盖，逐键深合并）
 * ← 可选显式 --config 文件。读取插件脚本统一走这里，避免覆盖被默认值吃掉。
 */
const fs = require('fs');
const path = require('path');

const PLUGIN_ROOT = path.resolve(__dirname, '..');
const DEFAULT_CONFIG_FILE = path.join(PLUGIN_ROOT, 'config.default.json');

function isPlainObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(base, override) {
  if (!isPlainObject(base) || !isPlainObject(override)) return override === undefined ? base : override;
  const out = { ...base };
  for (const [k, v] of Object.entries(override)) {
    out[k] = isPlainObject(v) && isPlainObject(out[k]) ? deepMerge(out[k], v) : v;
  }
  return out;
}

function loadMergedConfig(opts = {}) {
  const repoRoot = opts.repoRoot || process.env.RJ_ROOT || path.resolve(PLUGIN_ROOT, '..', '..');
  const files = [DEFAULT_CONFIG_FILE];
  if (opts.project !== false) files.push(path.join(repoRoot, '.claude', 'strategy-loop.json'));
  if (opts.configFile) {
    const explicit = path.resolve(opts.configFile);
    if (explicit !== DEFAULT_CONFIG_FILE) files.push(explicit);
  }
  let cfg = {};
  for (const f of files) {
    if (!fs.existsSync(f)) continue;
    cfg = deepMerge(cfg, JSON.parse(fs.readFileSync(f, 'utf8')));
  }
  return cfg;
}

module.exports = { deepMerge, loadMergedConfig, DEFAULT_CONFIG_FILE, PLUGIN_ROOT };
