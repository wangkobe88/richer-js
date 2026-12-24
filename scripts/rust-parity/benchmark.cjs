#!/usr/bin/env node
// T1 ConditionEvaluator 性能基准驱动（JS in-process ↔ Rust CLI 纯求值计时）。
// 零 DB 零网络。
//
// 用法:
//   node scripts/rust-parity/benchmark.cjs --module strategy.condition \
//        --expressions 300 --frames 100 [--iters 9] [--seed 20261224] [--json] [--no-build]
// 退出码: 0=完成（含未达 2×，结果如实输出） 1=校验失败（JS/Rust checksum 不一致）
//         2=用法/构建/驱动错误
//
// 口径:
//   - 同一批条件表达式（真实 pointType/sellPointType/pack 腿 + 随机合法表达式）与
//     同一批固定因子帧，喂给 JS 真实 ConditionEvaluator 与 Rust `richer parity
//     condition-bench`。
//   - 两侧都先预热（parse 缓存 + evaluateTri 编译缓存命中）再计时 K 轮；
//     JS 计时为同进程 process.hrtime.bigint()；Rust 纯求值计时为 CLI 进程内
//     Instant::now()（不含进程启动/JSON I/O）；另报告 Rust CLI 整进程 wall
//     与折算 e2e ns/op 供参考。
//   - checksum（FNV-1a 64）逐轮结果与两侧对锁，确保测的是同一批求值。

'use strict';

const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const enc = require(path.join(ROOT, 'scripts/rust-parity/strategy-fixtures-encoding.cjs'));
const fuzz = require(path.join(ROOT, 'scripts/rust-parity/fuzz.cjs'));
const cli = require(path.join(ROOT, 'scripts/rust-parity/condition-parity-cli.cjs'));

const DEFAULT_EXPRESSIONS = 300;
const DEFAULT_FRAMES = 100;
const DEFAULT_ITERS = 7;
const DEFAULT_WARMUP = 2;
const DEFAULT_SEED = 20261224;

// FNV-1a 32-bit（两侧同构；JS 侧用 Math.imul 避免 BigInt 计入计时开销）
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

function fnvCode(hash, code) {
    hash = (hash ^ code) >>> 0;
    return Math.imul(hash, FNV_PRIME) >>> 0;
}

function hashHex(hash) {
    return '0x' + (hash >>> 0).toString(16).padStart(8, '0');
}

