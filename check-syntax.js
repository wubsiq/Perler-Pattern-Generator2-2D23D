/* 语法快检 —— 提交前跑一遍：node check-syntax.js
 *
 * 教训：以前只查 workbench.html 的内联脚本，漏掉 js/editor.js 这种外链大文件，
 * "重复 let 声明"这种硬错在浏览器里炸成白屏，本地检查却显示通过。
 *
 * 现在两边都查，而且不再写死文件名：
 *   1. 自动扫仓库根目录下所有 .html 的 <script> 内联块
 *   2. 逐个编译当前页面真正加载的外链 js
 * 新增页面不用改这里；新增外链 js 记得加进 EXTERNAL。
 */
const fs = require('fs');
const vm = require('vm');

let bad = 0;

// 1. 所有页面的内联脚本
const pages = fs.readdirSync('.').filter(f => f.toLowerCase().endsWith('.html')).sort();
for (const page of pages) {
    const html = fs.readFileSync(page, 'utf8');
    const blocks = html.match(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g) || [];
    if (!blocks.length) continue;
    blocks.forEach((block, i) => {
        const code = block.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');
        try {
            new vm.Script(code, { filename: `${page}#${i}` });
            console.log(`${page} inline#${i}`.padEnd(30), 'syntax: OK');
        } catch (e) {
            bad++;
            console.log(`${page} inline#${i}`.padEnd(30), 'error:', e.message);
        }
    });
}

// 2. 外链文件：当前页面实际加载的那些
const EXTERNAL = [
    'js/version.js',
    'js/colors.js',
    'js/colorUtils.js',
    'js/create.js',
    'js/home.js',
    'js/focus-page.js',
    'js/editor.js',
    'js/editor3d.js',
    'js/worldstore.js',
    'js/ironPreview.js',
    'modules/InfoPaperCompressor.js',
    'modules/InfoPaperConverter.js',
    'modules/InfoPaperManager.js',
    'modules/FocusModeRenderer.js',
    'modules/Pixelator.js',
    'modules/PerlerGenerator.js'
];

for (const f of EXTERNAL) {
    if (!fs.existsSync(f)) {
        console.log(f.padEnd(30), ': (missing, skip)');
        continue;
    }
    try {
        new vm.Script(fs.readFileSync(f, 'utf8'), { filename: f });
        console.log(f.padEnd(30), 'syntax: OK');
    } catch (e) {
        bad++;
        console.log(f.padEnd(30), 'error:', e.message);
    }
}

console.log(bad ? `\n${bad} 处语法错误` : '\n全部通过');
process.exit(bad ? 1 : 0);
