/* =============================================================
 * build.js —— 站点构建
 *
 * 只做一件事：从 sample-patterns.json 派生主页用的两份图纸数据
 *   data/gallery-home.json   首页图纸墙（首屏那十来张）
 *   data/gallery-all.json    更多图纸（全量）
 *
 * 原来的 esbuild 打包（css/style.*.min.css + js/bundle.*.min.js）已经随
 * workbench.html / circular.html 一起下线：现在没有任何页面引用那两个产物，
 * index.html 直接加载 css/app.css，其余页面也是逐个引 js。
 * 少一层构建，改完刷新即生效，不会再出现"改了源码、页面还是旧包"的错觉。
 * ============================================================= */
console.log('========== 站点构建 ==========\n');

console.log('[1/1] 派生主页图纸数据');
try {
    require('./tools/build-gallery')();
    console.log('\n========== 构建完成 ==========');
} catch (e) {
    console.error('[gallery] 派生失败:', e.message);
    process.exitCode = 1;
}