function median(arr) {
    const s = arr.slice().sort((a, b) => a - b);
    const n = s.length;
    if (n === 0) return NaN;
    return n % 2 === 1 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

function summarize(itersNs, evalsPerIter) {
    const perOp = itersNs.map((ns) => ns / evalsPerIter);
    const med = median(perOp);
    return {
        evalsPerIter,
        iters: itersNs.length,
        itersNs,
        medianNsPerOp: med,
        meanNsPerOp: perOp.reduce((a, b) => a + b, 0) / perOp.length,
        minNsPerOp: Math.min(...perOp),
        maxNsPerOp: Math.max(...perOp),
        opsPerSec: med > 0 ? 1e9 / med : Infinity,
    };
}

function jsRunPass(evaluator, expressions, parsedAsts, jsFrames, mode) {
    let hash = FNV_OFFSET;
    if (mode === 'evaluate') {
        for (const expr of expressions) {
            for (const fr of jsFrames) {
                let code;
                try {
                    code = evaluator.evaluate(expr, fr.factors) ? 1 : 0;
                } catch {
                    code = 3;
                }
                hash = fnvCode(hash, code);
            }
        }
    } else if (mode === 'evaluateTri') {
        for (const expr of expressions) {
            for (const fr of jsFrames) {
                let code;
                try {
                    const r = evaluator.evaluateTri(expr, fr.factors, null);
                    code = r === true ? 1 : r === false ? 0 : r === null ? 2 : 3;
                } catch {
                    code = 3;
                }
                hash = fnvCode(hash, code);
            }
        }
    } else if (mode === 'evaluateAst') {
        for (const ast of parsedAsts) {
            for (const fr of jsFrames) {
                let code;
                try {
                    code = evaluator.evaluate(ast, fr.factors) ? 1 : 0;
                } catch {
                    code = 3;
                }
                hash = fnvCode(hash, code);
            }
        }
    } else if (mode === 'evaluateTriAst') {
        for (const ast of parsedAsts) {
            for (const fr of jsFrames) {
                let code;
                try {
                    const r = evaluator.evaluateTri(ast, fr.factors, null);
                    code = r === true ? 1 : r === false ? 0 : r === null ? 2 : 3;
                } catch {
                    code = 3;
                }
                hash = fnvCode(hash, code);
            }
        }
    } else {
        throw new Error(`未知 mode: ${mode}`);
    }
    return hashHex(hash);
}

function parseArgs(argv) {
    const o = {
        module: null,
        expressions: DEFAULT_EXPRESSIONS,
        frames: DEFAULT_FRAMES,
        iters: DEFAULT_ITERS,
        seed: DEFAULT_SEED,
        warmup: DEFAULT_WARMUP,
        json: false,
        noBuild: false,
        help: false,
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const take = () => {
            if (i + 1 >= argv.length) throw new Error(`缺参数值: ${a}`);
            return argv[++i];
        };
        if (a === '--module') o.module = take();
        else if (a === '--expressions') {
            o.expressions = Number(take());
            if (!Number.isInteger(o.expressions) || o.expressions < 1) throw new Error('--expressions 必须是正整数');
        } else if (a === '--frames') {
            o.frames = Number(take());
            if (!Number.isInteger(o.frames) || o.frames < 1) throw new Error('--frames 必须是正整数');
        } else if (a === '--iters') {
            o.iters = Number(take());
            if (!Number.isInteger(o.iters) || o.iters < 1) throw new Error('--iters 必须是正整数');
        } else if (a === '--seed') {
            const n = Number(take());
            if (!Number.isFinite(n)) throw new Error('--seed 必须是数字');
            o.seed = n;
        } else if (a === '--warmup') {
            o.warmup = Number(take());
            if (!Number.isInteger(o.warmup) || o.warmup < 0) throw new Error('--warmup 必须是非负整数');
        } else if (a === '--json') o.json = true;
        else if (a === '--no-build') o.noBuild = true;
        else if (a === '--help' || a === '-h') o.help = true;
        else throw new Error(`未知参数: ${a}`);
    }
    return o;
}

function usage() {
    console.log('用法: node scripts/rust-parity/benchmark.cjs --module strategy.condition [--expressions 300] [--frames 100] [--iters 7] [--warmup 2] [--seed 20261224] [--json] [--no-build]');
    console.log('零 DB 零网络；对比 JS ConditionEvaluator 与 Rust CLI（richer parity condition-bench）纯求值吞吐。');
    console.log('退出码: 0=完成 1=checksum 校验失败 2=用法/构建/驱动错误');
}

function environmentInfo(bin) {
    const cpus = os.cpus() || [];
    return {
        platform: os.platform(),
        release: os.release(),
        arch: os.arch(),
        cpuModel: cpus.length ? cpus[0].model : 'unknown',
        cpuCount: cpus.length,
        totalMemBytes: os.totalmem(),
        node: process.version,
        v8: process.versions.v8,
        rustc: cli.rustcVersion(),
        cliBin: bin,
        cliProfile: /[\\/]release[\\/]/.test(bin) ? 'release' : /[\\/]debug[\\/]/.test(bin) ? 'debug' : 'unknown',
    };
}

function main(argv) {
    let opts;
    try {
        opts = parseArgs(argv);
    } catch (e) {
        console.error('FATAL ' + e.message);
        usage();
        return 2;
    }
    if (opts.help) {
        usage();
        return 0;
    }
    if (!opts.module) {
        console.error('缺 --module（当前支持 strategy.condition）');
        usage();
        return 2;
    }
    if (opts.module !== 'strategy.condition') {
        console.error(`不支持的 --module ${JSON.stringify(opts.module)}（当前支持 strategy.condition）`);
        return 2;
    }

    let resolved;
    try {
        resolved = cli.resolveCli({ noBuild: opts.noBuild });
    } catch (e) {
        console.error('FATAL ' + (e && e.message || e));
        return 2;
    }

    const tStart = Date.now();
    const realCount = fuzz.loadRealConditions().filter((r) => fuzz.parseOk(r.condition)).length;
    const expressions = fuzz.generateValidExpressions(opts.expressions, opts.seed);
    const frames = fuzz.generateBenchmarkFrames(opts.frames, opts.seed);
    const jsFrames = frames.map((f) => ({
        factors: enc.decodeValue(f.factorsEncoded),
        knownKeys: null,
    }));

    // JS 侧：预热 parse 缓存 + 各 mode 跑编译缓存，然后计时 K 轮
    const evaluator = new ConditionEvaluator();
    const parsedAsts = expressions.map((expr) => evaluator.parseCondition(expr));
    const modes = ['evaluate', 'evaluateTri', 'evaluateAst', 'evaluateTriAst'];
    for (let w = 0; w < opts.warmup; w++) {
        for (const mode of modes) jsRunPass(evaluator, expressions, parsedAsts, jsFrames, mode);
    }

    const jsResults = {};
    for (const mode of modes) {
        const itersNs = [];
        let checksum = null;
        for (let i = 0; i < opts.iters; i++) {
            const t0 = process.hrtime.bigint();
            checksum = jsRunPass(evaluator, expressions, parsedAsts, jsFrames, mode);
            const t1 = process.hrtime.bigint();
            itersNs.push(Number(t1 - t0));
        }
        jsResults[mode] = { ...summarize(itersNs, expressions.length * frames.length), checksum };
    }

    // Rust 侧：单进程批量纯求值（CLI 内计时），另测整进程 wall
    const rustSpec = {
        expressions,
        astExpressions: parsedAsts.map((ast) => enc.encodeValue(ast)),
        frames: frames.map((f) => ({ factors: f.factorsEncoded, knownKeys: f.knownKeysEncoded })),
        iters: opts.iters,
        warmup: opts.warmup,
        modes,
    };
    let rustOut;
    try {
        rustOut = cli.runConditionBench(rustSpec, { noBuild: opts.noBuild });
    } catch (e) {
        console.error('FATAL ' + (e && e.message || e));
        return 2;
    }
    const rustData = rustOut.data;
    const evalsPerIter = expressions.length * frames.length;
    const rustPure = {};
    for (const mode of modes) {
        const r = rustData.results[mode];
        const sum = summarize(r.itersNs, r.evalsPerIter || evalsPerIter);
        const totalTimedNs = r.itersNs.reduce((a, b) => a + b, 0);
        const fullPasses = opts.iters + opts.warmup;
        const cliWallNs = rustOut.wallMs * 1e6;
        // 粗略 e2e（含进程启动 + JSON 解析/序列化 + 所有 mode 的 warmup + 计时轮），
        // 摊销到本次 CLI 进程全部求值次数；仅作参考，主指标是纯求值 medianNsPerOp。
        const totalBenchEvals = evalsPerIter * fullPasses * modes.length;
        rustPure[mode] = {
            ...sum,
            checksum: r.checksum,
            cliWallMs: rustOut.wallMs,
            e2eNsPerOpInclIo: cliWallNs / totalBenchEvals,
            pureTimedTotalNs: totalTimedNs,
        };
    }

    let checksumOk = true;
    const modeReports = {};
    for (const mode of modes) {
        const js = jsResults[mode];
        const rust = rustPure[mode];
        const match = js.checksum === rust.checksum;
        if (!match) checksumOk = false;
        const speedupPure = rust.medianNsPerOp > 0 ? js.medianNsPerOp / rust.medianNsPerOp : Infinity;
        const speedupE2E = rust.e2eNsPerOpInclIo > 0 ? js.medianNsPerOp / rust.e2eNsPerOpInclIo : Infinity;
        modeReports[mode] = {
            evalsPerIter,
            js: {
                medianNsPerOp: js.medianNsPerOp,
                meanNsPerOp: js.meanNsPerOp,
                minNsPerOp: js.minNsPerOp,
                maxNsPerOp: js.maxNsPerOp,
                opsPerSec: js.opsPerSec,
                itersNs: js.itersNs,
                checksum: js.checksum,
            },
            rust: {
                medianNsPerOp: rust.medianNsPerOp,
                meanNsPerOp: rust.meanNsPerOp,
                minNsPerOp: rust.minNsPerOp,
                maxNsPerOp: rust.maxNsPerOp,
                opsPerSec: rust.opsPerSec,
                itersNs: rust.itersNs,
                checksum: rust.checksum,
                cliWallMs: rust.cliWallMs,
                e2eNsPerOpInclIo: rust.e2eNsPerOpInclIo,
            },
            checksumMatch: match,
            speedupPure,
            rustE2eOpsPerSec: 1e9 / rust.e2eNsPerOpInclIo,
            speedupE2E,
            target2x: speedupPure >= 2,
        };
    }
    const allModesMet = modes.every((m) => modeReports[m].target2x);

    const report = {
        module: opts.module,
        seed: opts.seed,
        expressions: expressions.length,
        frames: frames.length,
        iters: opts.iters,
        warmup: opts.warmup,
        evalsPerIter,
        corpus: {
            realConditionsAvailable: realCount,
            realIncluded: Math.min(realCount, expressions.length),
            random: Math.max(0, expressions.length - Math.min(realCount, expressions.length)),
        },
        environment: environmentInfo(resolved.bin),
        checksumOk,
        modes: modeReports,
        target: '>=2x (pure ns/op)',
        targetMet: allModesMet,
        elapsedMs: Date.now() - tStart,
    };

    if (opts.json) {
        console.log(JSON.stringify(report, null, 1));
    } else {
        const env = report.environment;
        console.log(`[bench] module=${opts.module} expressions=${report.expressions} frames=${report.frames} ` +
            `iters=${opts.iters} warmup=${opts.warmup} evalsPerIter=${evalsPerIter} seed=${opts.seed}`);
        console.log(`[bench] corpus real=${report.corpus.realIncluded}/${report.corpus.realConditionsAvailable} random=${report.corpus.random}`);
        console.log(`[bench] env ${env.cpuModel} / ${env.platform} ${env.release} ${env.arch} / Node ${env.node} (V8 ${env.v8}) / ${env.rustc} / cli=${env.cliProfile}`);
        console.log('');
        console.log('mode              JS median ns/op   Rust pure median ns/op   pure speedup   Rust ops/s (pure)   Rust CLI wall ms   e2e ns/op   e2e speedup   checksum   >=2x');
        for (const mode of modes) {
            const m = modeReports[mode];
            console.log(
                `${mode.padEnd(16)} ${m.js.medianNsPerOp.toFixed(1).padStart(16)} ${m.rust.medianNsPerOp.toFixed(1).padStart(24)} ` +
                `${m.speedupPure.toFixed(2).padStart(13)}x ${m.rust.opsPerSec.toFixed(0).padStart(18)} ${m.rust.cliWallMs.toFixed(1).padStart(19)} ` +
                `${m.rust.e2eNsPerOpInclIo.toFixed(1).padStart(11)} ${m.speedupE2E.toFixed(2).padStart(11)}x ` +
                `${String(m.checksumMatch).padStart(10)} ${String(m.target2x).padStart(6)}`
            );
        }
        console.log('');
        console.log(`[bench] checksumOk=${checksumOk} target2xMet=${allModesMet} elapsed=${report.elapsedMs}ms`);
    }
    if (!checksumOk) {
        console.error('[bench] ERROR: JS 与 Rust checksum 不一致（两侧求值结果不同或未跑同一语料）');
        return 1;
    }
    return 0;
}

if (require.main === module) {
    try {
        process.exitCode = main(process.argv.slice(2));
    } catch (e) {
        console.error('FATAL ' + (e && e.stack || e));
        process.exitCode = 2;
    }
}

module.exports = { main, parseArgs, summarize, median };
