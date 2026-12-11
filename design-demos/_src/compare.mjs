import { chromium } from '../../chuncang-app/node_modules/playwright/index.mjs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';

const here = dirname(fileURLToPath(import.meta.url));
const demos = resolve(here, '..');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const versions = [
  ['dir-1', '青瓷经营台', '顶部经营导航 · 右侧详情', 'desktop'],
  ['dir-2', '黑场风险波谱', '手机首屏 · 真实批价波谱', 'mobile'],
  ['dir-3', '钛白分类账', '纵向 KPI · 底部分类索引', 'desktop']
];

for (const [name, title, subtitle, mode] of versions) {
  const mobile = mode === 'mobile';
  const before = await readFile(resolve(demos, `shots/${name}-first-${mode}.png`), 'base64');
  const after = await readFile(resolve(demos, `shots/${name}-final-${mode}.png`), 'base64');
  const page = await browser.newPage({ viewport: { width: mobile ? 1000 : 1600, height: mobile ? 1100 : 620 }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html>
    <html lang="zh-CN"><head><meta charset="utf-8"><style>
      *{box-sizing:border-box}body{margin:0;background:#eceff1;color:#17202a;font-family:Arial,"PingFang SC",sans-serif}
      main{padding:30px 34px 34px}header{display:flex;align-items:end;justify-content:space-between;margin-bottom:22px}
      h1{margin:0;font-size:26px;letter-spacing:.04em}header p{margin:7px 0 0;color:#61707d;font-size:14px}
      .round{font:12px ui-monospace,SFMono-Regular,Menlo,monospace;color:#61707d;letter-spacing:.08em}
      .grid{display:grid;grid-template-columns:1fr 1fr;gap:20px}.shot{margin:0}
      .shot img{display:block;width:100%;aspect-ratio:16/10;object-fit:cover;object-position:top;background:#fff;border:1px solid #bcc6cd}
      figcaption{display:flex;justify-content:space-between;padding:10px 2px 0;font-size:13px;color:#53626f}
      figcaption b{color:#17202a;font-size:14px}
      .mobile{max-width:940px;margin:auto}.mobile .grid{grid-template-columns:375px 375px;justify-content:center;gap:42px}
      .mobile .shot img{aspect-ratio:auto;object-fit:contain}
    </style></head><body><main class="${mobile ? 'mobile' : ''}">
      <header><div><h1>${title}</h1><p>${subtitle}</p></div><div class="round">FIRST PASS / FINAL PASS</div></header>
      <div class="grid">
        <figure class="shot"><img src="data:image/png;base64,${before}"><figcaption><b>第一轮</b><span>结构初稿</span></figcaption></figure>
        <figure class="shot"><img src="data:image/png;base64,${after}"><figcaption><b>最终初稿</b><span>截图检查后打磨</span></figcaption></figure>
      </div>
    </main></body></html>`, { waitUntil: 'load' });
  await page.screenshot({ path: resolve(demos, `shots/${name}-comparison.png`), fullPage: true });
  await page.close();
  console.log(`comparison ${name} (${mode})`);
}
await browser.close();
