import { expect, test, type Page } from '@playwright/test';

const APP = '/chuncang/';

async function open(page: Page): Promise<void> {
  await page.goto(APP);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('#kpis .kpi')).toHaveCount(9);
  await page.waitForTimeout(700);
  await dismissPopups(page);
}

async function dismissPopups(page: Page): Promise<void> {
  const modal = page.locator('#alertModal');
  if (await modal.evaluate(node => node.classList.contains('on'))) {
    await page.locator('#alertModal .primary').click();
    await expect(modal).not.toHaveClass(/on/);
  }
  await page.waitForTimeout(550);
  const pop = page.locator('#p1pop');
  if (await pop.evaluate(node => node.classList.contains('on'))) {
    await page.locator('#p1Later').click();
  }
}

async function snapshot(page: Page): Promise<any> {
  return page.evaluate(() => JSON.parse(localStorage.getItem('chuncang.state.v2')!));
}

test('首屏初始化、经营指标与三端布局', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await open(page);

  await expect(page.locator('#kpis')).toContainText('总库存成本');
  await expect(page.locator('#kpis')).toContainText('总盈亏');
  await expect(page.locator('#stockFilters button')).toHaveCount(4);
  await expect(page.locator('#tableBody tr')).toHaveCount(50);
  await expect(page.locator('#todayTop3 .today-item')).toHaveCount(3);

  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${width}px 横向溢出`).toBeLessThanOrEqual(0);
  }
  expect(errors).toEqual([]);
});

test('手机记一笔位于单行导航上方且不遮挡菜单', async ({ page }) => {
  await open(page);

  for (const width of [320, 375, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    const layout = await page.evaluate(() => {
      const bar = document.querySelector('.tabbar')!.getBoundingClientRect();
      const fab = document.querySelector('#fabRecord')!.getBoundingClientRect();
      const tabs = [...document.querySelectorAll<HTMLElement>('.tabbar .tab')].map(node => {
        const rect = node.getBoundingClientRect();
        return {
          name: node.textContent!.trim(),
          top: rect.top,
          overlaps: !(rect.right <= fab.left || rect.left >= fab.right || rect.bottom <= fab.top || rect.top >= fab.bottom)
        };
      });
      return {
        barHeight: bar.height,
        gap: bar.top - fab.bottom,
        overlaps: tabs.filter(tab => tab.overlaps).map(tab => tab.name),
        rowTops: [...new Set(tabs.map(tab => Math.round(tab.top)))]
      };
    });
    expect(layout.barHeight, `${width}px 导航应保持单行`).toBeLessThan(60);
    expect(layout.rowTops, `${width}px 导航应只有一行`).toHaveLength(1);
    expect(layout.gap, `${width}px 按钮应在导航上方`).toBeGreaterThanOrEqual(12);
    expect(layout.overlaps, `${width}px 按钮不得遮挡菜单`).toEqual([]);
  }

  await page.locator('.tab[data-view="report"]').click();
  await expect(page.locator('#view-report')).toBeVisible();
  await page.locator('.tab[data-view="ledgers"]').click();
  await expect(page.locator('#view-ledgers')).toBeVisible();
  await page.locator('#fabRecord').click();
  await expect(page.locator('#recordSheet')).toHaveClass(/on/);
});

test('库存搜索会筛选真实商品', async ({ page }) => {
  await open(page);
  const state = await snapshot(page);
  const product = state.products[0];

  await page.locator('#stockSearch').fill(product.nameZh);
  await expect(page.locator('#tableBody tr')).toHaveCount(1);
  await expect(page.locator('#tableBody')).toContainText(product.nameZh);
});

test('入库单新建商品后自动选中、提交真实流水并刷新保留', async ({ page }) => {
  await open(page);
  const before = await snapshot(page);
  const name = `自动化入库新品${Date.now()}`;

  await page.locator('#fabRecord').click();
  await page.locator('#newProductBtn').click();
  await expect(page.locator('#productMask')).toBeVisible();
  await page.locator('#productName').fill(name);
  await page.locator('#productBrand').fill('自动化品牌');
  await page.locator('#productCategory').selectOption('wine');
  await page.locator('#productSpec').fill('750ml');
  await page.locator('#productBpc').fill('12');
  await page.locator('#productRefPrice').fill('268');
  await page.locator('#productSafety').fill('24');
  await page.locator('#productSave').click();

  await expect(page.locator('#productMask')).toBeHidden();
  await expect(page.locator('#recordSheet')).toHaveClass(/on/);
  let state = await snapshot(page);
  const product = state.products.find((item: any) => item.nameZh === name);
  expect(product).toMatchObject({
    nameEn: name,
    category: 'wine',
    bottlesPerCase: 12,
    referencePriceFen: 26800,
    safetyStockBottles: 24,
    brandZh: '自动化品牌',
    spec: '750ml'
  });
  await expect(page.locator('#recSpirit')).toHaveValue(product.id);
  await expect(page.locator('#recPrice')).toHaveValue('268.00');

  await page.locator('#recCase').fill('2');
  await page.locator('#recBottle').fill('3');
  await page.locator('#recPrice').fill('200');
  await page.locator('#recSubmit').click();
  await expect(page.locator('#toast')).toContainText('入库');

  state = await snapshot(page);
  expect(state.entries).toHaveLength(before.entries.length + 1);
  const entry = state.entries[state.entries.length - 1];
  expect(entry).toMatchObject({ spiritId: product.id, kind: 'in', warehouse: 'store', bottlesDelta: 27 });

  await page.reload();
  await expect(page.locator('#kpis .kpi')).toHaveCount(9);
  await dismissPopups(page);
  state = await snapshot(page);
  expect(state.products.find((item: any) => item.id === product.id)).toEqual(product);
  expect(state.entries.some((item: any) => item.id === entry.id && item.bottlesDelta === 27)).toBe(true);
  await page.locator('#fabRecord').click();
  await page.locator('#recSpirit').selectOption(product.id);
  await expect(page.locator('#recSpirit')).toHaveValue(product.id);
});

test('出库单可新建并自动选中商品，零库存仍禁止出库', async ({ page }) => {
  await open(page);
  const before = await snapshot(page);
  const name = `自动化出库新品${Date.now()}`;

  await page.locator('#fabRecord').click();
  await page.locator('#recType [data-rt="out"]').click();
  await page.locator('#newProductBtn').click();
  await page.locator('#productName').fill(name);
  await page.locator('#productCategory').selectOption('baijiu');
  await page.locator('#productSpec').fill('500ml');
  await page.locator('#productBpc').fill('6');
  await page.locator('#productRefPrice').fill('399');
  await page.locator('#productSafety').fill('12');
  await page.locator('#productSave').click();

  const state = await snapshot(page);
  const product = state.products.find((item: any) => item.nameZh === name);
  expect(product).toBeTruthy();
  await expect(page.locator('#recSpirit')).toHaveValue(product.id);
  await expect(page.locator('#recType [data-rt="out"]')).toHaveClass(/on/);
  await expect(page.locator('#recPrice')).toHaveValue('399.00');
  expect(state.entries).toHaveLength(before.entries.length);

  await page.locator('#recSubmit').click();
  await expect(page.locator('#toast')).toContainText('库存不足');
  await expect(page.locator('#recordSheet')).toHaveClass(/on/);
  expect((await snapshot(page)).entries).toHaveLength(before.entries.length);

  await page.reload();
  await expect(page.locator('#kpis .kpi')).toHaveCount(9);
  expect((await snapshot(page)).products.some((item: any) => item.id === product.id)).toBe(true);
});

test('入库写入库存流水并可撤销', async ({ page }) => {
  await open(page);
  const state = await snapshot(page);
  const product = state.products[0];

  await page.locator('#fabRecord').click();
  await page.locator('#recSpirit').selectOption(product.id);
  await page.locator('#recCase').fill('1');
  await page.locator('#recBottle').fill('0');
  await page.locator('#recPrice').fill('100');
  await page.locator('#recSubmit').click();

  await expect(page.locator('#toast')).toContainText('入库');
  expect((await snapshot(page)).entries).toHaveLength(state.entries.length + 1);
  await page.locator('#undoBtn').click();
  await expect(page.locator('#toast')).toContainText('已撤销');
  expect((await snapshot(page)).entries).toHaveLength(state.entries.length + 2);
});

test('扫码匹配后打开对应出库单', async ({ page }) => {
  await open(page);
  const state = await snapshot(page);
  const product = state.products[0];

  await page.locator('#scanBtn').click();
  await expect(page.locator('#scanMask')).toBeVisible();
  await page.locator('#scanInput').fill(product.id);
  await page.locator('#scanInput').press('Enter');
  await expect(page.locator('#scanResult')).toContainText(product.nameZh);
  await page.locator('#scanResult [data-scan-act="out"]').click();

  await expect(page.locator('#recordSheet')).toHaveClass(/on/);
  await expect(page.locator('#recSpirit')).toHaveValue(product.id);
  await expect(page.locator('#recType [data-rt="out"]')).toHaveClass(/on/);
});

test('延迟摄像头拒绝不会清空已确认的照片入库信息', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () => new Promise((_, reject) => {
          (window as any).denyCamera = () => reject(new DOMException('Denied', 'NotAllowedError'));
        })
      }
    });
  });
  await open(page);
  const state = await snapshot(page);
  const product = state.products[0];

  await page.locator('#photoBtn').click();
  await page.locator('#photoInput').setInputFiles('../assets/product-375.jpg');
  await expect(page.locator('#photoResult img')).toBeVisible();
  await page.locator('#photoName').fill(product.nameZh);
  await page.locator('#photoQty').fill('2');
  await page.evaluate(() => (window as any).denyCamera());

  await expect(page.locator('#photoResult img')).toBeVisible();
  await expect(page.locator('#photoName')).toHaveCount(1);
  await expect(page.locator('#photoName')).toHaveValue(product.nameZh);
  await page.locator('#photoAddBtn').click();
  await expect(page.locator('#photoMask')).toBeHidden();
  await expect(page.locator('#recordSheet')).toHaveClass(/on/);
  await expect(page.locator('#recSpirit')).toHaveValue(product.id);
  await expect(page.locator('#recCase')).toHaveValue('0');
  await expect(page.locator('#recBottle')).toHaveValue('2');
});

test('CSV 导入同时创建商品和各仓库存流水', async ({ page }) => {
  await open(page);
  const name = `自动化导入酒${Date.now()}`;
  const csv = '酒品名称,品牌,品类(白酒/红酒/洋酒/啤酒),规格,每件瓶数,安全库存(瓶),参考售价(元),门店库存(瓶),仓库库存(瓶),在途库存(瓶),寄售库存(瓶)\n'
    + `${name},测试品牌,白酒,500ml,6,12,100,24,48,6,12`;

  await page.locator('#entryImport').click();
  await page.locator('#importFileInput').evaluate((input, content) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([content], 'inventory.csv', { type: 'text/csv' }));
    (input as HTMLInputElement).files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, csv);
  await expect(page.locator('#importPreviewBody')).toContainText('1 条有效');
  await page.locator('#importConfirmBtn').click();
  await expect(page.locator('#toast')).toContainText('90 瓶库存');

  const state = await snapshot(page);
  const product = state.products.find((item: any) => item.nameZh === name);
  expect(product).toBeTruthy();
  const entries = state.entries.filter((entry: any) => entry.spiritId === product.id);
  expect(entries.map((entry: any) => [entry.warehouse, entry.bottlesDelta])).toEqual([
    ['store', 24],
    ['warehouse', 48],
    ['transit', 6],
    ['consignment', 12]
  ]);
});

test('非老板盘点经审批执行并保留双方日志', async ({ page }) => {
  await open(page);
  const state = await snapshot(page);
  const product = state.products[0];

  await page.locator('#roleSelect').selectOption('sales');
  await page.locator('#fabRecord').click();
  await page.locator('#recType [data-rt="check"]').click();
  await page.locator('#recSpirit').selectOption(product.id);
  await page.locator('#recCase').fill('1');
  await page.locator('#recBottle').fill('0');
  await page.locator('#recSubmit').click();
  await page.locator('#recordSheet [data-close]').click();
  await page.locator('#roleSelect').selectOption('boss');
  await expect(page.locator('#approvalApprove')).toBeVisible();
  await page.locator('#approvalApprove').click();

  expect((await snapshot(page)).entries).toHaveLength(state.entries.length + 1);
  await page.locator('#logBtn').click();
  await expect(page.locator('#logBody')).toContainText('销售');
  await expect(page.locator('#logBody')).toContainText('老板');
});

test('预警处理后进入历史记录', async ({ page }) => {
  await open(page);
  await page.locator('.tab[data-view="alert"]').click();
  const ignore = page.locator('#alertBody [data-alert-act="ignore"]').first();
  await expect(ignore).toBeVisible();
  await ignore.click();
  await page.locator('#alertSeg [data-astate="done"]').click();
  await expect(page.locator('#alertBody')).toContainText('忽略');
});
