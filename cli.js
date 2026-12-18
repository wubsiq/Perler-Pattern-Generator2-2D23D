#!/usr/bin/env node
/* =============================================================
 * cli.js —— 豆师傅图纸流水线的命令行入口
 *
 *   node cli.js 图片.png --cols 64 --palette mard221 --out ./out
 *   node cli.js --list-palettes
 *
 * 产物：<名字>.png（图纸）/ <名字>.csv（用色清单）/ <名字>.json（全部参数与统计）
 * 这一步不依赖 MCP，也不依赖浏览器，纯粹验证 core 跑得对。
 * ============================================================= */

'use strict';

const fs = require('fs');
const path = require('path');

const { run, perlerCsv } = require('./core');
const { listPalettes } = require('./core/palette');
const { decodeImage } = require('./render/node');
const { renderSheet, palMapOf } = require('./render/sheet');
const { renderBoards, boardsToPdf } = require('./render/board');

const HELP = `
豆师傅图纸流水线

用法：
  node cli.js <图片路径> [选项]

选项：
  --cols N            横向格数
  --rows N            纵向格数（只给一个时另一个按原图比例推）
  --block N           不给格数时，按「每格像素」推（默认 12）
  --lock              按原图比例锁定格数
  --crop full|auto    裁切方式（默认 full；auto = 自动去边）
  --method NAME       像素化：majority(默认) / average / center
  --contrast          开对比度增强
  --contrast-factor N 对比度系数（默认 1.15）
  --palette KEY       色板（默认 mard221）
  --mapping NAME      配豆算法：cie2000(默认) / cie2000-smoothed / cie94 / cie76 / weighted-rgb / hsl / hsv
  --bead N            图纸每格像素（默认 30，和网页一致；旧名 --cell 仍可用）
  --style NAME        格子样式：color-code(默认) / color / symbol
  --shape NAME        豆子形状：round-square(默认) / square / ring
  --legend WHERE      图例位置：bottom(默认) / side / wrap / none
  --watermark TEXT    左上角水印（默认 dsf3d.pages.dev；给空串则显示标题）
  --no-coords         不画四边行列标尺
  --merge-near N      近色合并阈值 ΔE2000，默认 3（把双白这类几乎同色的两号并掉）
  --no-merge          关闭近色合并
  --white-cut N       近白抠底阈值 0~255（默认 0 关）。白底图给 246，整格全白的格子留空不配豆
  --boards N          额外出一份分板 A4 PDF，每块 N×N 格（常用 29 = 标准板）
  --board-overlap N   分板相邻块重叠格数（默认 0，剪纸拼接想留余量给 1）
  --no-grid           不画网格线
  --big-grid          每 5 格加粗辅助线
  --name TEXT         图纸标题（默认取文件名）
  --out DIR           输出目录（默认 ./out）
  --list-palettes     列出所有色板
  --json              把完整结果打到 stdout

批量（参数矩阵）：
  node cli.js --batch <目录|通配符|多张路径> --grids 40,48,58 [其它选项]
  --batch SRC         批量图片来源：目录、./imgs/*.png、或 --batch 之后的多个路径
  --grids A,B,C       格数档位（每档只当 cols，rows 按比例推）
  --palettes A,B      色板档位，与 --grids 取笛卡尔积
  --concurrency N     并发数（默认 2）
  其它选项（--palette/--mapping/--white-cut/--crop/--bead...）作为所有变体的共用参数
  产物：<out>/ 下的扁平 PNG + summary.csv + manifest.json，同时每个都进图纸仓库
`;

function parseArgs(argv) {
    const args = { _: [] };
    const takesValue = new Set([
        'cols', 'rows', 'block', 'crop', 'method', 'contrast-factor',
        'palette', 'mapping', 'cell', 'bead', 'style', 'shape', 'legend',
        'watermark', 'name', 'out', 'merge-near', 'white-cut', 'boards', 'board-overlap',
        'batch', 'grids', 'palettes', 'concurrency'
    ]);
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith('--')) { args._.push(a); continue; }
        const key = a.slice(2);
        if (takesValue.has(key)) {
            args[key] = argv[++i];
        } else {
            args[key] = true;
        }
    }
    return args;
}

function fmtPct(n, total) {
    return total ? (n / total * 100).toFixed(1) + '%' : '0%';
}

