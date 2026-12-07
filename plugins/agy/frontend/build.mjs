import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENTRY_JS = path.join(HERE, 'src', 'main.mjs');
const ENTRY_CSS = path.join(HERE, 'src', 'styles.css');
const OUT_HTML = path.resolve(HERE, '..', 'ui', 'study.html');

// zod v4 re-exports all 40+ locale dictionaries from classic/external.js (`export * as locales`),
// which esbuild retains when `z` is imported as a namespace; stub unused non-en locales to stay < 500 KiB.
const trimZodLocalesPlugin = {
  name: 'trim-zod-locales',
  setup(build) {
    build.onResolve({ filter: /^\.\/[a-zA-Z-]+\.js$/ }, (args) => {
      if (args.importer.replace(/\\/g, '/').endsWith('/zod/v4/locales/index.js') && args.path !== './en.js') {
        return { path: args.path, namespace: 'empty-zod-locale' };
      }
    });
    build.onLoad({ filter: /.*/, namespace: 'empty-zod-locale' }, () => ({
      contents: 'export default () => ({});',
      loader: 'js',
    }));
  },
};

const jsResult = await esbuild.build({
  entryPoints: [ENTRY_JS],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2022'],
  minify: true,
  write: false,
  plugins: [trimZodLocalesPlugin],
});

const cssResult = await esbuild.build({
  entryPoints: [ENTRY_CSS],
  bundle: true,
  minify: true,
  write: false,
});

const jsCode = jsResult.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const cssCode = cssResult.outputFiles[0].text.replace(/<\/style/gi, '<\\/style');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>LiveDub 学习工作区</title>
<style>${cssCode}</style>
</head>
<body>
<div id="app">
  <div class="app-shell">
    <div class="tabbar" role="tablist" aria-label="学习工作区视图">
      <button type="button" class="tab-btn" role="tab" aria-selected="true">字幕</button>
    </div>
    <section class="tabpanel" role="tabpanel">正在加载 LiveDub 学习工作区...</section>
    <div class="toast-stack" aria-live="polite" aria-atomic="false"></div>
  </div>
</div>
<script>${jsCode}</script>
</body>
</html>
`;

fs.mkdirSync(path.dirname(OUT_HTML), { recursive: true });
fs.writeFileSync(OUT_HTML, html, 'utf8');

const bytes = Buffer.byteLength(html, 'utf8');
console.log(`Built ${OUT_HTML} (${(bytes / 1024).toFixed(1)} KiB, ${bytes} bytes)`);
