import { chromium } from '../../chuncang-app/node_modules/playwright/index.mjs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const demos = resolve(here, '..');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
for (const name of ['dir-1', 'dir-2', 'dir-3']) {
  const page = await browser.newPage();
  await page.goto(pathToFileURL(resolve(demos, `${name}.html`)).href);
  await page.waitForSelector('.kpi');
  await page.addStyleTag({ content: '#alertModal,#p1pop,#toast,#backdrop{display:none!important}' });
  for (const [width, height] of [[1440,900],[1024,768],[375,812]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(100);
    const result = await page.evaluate(() => {
      const small = [];
      for (const el of document.querySelectorAll('body *')) {
        if (el.closest('svg,[hidden],script,style')) continue;
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        if (style.display === 'none' || style.visibility === 'hidden' || rect.width === 0 || rect.height === 0) continue;
        const text = [...el.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent.trim()).join(' ').trim();
        if (text && parseFloat(style.fontSize) < 12) small.push({ selector: el.id || el.className || el.tagName, text: text.slice(0,30), size: style.fontSize });
      }
      return { overflow: document.documentElement.scrollWidth > innerWidth, small: small.slice(0,30) };
    });
    console.log(name, width, JSON.stringify(result));
  }
  await page.close();
}
await browser.close();
