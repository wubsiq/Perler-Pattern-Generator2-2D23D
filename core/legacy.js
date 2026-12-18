/* =============================================================
 * core/legacy.js —— 把网页里那两份「浏览器脚本」原样加载进 Node
 *
 * 为什么不用 import：js/colors.js 和 js/colorUtils.js 是顶层 const /
 * function 声明的老式脚本，没有 module.exports。
 * 包进 new Function 的函数体，顶层声明就落在这个函数的词法作用域里，
 * 再从里面 return 出来 —— 这样网页和 core 吃的是同一份源文件，
 * 不存在「抄一份、改一处、两边跑偏」的问题。
 *
 * 浏览器分支（2026-12 加）：
 *   在网页里这两份脚本已经由 <script src> 加载好了，没必要再读一遍、跑一遍。
 *   直接引用全局标识符即可 —— 注意 colors.js 顶层写的是 `const colorSets`，
 *   const 声明**不会**挂到 window 上，但会进入全局词法环境，
 *   所以这里必须写 `colorSets` 而不是 `window.colorSets`。
 * ============================================================= */

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require);
    else root.__coreDefine('legacy', factory);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (require) {
    'use strict';

    // ---- 浏览器：复用页面已经加载好的全局脚本 ----
    if (typeof colorSets !== 'undefined' && typeof rgbToLab === 'function') {
        return {
            colorSets,
            rgbToLab,
            deltaE2000,
            deltaE94,
            deltaE76,
            weightedRgbDistance,
            calculateColorDistance
        };
    }

    // ---- Node：原样读文件并执行 ----
    const fs = require('fs');
    const path = require('path');

    const ROOT = path.join(__dirname, '..');

    function loadScript(relPath, tail) {
        const file = path.join(ROOT, relPath);
        const src = fs.readFileSync(file, 'utf8');
        return new Function(`"use strict";\n${src}\n${tail}`)();
    }

    // 色板数据：mard291 / mard221 / perler24 ... 共 13 套
    const { colorSets: sets } = loadScript('js/colors.js', 'return { colorSets };');

    // 纯数学：Lab 转换、deltaE 系列、各种颜色距离
    const colorMath = loadScript(
        'js/colorUtils.js',
        'return { rgbToLab, deltaE2000, deltaE94, deltaE76, weightedRgbDistance, calculateColorDistance };'
    );

    return { colorSets: sets, ...colorMath };
});
