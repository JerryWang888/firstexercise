import { expect, test, type Page } from '@playwright/test';

const APP = '/chuncang/';

async function open(page: Page): Promise<void> {
  await page.goto(APP);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForTimeout(900);
}

async function dismissP0(page: Page): Promise<void> {
  const modal = page.locator('#alertModal');
  if ((await modal.count()) && (await modal.evaluate(node => node.classList.contains('on')))) {
    await page.locator('#alertModal .primary').click();
    await expect(modal).not.toHaveClass(/on/);
  }
}

async function dismissP1(page: Page): Promise<void> {
  const pop = page.locator('#p1pop');
  if ((await pop.count()) && (await pop.evaluate(node => node.classList.contains('on')))) {
    await page.locator('#p1Later').click();
  }
}

test('TC-01 首屏库存、KPI 与三端无横向滚动', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await open(page);

  await expect(page.locator('#kpis .kpi')).toHaveCount(6);
  await expect(page.locator('#stockList .card')).toHaveCount(10);
  await expect(page.locator('#summaryText')).toContainText('P0');

  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${width}px 横向溢出`).toBeLessThanOrEqual(0);
  }
  expect(errors).toEqual([]);
});

test('TC-11 P0 点击遮罩不关闭，确认后关闭且刷新不再弹出', async ({ page }) => {
  await open(page);
  const modal = page.locator('#alertModal');
  await expect(modal).toHaveClass(/on/);

  await page.locator('#backdrop').click({ position: { x: 4, y: 4 }, force: true });
  await expect(modal).toHaveClass(/on/);

  await page.locator('#alertModal .primary').click();
  await expect(modal).not.toHaveClass(/on/);

  await page.reload();
  await page.waitForTimeout(900);
  await expect(modal).not.toHaveClass(/on/);
});

test('TC-02 自定义进价不被重置，入库后可撤销', async ({ page }) => {
  await open(page);
  await dismissP0(page);
  const card = page.locator('#stockList [data-sp="sp1"]');
  await expect(card).toContainText('6 件');

  await page.locator('#fabRecord').click();
  await expect(page.locator('#recordSheet')).toHaveClass(/on/);
  await page.locator('#recSpirit').selectOption('sp1');
  await page.locator('#recCase').fill('1');
  await page.locator('#recPrice').fill('2200');
  await page.locator('#recCase').fill('2');
  await expect(page.locator('#recPrice')).toHaveValue('2200');

  await page.locator('#recSubmit').click();
  await expect(page.locator('#toast')).toContainText('入库');
  await expect(card).toContainText('8 件');

  await page.locator('#undoBtn').click();
  await expect(page.locator('#toast')).toContainText('已撤销');
  await expect(card).toContainText('6 件');
});

test('TC-06 盘点差异写入流水并触发 P1 预警', async ({ page }) => {
  await open(page);
  await dismissP0(page);

  await page.locator('#fabRecord').click();
  await page.locator('#recType [data-rt="check"]').click();
  await page.locator('#recSpirit').selectOption('sp2');
  await page.locator('#recWh').selectOption('store');
  await page.locator('#recCase').fill('1');
  await page.locator('#recBottle').fill('0');
  await page.locator('#recSubmit').click();
  await expect(page.locator('#toast')).toContainText('盘点');

  await dismissP1(page);
  await page.locator('.tab[data-view="alert"]').click();
  await expect(page.locator('#alertBody')).toContainText('盘点差异');
  await expect(page.locator('#alertBody')).toContainText('P1');
});

test('TC-14 中英切换并持久化，桌面三栏恢复', async ({ page }) => {
  await open(page);
  await dismissP0(page);

  await page.locator('.lang [data-lang="en"]').click();
  await expect(page.locator('.tab[data-view="stock"]')).toContainText('Stock');
  await expect(page.locator('#summaryText')).toContainText('risk');

  await page.reload();
  await page.waitForTimeout(900);
  await expect(page.locator('.tab[data-view="stock"]')).toContainText('Stock');

  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = await page.evaluate(() => ({
    side: getComputedStyle(document.querySelector('.side')!).display,
    table: getComputedStyle(document.querySelector('#tableWrap')!).display,
    cards: getComputedStyle(document.querySelector('#stockList')!).display,
    columns: getComputedStyle(document.querySelector('.kpis')!).gridTemplateColumns.split(' ').length
  }));
  expect(layout.side).toBe('block');
  expect(layout.table).toBe('block');
  expect(layout.cards).toBe('none');
  expect(layout.columns).toBe(6);
});

test('TC-08 补货自动解除不足预警', async ({ page }) => {
  await open(page);
  await dismissP0(page);
  const before = await page.locator('#summaryText').textContent();

  await page.locator('#fabRecord').click();
  await page.locator('#recSpirit').selectOption('sp2');
  await page.locator('#recWh').selectOption('store');
  await page.locator('#recCase').fill('2');
  await page.locator('#recPrice').fill('980');
  await page.locator('#recSubmit').click();
  await expect(page.locator('#toast')).toContainText('入库');

  const card = page.locator('#stockList [data-sp="sp2"]');
  await expect(card.locator('.tag')).toHaveText('正常');
  await expect(page.locator('#summaryText')).not.toHaveText(before ?? '');
});