(async () => {
    const args = parseArgs(process.argv.slice(2));

    if (args.help || (!args._.length && !args['list-palettes'] && args.batch === undefined)) {
        console.log(HELP.trim());
        process.exit(args.help ? 0 : 1);
    }

    if (args['list-palettes']) {
        const list = listPalettes();
        console.log('可用色板：');
        list.forEach(p => {
            console.log(`  ${p.isDefault ? '*' : ' '} ${p.key.padEnd(16)} ${String(p.count).padStart(4)} 色   ${p.label}`);
        });
        process.exit(0);
    }

    /* ---------- 批量分支 ---------- */
    if (args.batch !== undefined) {
        const { runBatch } = require('./batch');

        // --batch 的值 + 后面跟的位置参数一起算输入（方便 `--batch a.png b.png`）
        const src = [args.batch, ...args._].filter(s => typeof s === 'string' && s.length);

        const base = {
            crop: args.crop === 'auto' ? 'auto' : (args.crop || 'full'),
            block: args.block ? Number(args.block) : 12,
            lock: !!args.lock,
            method: args.method || 'majority',
            contrast: !!args.contrast,
            contrastFactor: args['contrast-factor'] ? Number(args['contrast-factor']) : 1.15,
            palette: args.palette,
            mapping: args.mapping,
            mergeNear: args['no-merge'] ? false : (args['merge-near'] ? Number(args['merge-near']) : 3),
            transparentWhite: args['white-cut'] ? Number(args['white-cut']) : 0,
            // 展示层
            bead: args.bead ? Number(args.bead) : (args.cell ? Number(args.cell) : undefined),
            style: args.style,
            shape: args.shape,
            legend: args.legend,
            watermark: args.watermark === undefined ? 'dsf3d.pages.dev' : args.watermark,
            coords: args['no-coords'] ? false : undefined,
            grid: args['no-grid'] ? false : undefined,
            bigGrid: args['big-grid'] ? true : undefined
        };

        const nums = (s) => String(s).split(',').map(x => Number(x.trim())).filter(x => x > 0);
        const grids = args.grids ? nums(args.grids) : (args.cols ? [Number(args.cols)] : undefined);
        const palettes = args.palettes ? String(args.palettes).split(',').map(s => s.trim()).filter(Boolean) : undefined;

        let last = 0;
        const res = await runBatch({
            inputs: src,
            base,
            grids,
            palettes,
            concurrency: args.concurrency ? Number(args.concurrency) : 2,
            outDir: args.out,
            onProgress: (done, total, label) => {
                if (Date.now() - last < 120 && done < total) return;
                last = Date.now();
                process.stdout.write(`\r  [${String(done).padStart(3)}/${total}] ${label.padEnd(46)}`);
            }
        });

        process.stdout.write('\r' + ' '.repeat(60) + '\r');
        console.log('');
        console.log(`  批量      ${res.ok.length}/${res.total} 张 · ${res.inputs.length} 图 × ${res.variants.length} 变体`);
        console.log(`  输出      ${res.outDir}`);
        console.log(`  汇总      ${path.join(res.outDir, 'summary.csv')}`);
        console.log('');

        // 按源图分组打印，人才能横向比
        let lastInput = null;
        for (const r of res.ok) {
            const n = path.basename(r.input);
            if (n !== lastInput) { console.log(`  ${n}`); lastInput = n; }
            console.log(`    ${String(r.variant).padEnd(14)} ${String(r.cols + '×' + r.rows).padStart(8)}  ` +
                `${r.palette.padEnd(10)} ${String(r.colors).padStart(3)}色 ${String(r.beads).padStart(6)}颗 ` +
                `${String(r.boards29).padStart(3)}板  ${r.id}`);
        }

        if (res.failures.length) {
            console.log('');
            console.log(`  失败 ${res.failures.length} 张：`);
            for (const f of res.failures) {
                console.log(`    ${path.basename(f.input)} · ${f.variant} → ${f.error}`);
            }
        }
        console.log('');
        process.exit(res.failures.length ? 2 : 0);
    }

    const input = args._[0];
    if (!fs.existsSync(input)) {
        console.error(`找不到图片：${input}`);
        process.exit(1);
    }

    const outDir = args.out || 'out';
    const baseName = path.basename(input).replace(/\.[^.]+$/, '');
    const title = args.name || baseName;

    const t0 = Date.now();
    const img = await decodeImage(input);
    const t1 = Date.now();

    const result = run(img, {
        crop: args.crop === 'auto' ? 'auto' : 'full',
        cols: args.cols ? Number(args.cols) : undefined,
        rows: args.rows ? Number(args.rows) : undefined,
        block: args.block ? Number(args.block) : 12,
        lock: !!args.lock,
        method: args.method || 'majority',
        contrast: !!args.contrast,
        contrastFactor: args['contrast-factor'] ? Number(args['contrast-factor']) : 1.15,
        palette: args.palette,
        mapping: args.mapping,
        // 近色合并默认开（ΔE<2），--no-merge 关闭
        mergeNear: args['no-merge'] ? 0 : (args['merge-near'] ? Number(args['merge-near']) : 3),
        transparentWhite: args['white-cut'] ? Number(args['white-cut']) : 0
    });
    const t2 = Date.now();

    // 出图：和网页「下载图纸」同一份代码
    const pal = require('./core/palette').getPalette(result.palette);
    const png = renderSheet(result.perler, {
        title,
        palMap: palMapOf(pal),
        watermark: args.watermark === undefined ? 'dsf3d.pages.dev' : args.watermark,
        bead: args.bead ? Number(args.bead) : (args.cell ? Number(args.cell) : undefined),
        style: args.style,
        shape: args.shape,
        legend: args.legend,
        coords: args['no-coords'] ? false : undefined,
        grid: args['no-grid'] ? false : undefined,
        bigGrid: args['big-grid'] ? true : undefined
    });
    const t3 = Date.now();

    fs.mkdirSync(outDir, { recursive: true });
    const pngPath = path.join(outDir, `${baseName}.png`);
    const csvPath = path.join(outDir, `${baseName}.csv`);
    const jsonPath = path.join(outDir, `${baseName}.json`);
    fs.writeFileSync(pngPath, png.buffer);
    fs.writeFileSync(csvPath, perlerCsv(result));
    // 分板 A4 PDF：--boards 29 表示每块 29×29
    let pdfPath = null;
    if (args.boards !== undefined) {
        const size = Number(args.boards) || 29;
        const overlap = Number(args['board-overlap']) || 0;
        const boards = renderBoards(result.perler, {
            size,
            overlap,
            palMap: palMapOf(pal),
            title,
            bead: args.bead ? Number(args.bead) : 26
        });
        const pdf = await boardsToPdf(boards, { title });
        pdfPath = path.join(outDir, `${baseName}-boards.pdf`);
        fs.writeFileSync(pdfPath, pdf);
        console.log('');
        console.log(`  分页      ${boards.nCols} 列 × ${boards.nRows} 行 = ${boards.pages.length} 页 A4（每块 ${size}×${size}${overlap ? ` 重叠 ${overlap}` : ''}）`);
    }

    fs.writeFileSync(jsonPath, JSON.stringify({
        source: input,
        title,
        crop: result.crop,
        grid: { cols: result.grid.cols, rows: result.grid.rows },
        palette: result.palette,
        stats: result.stats,
        output: { png: pngPath, csv: csvPath, size: { w: png.width, h: png.height } }
    }, null, 2));

    if (args.json) {
        console.log(JSON.stringify({
            crop: result.crop,
            grid: { cols: result.grid.cols, rows: result.grid.rows },
            palette: result.palette,
            stats: result.stats
        }, null, 2));
    }

    console.log('');
    console.log(`  源图      ${img.width} × ${img.height}  (${t1 - t0}ms 解码)`);
    console.log(`  裁切      ${result.crop.mode}${result.crop.mode !== 'full' ? ` → ${result.crop.cropped.width} × ${result.crop.cropped.height}` : ''}`);
    console.log(`  网格      ${result.perler.cols} × ${result.perler.rows} = ${(result.perler.cols * result.perler.rows).toLocaleString()} 格  (${t2 - t1}ms)`);
    console.log(`  色板      ${result.palette}`);
    console.log(`  用色      ${result.stats.colors} 色 / ${result.stats.beads} 颗`);
    console.log(`  分板      标准 29×29 约 ${result.stats.boards.standard29} 块`);
    console.log(`  图纸      ${png.width} × ${png.height} px  (${t3 - t2}ms 渲染)`);
    console.log('');
    console.log('  用色前 5：');
    result.stats.rows.slice(0, 5).forEach((r, i) => {
        console.log(`    ${i + 1}. ${String(r.code).padEnd(6)} ${r.hex}  ${String(r.count).padStart(6)} 颗  ${fmtPct(r.count, result.stats.beads)}`);
    });
    console.log('');
    console.log(`  → ${pngPath}`);
    console.log(`  → ${csvPath}`);
    if (pdfPath) console.log(`  → ${pdfPath}  (${(fs.statSync(pdfPath).size / 1024 / 1024).toFixed(2)} MB)`);
    console.log(`  → ${jsonPath}`);
})().catch(err => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
});
