import { chromium } from '../../chuncang-app/node_modules/playwright/index.mjs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeFile } from 'node:fs/promises';

const here = dirname(fileURLToPath(import.meta.url));
const demos = resolve(here, '..');
const stage = process.argv[2] || 'first';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = [];
for (const name of ['dir-1', 'dir-2', 'dir-3']) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(pathToFileURL(resolve(demos, `${name}.html`)).href);
  await page.waitForSelector('#panelBody .p-title');
  await page.waitForTimeout(1200);
  if (await page.locator('#alertModal.on').count()) await page.locator('#alertModal [data-close-modal]').first().click();
  if (await page.locator('#p1pop.on').count()) await page.locator('#p1Later').click();
  await page.evaluate(() => {
    const style = document.createElement('style');
    style.id = 'capture-clean';
    style.textContent = '#alertModal,#p1pop,#toast,#backdrop{display:none!important}';
    document.head.appendChild(style);
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: resolve(demos, `shots/${name}-${stage}-desktop.png`) });
  await page.evaluate(() => document.querySelector('#capture-clean')?.remove());
  const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  if (name !== 'dir-2') {
    await page.locator('#deskRecordBtn').click();
    await page.waitForSelector('#recordSheet.on');
    await page.locator('[data-close="recordSheet"]').click();
    await page.waitForSelector('#recordSheet:not(.on)');
    await page.waitForFunction(() => document.querySelector('#recordSheet').getBoundingClientRect().top >= innerHeight - 2);
  } else {
    await page.locator('#deskRecordBtn').click();
    await page.waitForSelector('#recordSheet.on');
    await page.locator('[data-close="recordSheet"]').click();
    await page.waitForSelector('#recordSheet:not(.on)');
    await page.waitForFunction(() => document.querySelector('#recordSheet').getBoundingClientRect().top >= innerHeight - 2);
  }
  if (stage === 'final' && name !== 'dir-1') {
    await page.evaluate(() => {
      const style = document.createElement('style');
      style.id = 'capture-clean';
      style.textContent = '#alertModal,#p1pop,#toast,#backdrop{display:none!important}';
      document.head.appendChild(style);
      scrollTo(0, document.body.scrollHeight);
    });
    await page.waitForTimeout(400);
    await page.screenshot({ path: resolve(demos, `shots/${name}-final-detail.png`) });
    await page.evaluate(() => {
      document.querySelector('#capture-clean')?.remove();
      scrollTo(0, 0);
    });
  }
  await page.locator('[data-lang="en"]').click();
  await page.locator('[data-lang="zh"]').click();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload();
  await page.waitForSelector('.card');
  await page.waitForTimeout(1200);
  if (await page.locator('#alertModal.on').count()) await page.locator('#alertModal [data-close-modal]').first().click();
  if (await page.locator('#p1pop.on').count()) await page.locator('#p1Later').click();
  await page.evaluate(() => {
    const style = document.createElement('style');
    style.id = 'capture-clean';
    style.textContent = '#alertModal,#p1pop,#toast,#backdrop{display:none!important}';
    document.head.appendChild(style);
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: resolve(demos, `shots/${name}-${stage}-mobile.png`) });
  const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  await page.locator('#topSearch').fill('茅台');
  const filteredCards = await page.locator('.card').count();
  await page.locator('#topSearch').fill('');
  await page.locator('#fabRecord').evaluate(node => node.click());
  await page.waitForSelector('#recordSheet.on');
  await page.locator('[data-close="recordSheet"]').click();
  await page.waitForSelector('#recordSheet:not(.on)');
  await page.waitForFunction(() => document.querySelector('#recordSheet').getBoundingClientRect().top >= innerHeight - 2);
  await page.locator('[data-view="alert"]').click();
  await page.waitForSelector('#view-alert:not([hidden])');
  await page.locator('[data-view="stock"]').click();
  await page.waitForSelector('#view-stock:not([hidden])');
  report.push({ name, desktopOverflow, mobileOverflow, filteredCards, errors });
  await page.close();
}
await browser.close();
await writeFile(resolve(demos, `shots/report-${stage}.json`), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
