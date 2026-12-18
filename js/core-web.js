/* =============================================================
 * js/core-web.js —— 让 core/ 那几份模块能在浏览器里直接跑
 *
 * 为什么要有这个：
 *   core/ 的文件是给 Node 写的 CJS（require / module.exports），
 *   浏览器没有这两个东西。常规解法是上 esbuild 打个 bundle，
 *   但这个站已经**故意**下掉了打包层 —— 改完源码刷新即生效，
 *   不会出现「改了源、页面还是旧包」的错觉。为了接 core 再把打包
 *   请回来，等于把踩过的坑重新挖开。
 *
 *   所以这里只做一件事：一个 30 行的迷你 CJS 运行时。
 *   core/*.js 文件头都套了同一副 UMD 壳：
 *       Node  → module.exports = factory(require)
 *       浏览器 → root.__coreDefine(name, factory)
 *   文件内部一字未改，两条环境吃的是同一份源码。
 *
 * 用法（顺序不能反）：
 *   <script src="js/colors.js"></script>
 *   <script src="js/colorUtils.js"></script>
 *   <script src="js/core-web.js"></script>
 *   <script src="core/legacy.js"></script>
 *   <script src="core/palette.js"></script>
 *   <script src="core/image.js"></script>
 *   <script src="core/pixelate.js"></script>
 *   <script src="core/perler.js"></script>
 *
 *   之后用 PerlerCore.require('pixelate') 等取模块。
 *
 * 注意：legacy.js 的浏览器分支直接吃全局的 colorSets / rgbToLab，
 * 所以 colors.js 和 colorUtils.js 必须先于 core/legacy.js 加载。
 * ============================================================= */

(function (root) {
    'use strict';

    const defs = Object.create(null);
    const cache = Object.create(null);

    // './legacy' / '../core/legacy.js' / 'legacy' 都归一到 'legacy'
    function normalize(name) {
        return String(name)
            .replace(/\\/g, '/')
            .split('/')
            .pop()
            .replace(/\.js$/i, '');
    }

    function requireModule(name) {
        const key = normalize(name);

        const hit = cache[key];
        if (hit) return hit.exports;

        const factory = defs[key];
        if (!factory) {
            throw new Error(
                `core-web: 模块 "${key}" 还没注册。` +
                `检查 core/${key}.js 是否已用 <script> 引入，且排在 js/core-web.js 之后。`
            );
        }

        // 先占位再执行：core 目前没有循环依赖，但占位能保证万一有了也不会无限递归
        const module = { exports: {} };
        cache[key] = module;

        // 签名与 Node 侧一致：factory(require) → 返回该模块的导出对象
        const out = factory(requireModule);
        if (out !== undefined) module.exports = out;
        return module.exports;
    }

    root.__coreDefine = function (name, factory) {
        defs[normalize(name)] = factory;
    };

    root.PerlerCore = {
        require: requireModule,
        // 调试用：看一眼哪些模块已注册
        modules: () => Object.keys(defs)
    };
})(typeof globalThis !== 'undefined' ? globalThis : this);
