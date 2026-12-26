import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const dist = join(root, 'dist');
const outDir = resolve(root, '..', 'chuncang');

const htmlPath = join(dist, 'index.html');
let html = await readFile(htmlPath, 'utf8');

const assetsDir = join(dist, 'assets');
const files = await readdir(dist).catch(() => []);
if (!files.includes('app.css') || !files.includes('app.js')) {
  const nested = await readdir(assetsDir).catch(() => []);
  files.push(...nested.filter(name => name === 'app.css' || name === 'app.js'));
}
const cssFile = files.find(name => name.endsWith('.css'));
const jsFile = files.find(name => name.endsWith('.js'));
if (!cssFile || !jsFile) throw new Error('缺少构建产物 app.css 或 app.js');

const readAsset = async (name) => {
  try {
    return await readFile(join(dist, name), 'utf8');
  } catch {
    return readFile(join(assetsDir, name), 'utf8');
  }
};

const css = await readAsset(cssFile);
// 转义 JS 里的 </script> 和 <!-- 防止 HTML 解析错误
const js = (await readAsset(jsFile))
  .replaceAll('</script', '<\\/script')
  .replaceAll('<!--', '<\\!--');

html = html.replace(/<link[^>]*rel="stylesheet"[^>]*>/g, `<style>\n${css}\n</style>`);
html = html.replace(/<link[^>]*rel="modulepreload"[^>]*>/g, '');
// 使用函数替换避免 $ 符号被正则解析
html = html.replace(/<script[^>]*src="[^"]*\.js"[^>]*><\/script>/g, () => `<script type="module">\n${js}\n</script>`);

if (html.includes('src="./assets/') || html.includes('href="./assets/')) {
  throw new Error('仍有外部资源未内联');
}

await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, 'index.html'), html, 'utf8');
console.log(`单文件构建完成: ${join(outDir, 'index.html')} (${(html.length / 1024).toFixed(1)} KB)`);
