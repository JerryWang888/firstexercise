import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const demos = resolve(here, '..');
const basePath = resolve(demos, '../chuncang/index.html');
const base = await readFile(basePath, 'utf8');
const common = await readFile(resolve(here, 'common.css'), 'utf8');
const variants = [
  { file: 'dir-1.html', key: 'celadon', title: '青瓷经营台', color: '#f3f7f5' },
  { file: 'dir-2.html', key: 'spectrum', title: '黑场风险波谱', color: '#0c0a12', script: 'spectrum.js' },
  { file: 'dir-3.html', key: 'ledger', title: '钛白分类账', color: '#eef1f4' }
];
for (const variant of variants) {
  const css = common + '\n' + await readFile(resolve(here, `${variant.file.replace('.html', '.css')}`), 'utf8');
  const script = variant.script ? '<script>\n' + await readFile(resolve(here, variant.script), 'utf8') + '\n</script>' : '';
  const html = base
    .replace('<html lang="zh-CN">', `<html lang="zh-CN" data-demo="${variant.key}">`)
    .replace(/<meta name="theme-color" content="[^"]*">/, `<meta name="theme-color" content="${variant.color}">`)
    .replace('<title>醇藏 · 库存与风险预警</title>', `<title>醇藏 · ${variant.title}</title>`)
    .replace('</head>', `<style id="demo-style">\n${css}\n</style>\n</head>`)
    .replace('</body>', `${script}\n</body>`);
  await writeFile(resolve(demos, variant.file), html);
  console.log(`built ${variant.file}`);
}
