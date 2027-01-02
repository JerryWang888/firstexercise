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

test('库存与顶部搜索同步筛选真实商品', async ({ page }) => {
  await open(page);
  const state = await snapshot(page);
  const product = state.products[0];

  await page.locator('#stockSearch').fill(product.nameZh);
  await expect(page.locator('#tableBody tr')).toHaveCount(1);
  await expect(page.locator('#tableBody')).toContainText(product.nameZh);
  await expect(page.locator('#topSearch')).toHaveValue(product.nameZh);
  await expect(page.locator('#mktSearch')).toHaveValue(product.nameZh);

  await page.locator('#topSearch').fill('不存在的酒品XYZ');
  await expect(page.locator('#stockSearch')).toHaveValue('不存在的酒品XYZ');
  await expect(page.locator('#tableBody')).toContainText('没有找到相关酒品');

  await page.locator('#topSearch').fill('');
  await expect(page.locator('#tableBody tr')).toHaveCount(50);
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
  await page.waitForTimeout(700);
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
  await expect(page.locator('#photoResult')).toContainText('当前不支持自动识别');
  await expect(page.locator('#photoUnit')).toHaveCount(1);
  await page.locator('#photoName').fill(product.nameZh);
  await page.locator('#photoQty').fill('2');
  await page.evaluate(() => (window as any).denyCamera());

  await expect(page.locator('#photoResult img')).toBeVisible();
  await expect(page.locator('#photoName')).toHaveCount(1);
  await expect(page.locator('#photoName')).toHaveValue(product.nameZh);
  await page.locator('#photoAddBtn').click();
  await expect(page.locator('[data-photo-pick]').first()).toBeVisible();
  await page.locator('[data-photo-pick]', { hasText: product.nameZh }).first().click();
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
  await expect(page.locator('#importPreviewBody')).toContainText('1 条新建');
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

test('导入同名商品可合并库存，并可在数据备份里回滚批次', async ({ page }) => {
  await open(page);
  const before = await snapshot(page);
  const product = before.products[0];
  const catZh: Record<string, string> = { baijiu: '白酒', wine: '红酒', whisky: '洋酒', beer: '啤酒' };
  const header = '酒品名称,品牌,品类(白酒/红酒/洋酒/啤酒),规格,每件瓶数,安全库存(瓶),参考售价(元),门店库存(瓶),仓库库存(瓶),在途库存(瓶),寄售库存(瓶)';
  const csv = `${header}\n${product.nameZh},${product.brandZh ?? ''},${catZh[product.category]},${product.spec ?? ''},${product.bottlesPerCase},0,100,3,0,0,0`;

  await page.locator('#entryImport').click();
  await page.locator('#importFileInput').evaluate((input, content) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([content], 'merge.csv', { type: 'text/csv' }));
    (input as HTMLInputElement).files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, csv);

  await expect(page.locator('#importPreviewBody')).toContainText('库存中已存在同款酒品');
  await expect(page.locator('#importConfirmBtn')).toBeDisabled();
  await page.locator('#importDuplicateMode').selectOption('merge');
  await expect(page.locator('#importPreviewBody')).toContainText('同名同规格，合并库存');
  await expect(page.locator('#importConfirmBtn')).toBeEnabled();
  await page.locator('#importConfirmBtn').click();
  await expect(page.locator('#toast')).toContainText('合并 1 款');

  const merged = await snapshot(page);
  const entries = merged.entries.filter(
    (entry: any) => entry.spiritId === product.id && String(entry.note ?? '').includes('批量导入')
  );
  expect(entries).toHaveLength(1);
  expect(entries[0].bottlesDelta).toBe(3);
  expect(merged.products.filter((item: any) => item.nameZh === product.nameZh)).toHaveLength(1);
  expect(merged.importBatches).toHaveLength(1);

  page.on('dialog', dialog => dialog.accept());
  await page.locator('#entryBackup').click();
  await expect(page.locator('#backupMask')).toBeVisible();
  await page.locator('[data-batch-rollback]').first().click();
  await expect(page.locator('#toast')).toContainText('批次已回滚');

  const rolledBack = await snapshot(page);
  expect(rolledBack.importBatches).toHaveLength(0);
  expect(rolledBack.entries.some((entry: any) => entry.id === entries[0].id)).toBe(false);
  expect(rolledBack.products.some((item: any) => item.id === product.id)).toBe(true);
});

test('同名但规格不同的行必须逐行选择，选合并后不再新建重复商品', async ({ page }) => {
  await open(page);
  const before = await snapshot(page);
  const nameCount = new Map<string, number>();
  for (const item of before.products) nameCount.set(item.nameZh, (nameCount.get(item.nameZh) ?? 0) + 1);
  const product = before.products.find((item: any) => nameCount.get(item.nameZh) === 1 && (item.spec ?? '') !== '');
  expect(product).toBeTruthy();
  const catZh: Record<string, string> = { baijiu: '白酒', wine: '红酒', whisky: '洋酒', beer: '啤酒' };
  const header = '酒品名称,品牌,品类(白酒/红酒/洋酒/啤酒),规格,每件瓶数,安全库存(瓶),参考售价(元),门店库存(瓶),仓库库存(瓶),在途库存(瓶),寄售库存(瓶)';
  const csv = `${header}\n${product.nameZh},${product.brandZh ?? ''},${catZh[product.category]},999ml,${product.bottlesPerCase},0,100,5,0,0,0`;

  await page.locator('#entryImport').click();
  await page.locator('#importFileInput').evaluate((input, content) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([content], 'same-name.csv', { type: 'text/csv' }));
    (input as HTMLInputElement).files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, csv);

  const preview = page.locator('#importPreviewBody');
  await expect(preview).toContainText('条同名待确认');
  await expect(preview).toContainText('请在下表逐行选择');
  await expect(preview).toContainText('请选择…');
  await expect(page.locator('#importConfirmBtn')).toBeDisabled();
  // 没有条码/同规格匹配时，全局“跳过/合并”下拉不应出现
  await expect(page.locator('#importDuplicateMode')).toHaveCount(0);

  await page.locator('.import-row-target').first().selectOption(product.id);
  await expect(preview).toContainText('同名不同规格，合并到所选商品');
  await expect(preview).toContainText('1 条合并');
  await expect(page.locator('#importConfirmBtn')).toBeEnabled();
  await page.locator('#importConfirmBtn').click();
  await expect(page.locator('#toast')).toContainText('合并 1 款');

  const after = await snapshot(page);
  expect(after.products.filter((item: any) => item.nameZh === product.nameZh)).toHaveLength(1);
  const entries = after.entries.filter(
    (entry: any) => entry.spiritId === product.id && String(entry.note ?? '').includes('批量导入')
  );
  expect(entries).toHaveLength(1);
  expect(entries[0].bottlesDelta).toBe(5);
});

test('数据备份可导出 JSON，非法备份不改动数据', async ({ page }) => {
  await open(page);
  const before = await snapshot(page);

  await page.locator('#entryBackup').click();
  const downloadPromise = page.waitForEvent('download');
  await page.locator('#backupExportBtn').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.json$/);

  await page.locator('#backupFileInput').evaluate(input => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['{"schemaVersion":1}'], 'bad.json', { type: 'application/json' }));
    (input as HTMLInputElement).files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.locator('#backupRestoreStatus')).toContainText('未修改任何数据');
  const after = await snapshot(page);
  expect(after.products.length).toBe(before.products.length);
  expect(after.entries.length).toBe(before.entries.length);
});

test('本地数据损坏时常驻警示条提示当前是演示数据，原始内容仍被备份', async ({ page }) => {
  await page.goto(APP);
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('chuncang.state.v2', '{broken json');
  });
  await page.reload();
  const bar = page.locator('#corruptBar');
  await expect(bar).toBeVisible();
  await expect(bar).toContainText('现在看到的是演示数据');
  await expect(bar).toContainText('打开数据备份');
  // 只有“打开数据备份”一个按钮，没有关闭按钮，避免店员点掉后误以为数据正常
  await expect(bar.locator('button')).toHaveCount(1);
  const backupKeys = await page.evaluate(() =>
    Object.keys(localStorage).filter(key => key.startsWith('chuncang.corrupt.'))
  );
  expect(backupKeys.length).toBeGreaterThan(0);
  await bar.locator('button').click();
  await expect(page.locator('#backupMask')).toBeVisible();
});

test('云端同步未配置时按钮禁用，占位 key 不会被当成已连接', async ({ page }) => {
  await open(page);
  await page.locator('#entryBackup').click();
  await expect(page.locator('#backupMask')).toBeVisible();
  await expect(page.locator('#cloudConfigStatus')).toContainText('未配置');
  await expect(page.locator('#cloudLoginBtn')).toBeDisabled();
  await expect(page.locator('#cloudPushBtn')).toBeDisabled();
  await expect(page.locator('#cloudPullBtn')).toBeDisabled();

  await page.locator('#cloudUrl').fill('https://xxxxx.supabase.co');
  await page.locator('#cloudKey').fill('eyJhbGci...');
  await page.locator('#cloudSaveBtn').click();
  await expect(page.locator('#toast')).toContainText('anon key 无效');
  await expect(page.locator('#cloudConfigStatus')).toContainText('未配置');
  await expect(page.locator('#cloudLoginBtn')).toBeDisabled();
  expect(await page.evaluate(() => localStorage.getItem('chuncang-cloud'))).toBeNull();

  const anonKey = await page.evaluate(() => {
    const b64 = (value: unknown) =>
      btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role: 'anon', ref: 'demo', exp: 4102444800 })}.sig`;
  });
  await page.locator('#cloudUrl').fill('https://demo1234.supabase.co');
  await page.locator('#cloudKey').fill(anonKey);
  await page.locator('#cloudSaveBtn').click();
  await expect(page.locator('#cloudConfigStatus')).toContainText('已配置：https://demo1234.supabase.co');
  await expect(page.locator('#cloudLoginBtn')).toBeEnabled();
  // 只有配置、没有登录时仍然不能上传或拉取
  await expect(page.locator('#cloudPushBtn')).toBeDisabled();
  await expect(page.locator('#cloudPullBtn')).toBeDisabled();
});

test('有订单的客户删除改为停用并保留历史，可恢复启用', async ({ page }) => {
  await open(page);
  const state = await snapshot(page);
  const customer = state.customers.find((item: any) =>
    state.salesOrders.some((order: any) => order.customerId === item.id)
  );
  expect(customer).toBeTruthy();

  await page.locator('[data-view="customer"]').click();
  page.on('dialog', dialog => dialog.accept());
  await page.locator(`[data-cu-act="del"][data-cu="${customer.id}"]`).click();
  await expect(page.locator('#toast')).toContainText('客户已停用');

  const archived = await snapshot(page);
  expect(archived.customers.find((item: any) => item.id === customer.id).archived).toBe(true);
  expect(archived.salesOrders.some((order: any) => order.customerId === customer.id)).toBe(true);
  await expect(page.locator(`[data-cu-act="restore"][data-cu="${customer.id}"]`)).toBeVisible();

  await page.locator(`[data-cu-act="restore"][data-cu="${customer.id}"]`).click();
  await expect(page.locator('#toast')).toContainText('客户已恢复');
  const restored = await snapshot(page);
  expect(restored.customers.find((item: any) => item.id === customer.id).archived).toBe(false);
});

test('CSV 导入拦截空名称、非法数量、异常库存与重复酒品', async ({ page }) => {
  await open(page);
  const name = `校验导入酒${Date.now()}`;
  const header = '酒品名称,品牌,品类(白酒/红酒/洋酒/啤酒),规格,每件瓶数,安全库存(瓶),参考售价(元),门店库存(瓶),仓库库存(瓶),在途库存(瓶),寄售库存(瓶)';
  const csv = [
    header,
    ',测试品牌,白酒,500ml,6,12,100,1,1,0,0',
    `${name}甲,测试品牌,白酒,500ml,-3,12,100,1,1,0,0`,
    `${name}乙,测试品牌,白酒,500ml,6,12,100,-5,1,0,0`,
    `${name}丙,测试品牌,白酒,500ml,6,12,100,1,2000000,0,0`,
    `${name}丁,测试品牌,白酒,500ml,6,12,100,1,1,0,0`,
    `${name}丁,测试品牌,白酒,500ml,6,12,100,2,2,0,0`
  ].join('\n');

  await page.locator('#entryImport').click();
  await page.locator('#importFileInput').evaluate((input, content) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([content], 'invalid.csv', { type: 'text/csv' }));
    (input as HTMLInputElement).files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, csv);

  const preview = page.locator('#importPreviewBody');
  await expect(preview).toContainText('名称为空');
  await expect(preview).toContainText('每件瓶数必须是大于 0 的整数');
  await expect(preview).toContainText('必须是非负整数');
  await expect(preview).toContainText('数量异常');
  await expect(preview).toContainText('文件内重复酒品');
  await expect(page.locator('#importConfirmBtn')).toBeDisabled();

  const state = await snapshot(page);
  expect(state.products.some((product: any) => product.nameZh.startsWith(name))).toBe(false);
});

test('非老板提交盘点申请，老板在审批中心批准后写入库存', async ({ page }) => {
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

  await expect(page.locator('#recordSheet')).not.toHaveClass(/on/);
  await expect(page.locator('#toast')).toContainText('申请已提交');
  let after = await snapshot(page);
  expect(after.entries).toHaveLength(state.entries.length);
  expect(after.approvalRequests).toHaveLength(1);
  expect(after.approvalRequests[0]).toMatchObject({
    kind: 'check',
    applicantRole: 'sales',
    status: 'pending',
    spiritId: product.id
  });

  await page.locator('.tab[data-view="approval"]').click();
  await expect(page.locator('#approvalList')).toContainText('待审批');
  await expect(page.locator('#approvalList')).toContainText(product.nameZh);
  await expect(page.locator('#approvalList')).toContainText('销售');
  await expect(page.locator('#approvalList')).toContainText('6 瓶');
  await expect(page.locator('[data-ap-act="approve"]')).toHaveCount(0);
  await expect(page.locator('[data-ap-act="reject"]')).toHaveCount(0);

  await page.locator('#roleSelect').selectOption('boss');
  await page.locator('.tab[data-view="approval"]').click();
  await expect(page.locator('[data-ap-act="approve"]')).toBeVisible();
  await page.locator('[data-ap-act="approve"]').click();

  await expect(page.locator('#toast')).toContainText('已批准并执行');
  after = await snapshot(page);
  expect(after.entries).toHaveLength(state.entries.length + 1);
  expect(after.approvalRequests[0].status).toBe('approved');

  // 申请人登录后能看到处理结果
  await page.locator('#roleSelect').selectOption('sales');
  await page.locator('.tab[data-view="approval"]').click();
  await expect(page.locator('#toast')).toContainText('1 条申请已有处理结果');
  await expect(page.locator('#approvalList')).toContainText('已批准');
});

test('审批拒绝不修改库存，并通知申请人', async ({ page }) => {
  await open(page);
  const state = await snapshot(page);
  const product = state.products[0];

  await page.locator('#roleSelect').selectOption('warehouse');
  await page.locator('#fabRecord').click();
  await page.locator('#recType [data-rt="damage"]').click();
  await page.locator('#recSpirit').selectOption(product.id);
  await page.locator('#recCase').fill('0');
  await page.locator('#recBottle').fill('1');
  await page.locator('#recSubmit').click();
  await expect(page.locator('#toast')).toContainText('申请已提交');
  let after = await snapshot(page);
  expect(after.entries).toHaveLength(state.entries.length);
  expect(after.approvalRequests[0]).toMatchObject({ kind: 'damage', status: 'pending' });

  await page.locator('#roleSelect').selectOption('boss');
  await page.locator('.tab[data-view="approval"]').click();
  await expect(page.locator('#approvalList')).toContainText('破损出库');
  await page.locator('[data-ap-act="reject"]').click();
  await expect(page.locator('#toast')).toContainText('库存未修改');
  after = await snapshot(page);
  expect(after.entries).toHaveLength(state.entries.length);
  expect(after.approvalRequests[0].status).toBe('rejected');

  await page.locator('#roleSelect').selectOption('warehouse');
  await page.locator('.tab[data-view="approval"]').click();
  await expect(page.locator('#toast')).toContainText('1 条申请已有处理结果');
  await expect(page.locator('#approvalList')).toContainText('已拒绝');

  // 页面可继续操作
  await page.locator('.tab[data-view="stock"]').click();
  await page.locator('#fabRecord').click();
  await expect(page.locator('#recordSheet')).toHaveClass(/on/);
  await page.locator('[data-close="recordSheet"]').click();
});

test('预警处理后进入历史记录', async ({ page }) => {
  await open(page);
  await page.locator('.tab[data-view="alert"]').click();
  const ignore = page.locator('#alertBody [data-alert-act="ignore"]').first();
  await expect(ignore).toBeVisible();
  await ignore.click();
  await page.locator('#alertSeg [data-astate="done"]').click();
  await expect(page.locator('#alertBody')).toContainText('忽略');
  const state = await snapshot(page);
  const ignored = Object.values(state.alertHandles as Record<string, any[]>)
    .flat()
    .filter((handle: any) => handle.action === 'ignored');
  expect(ignored).toHaveLength(1);
});

test('预警动作生成真实调拨、补货单、清货清单并保存安全库存', async ({ page }) => {
  await open(page);
  const before = await snapshot(page);
  const stockBy = (state: any, spiritId: string, warehouse: string) => state.entries
    .filter((entry: any) => entry.spiritId === spiritId && entry.warehouse === warehouse)
    .reduce((sum: number, entry: any) => sum + entry.bottlesDelta, 0);
  await page.locator('.tab[data-view="alert"]').click();

  // 一键调拨：先真实调拨 1 瓶形成分仓库存，再从对应预警执行调拨
  await page.locator('.tab[data-view="alert"]').click();
  let target: { product: any; source: string } | null = null;
  const rows = page.locator('#alertBody .alert-row');
  for (let i = 0; i < 10 && !target; i++) {
    const row = rows.nth(i);
    if ((await row.count()) === 0) break;
    const productName = ((await row.locator('b').first().textContent()) ?? '').trim();
    const product = before.products.find((item: any) => item.nameZh === productName);
    if (!product) continue;
    const source = ['warehouse', 'store', 'consignment']
      .find(warehouse => stockBy(before, product.id, warehouse) >= 1);
    if (source) target = { product, source };
  }
  expect(target).toBeTruthy();
  const destination = target!.source === 'store' ? 'warehouse' : 'store';

  await page.locator('#fabRecord').click();
  await page.locator('#recType [data-rt="move"]').click();
  await page.locator('#recSpirit').selectOption(target!.product.id);
  await page.locator('#recWh').selectOption(target!.source);
  await page.locator('#recTo').selectOption(destination);
  await page.locator('#recCase').fill('0');
  await page.locator('#recBottle').fill('1');
  await page.locator('#recSubmit').click();
  const sheet = page.locator('#recordSheet');
  if (await sheet.evaluate(node => node.classList.contains('on'))) {
    await page.locator('[data-close="recordSheet"]').click();
  }

  await page.locator('.tab[data-view="alert"]').click();
  const transferRow = page.locator('#alertBody .alert-row')
    .filter({ hasText: target!.product.nameZh })
    .first();
  await expect(transferRow).toBeVisible();
  await transferRow.locator('[data-alert-act="transfer"]').click();
  const afterTransfer = await snapshot(page);
  const countKind = (state: any, kind: string) => state.entries.filter((entry: any) => entry.kind === kind).length;
  expect(countKind(afterTransfer, 'transfer-out')).toBe(countKind(before, 'transfer-out') + 2);
  expect(countKind(afterTransfer, 'transfer-in')).toBe(countKind(before, 'transfer-in') + 2);

  // 生成补货单
  await page.locator('#alertBody .alert-row [data-alert-act="restock"]').first().click();
  const afterRestock = await snapshot(page);
  expect(afterRestock.restockOrders).toHaveLength(1);
  expect(afterRestock.restockOrders[0].orderNo).toMatch(/^RO/);
  await expect(page.locator('#alertRecords')).toContainText('补货单');

  // 加入清货清单（只对仍有库存的预警展示入口）
  await page.locator('#alertBody [data-alert-act="clearance"]').first().click();
  const afterClearance = await snapshot(page);
  expect(afterClearance.clearanceItems).toHaveLength(1);
  expect(afterClearance.clearanceItems[0].bottles).toBeGreaterThan(0);
  await expect(page.locator('#alertRecords')).toContainText('清货清单');

  // 修改阈值：打开对应商品设置并保存
  const thresholdRow = page.locator('#alertBody .alert-row').first();
  const thresholdName = ((await thresholdRow.locator('b').first().textContent()) ?? '').trim();
  await thresholdRow.locator('[data-alert-act="threshold"]').click();
  await expect(page.locator('#thresholdMask')).toBeVisible();
  await expect(page.locator('#thresholdProduct')).toHaveText(thresholdName);
  await page.locator('#thresholdValue').fill('99');
  await page.locator('#thresholdForm button[type="submit"]').click();
  await expect(page.locator('#thresholdMask')).toBeHidden();
  const afterThreshold = await snapshot(page);
  const updated = afterThreshold.products.find((item: any) => item.nameZh === thresholdName);
  expect(updated.safetyStockBottles).toBe(99);
});

test('单据中心支持补货到货、取消和清货出库、移除', async ({ page }) => {
  await open(page);
  await page.locator('.tab[data-view="alert"]').click();
  const restockBtn = page.locator('#alertBody [data-alert-act="restock"]').first();
  await expect(restockBtn).toBeVisible();
  await restockBtn.click();
  let state = await snapshot(page);
  expect(state.restockOrders).toHaveLength(1);
  const orderNo = state.restockOrders[0].orderNo;
  const orderProduct = state.restockOrders[0].spiritId;

  await page.locator('.tab[data-view="restock"]').click();
  await expect(page.locator('#view-restock')).toBeVisible();
  await expect(page.locator('#restockList')).toContainText(orderNo);
  await expect(page.locator('#restockList')).toContainText('待补货');
  await expect(page.locator('#restockList')).toContainText('确认到货');
  await page.locator('[data-ro-act="receive"]').first().click();
  await expect(page.locator('#toast')).toContainText('入库');
  state = await snapshot(page);
  expect(state.restockOrders[0].status).toBe('received');
  expect(state.entries.some((entry: any) => entry.spiritId === orderProduct && entry.kind === 'in')).toBe(true);

  // 第二张补货单可取消，且不写库存
  await page.locator('.tab[data-view="alert"]').click();
  await page.locator('#alertBody [data-alert-act="restock"]').first().click();
  state = await snapshot(page);
  expect(state.restockOrders).toHaveLength(2);
  const entriesBeforeCancel = state.entries.length;
  await page.locator('.tab[data-view="restock"]').click();
  await page.locator('[data-ro-act="cancel"]').first().click();
  await expect(page.locator('#toast')).toContainText('已取消补货');
  state = await snapshot(page);
  expect(state.restockOrders.filter((order: any) => order.status === 'cancelled')).toHaveLength(1);
  expect(state.entries).toHaveLength(entriesBeforeCancel);

  // 清货：生成真实已发货销售单
  await page.locator('.tab[data-view="alert"]').click();
  await page.locator('#alertBody [data-alert-act="clearance"]').first().click();
  state = await snapshot(page);
  expect(state.clearanceItems[0].status).toBe('pending');
  await page.locator('.tab[data-view="restock"]').click();
  await page.locator('#docSeg [data-doc="clearance"]').click();
  await expect(page.locator('#view-clearance')).toBeVisible();
  await expect(page.locator('#clearanceList')).toContainText('待清货');
  await page.locator('[data-cl-act="sell"]').first().click();
  await expect(page.locator('#clearanceSellMask')).toBeVisible();
  await expect(page.locator('#clearanceSellInfo')).toContainText('当前可用');
  const customerId = await page.locator('#clearanceSellCustomer option').nth(1).getAttribute('value');
  await page.locator('#clearanceSellCustomer').selectOption(customerId!);
  await page.locator('#clearanceSellBottles').fill(String(state.clearanceItems[0].bottles));
  await page.locator('#clearanceSellPrice').fill('88.00');
  await page.locator('#clearanceSellForm button[type="submit"]').click();
  await expect(page.locator('#toast')).toContainText('已生成清货销售单');
  state = await snapshot(page);
  expect(state.clearanceItems[0].status).toBe('sold');
  const clearanceOrder = state.salesOrders.find((order: any) => order.id === state.clearanceItems[0].salesOrderId);
  expect(clearanceOrder.status).toBe('shipped');
  expect(clearanceOrder.customerId).toBe(customerId);
  expect(clearanceOrder.unitPriceFen).toBe(8800);
  expect(clearanceOrder.revenueFen).toBeGreaterThan(0);

  // 另一条清货记录可移除
  await page.locator('.tab[data-view="alert"]').click();
  await page.locator('#alertBody [data-alert-act="clearance"]').first().click();
  state = await snapshot(page);
  const pendingItem = state.clearanceItems.find((item: any) => item.status === 'pending');
  expect(pendingItem).toBeTruthy();
  await page.locator('.tab[data-view="restock"]').click();
  await page.locator('#docSeg [data-doc="clearance"]').click();
  await page.locator(`[data-cl="${pendingItem.id}"] [data-cl-act="remove"]`).click();
  await expect(page.locator('#toast')).toContainText('已从清货清单移除');
  state = await snapshot(page);
  expect(state.clearanceItems.find((item: any) => item.id === pendingItem.id).status).toBe('removed');
});

test('零库存预警不显示清货入口，只保留补货', async ({ page }) => {
  await open(page);
  await page.locator('.tab[data-view="alert"]').click();
  const rows = page.locator('#alertBody .alert-row');
  const count = await rows.count();
  expect(count).toBeGreaterThan(0);
  const state = await snapshot(page);
  const totalOf = (spiritId: string) => state.entries
    .filter((entry: any) => entry.spiritId === spiritId && entry.warehouse !== 'transit')
    .reduce((sum: number, entry: any) => sum + entry.bottlesDelta, 0);
  let checked = 0;
  for (let index = 0; index < Math.min(count, 15); index++) {
    const row = rows.nth(index);
    const key = await row.getAttribute('data-alert');
    if (!key) continue;
    const spiritId = key.split(':')[0] ?? '';
    if (totalOf(spiritId) > 0) continue;
    await expect(row.locator('[data-alert-act="clearance"]')).toHaveCount(0);
    await expect(row.locator('[data-alert-act="restock"]')).toHaveCount(1);
    checked++;
  }
  expect(checked).toBeGreaterThan(0);
});

test('新建销售单必须选择客户酒品仓库数量单价并生成唯一编号', async ({ page }) => {
  await open(page);
  const before = await snapshot(page);
  const usedNos = new Set(before.salesOrders.map((order: any) => order.orderNo));
  const customerId = before.customers[0].id;
  const spiritId = before.products[0].id;

  await page.locator('.tab[data-view="sales"]').click();
  await page.locator('#newSoBtn').click();
  await expect(page.locator('#salesOrderMask')).toBeVisible();
  await page.locator('#soCustomerInput').selectOption(customerId);
  await page.locator('#soSpiritInput').selectOption(spiritId);
  await page.locator('#soWarehouseInput').selectOption('warehouse');
  await page.locator('#soCaseInput').fill('1');
  await page.locator('#soBottleInput').fill('2');
  await page.locator('#soPriceInput').fill('888');
  await page.locator('#salesOrderForm button[type="submit"]').click();
  await expect(page.locator('#salesOrderMask')).toBeHidden();

  const after = await snapshot(page);
  expect(after.salesOrders.length).toBe(before.salesOrders.length + 1);
  const created = after.salesOrders[after.salesOrders.length - 1];
  expect(created.customerId).toBe(customerId);
  expect(created.spiritId).toBe(spiritId);
  expect(created.warehouse).toBe('warehouse');
  expect(created.unitPriceFen).toBe(88800);
  expect(usedNos.has(created.orderNo)).toBe(false);
  await expect(page.locator('#soList')).toContainText(created.orderNo);
});

test('新建客户填写真实资料，编辑时回填并保存', async ({ page }) => {
  await open(page);
  await page.locator('.tab[data-view="customer"]').click();
  await page.locator('#newCuBtn').click();
  await expect(page.locator('#customerMask')).toBeVisible();
  await page.locator('#customerNameInput').fill('验收客户甲');
  await page.locator('#customerPhoneInput').fill('13900001111');
  await page.locator('#customerNoteInput').fill('首次拜访');
  await page.locator('#customerForm button[type="submit"]').click();
  await expect(page.locator('#customerMask')).toBeHidden();

  const state = await snapshot(page);
  const created = state.customers.find((customer: any) => customer.nameZh === '验收客户甲');
  expect(created).toBeTruthy();
  expect(created.phone).toBe('13900001111');
  expect(created.note).toBe('首次拜访');

  await page.locator(`[data-cu-act="edit"][data-cu="${created.id}"]`).click();
  await expect(page.locator('#customerFormTitle')).toContainText('编辑客户');
  await expect(page.locator('#customerNameInput')).toHaveValue('验收客户甲');
  await expect(page.locator('#customerPhoneInput')).toHaveValue('13900001111');
  await page.locator('#customerNoteInput').fill('已回访');
  await page.locator('#customerForm button[type="submit"]').click();

  const after = await snapshot(page);
  const saved = after.customers.find((customer: any) => customer.id === created.id);
  expect(saved.nameZh).toBe('验收客户甲');
  expect(saved.note).toBe('已回访');
});

test('导出视图下载匹配当前筛选的真实 CSV', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await page.locator('#stockSearch').fill('茅台');
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    (window as any).__csv = '';
    const original = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob) => {
      void blob.text().then(text => { (window as any).__csv = text; });
      return original(blob);
    };
  });
  await page.locator('#deskTools [data-i18n="exportBtn"]').click();
  await expect(page.locator('#exportMask')).toBeVisible();
  // 先用当前筛选口径导出
  await page.locator('#exportScopeChips [data-exp-scope="filtered"]').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#exportConfirm').click()
  ]);
  expect(download.suggestedFilename()).toContain('.csv');
  await page.waitForFunction(() => ((window as any).__csv ?? '').length > 0);
  const content = await page.evaluate(() => (window as any).__csv as string);
  const lines = content.split('\r\n').filter((line: string) => line.trim() !== '');
  expect(lines[0]).toContain('酒品');
  expect(lines.length).toBeGreaterThan(1);
  for (const line of lines.slice(1)) expect(line).toContain('茅台');
});

test('勾选两款酒打开对比弹窗展示库存成本状态与流水', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const rows = page.locator('#tableBody tr');
  await rows.nth(0).locator('input.chk').check();
  await rows.nth(1).locator('input.chk').check();
  await page.locator('#compareBtn').click();
  await expect(page.locator('#compareMask')).toBeVisible();
  await expect(page.locator('#compareBody')).toContainText('总库存');
  await expect(page.locator('#compareBody')).toContainText('平均成本');
  await expect(page.locator('#compareBody')).toContainText('近期流水');
  await page.locator('#compareClose').click();
  await expect(page.locator('#compareMask')).toBeHidden();
});

test('提货卡发放登记权益，兑换生成销售单并出库且不可重复兑换', async ({ page }) => {
  await open(page);
  const before = await snapshot(page);
  const stockIn = (state: any, spiritId: string, warehouse: string) => state.entries
    .filter((entry: any) => entry.spiritId === spiritId && entry.warehouse === warehouse)
    .reduce((sum: number, entry: any) => sum + entry.bottlesDelta, 0);
  const product = before.products.find((item: any) => stockIn(before, item.id, 'warehouse') >= 2);
  expect(product).toBeTruthy();
  const customerId = before.customers[0].id;

  await page.locator('.tab[data-view="gift"]').click();
  await page.locator('#issueGiftBtn').click();
  await expect(page.locator('#giftIssueMask')).toBeVisible();
  await page.locator('#giftCustomerInput').selectOption(customerId);
  await page.locator('#giftSpiritInput').selectOption(product.id);
  await page.locator('#giftWarehouseInput').selectOption('warehouse');
  await page.locator('#giftBottlesInput').fill('2');
  await page.locator('#giftExpiryInput').fill('2027-12-31');
  await page.locator('#giftIssueForm button[type="submit"]').click();
  await expect(page.locator('#giftIssueMask')).toBeHidden();

  const issued = await snapshot(page);
  const card = issued.giftCards[issued.giftCards.length - 1];
  expect(card.status).toBe('active');
  expect(card.bottles).toBe(2);
  // 发放只登记权益，不扣库存
  expect(stockIn(issued, product.id, 'warehouse')).toBe(stockIn(before, product.id, 'warehouse'));

  await page.locator('#redeemGiftBtn').click();
  await page.locator('#redeemCardNo').fill(card.id);
  await page.locator('#giftRedeemForm button[type="submit"]').click();
  await expect(page.locator('#giftRedeemMask')).toBeHidden();

  const after = await snapshot(page);
  const redeemed = after.giftCards.find((item: any) => item.id === card.id);
  expect(redeemed.status).toBe('redeemed');
  const order = after.salesOrders.find((item: any) => item.id === redeemed.redeemedOrderId);
  expect(order.status).toBe('shipped');
  const redeemEntries = after.entries.filter((entry: any) => entry.kind === 'gift-redeem' && entry.spiritId === product.id);
  expect(redeemEntries.length).toBe(1);
  expect(redeemEntries[0].bottlesDelta).toBe(-2);

  await page.locator('#redeemGiftBtn').click();
  await page.locator('#redeemCardNo').fill(card.id);
  await page.locator('#giftRedeemForm button[type="submit"]').click();
  await expect(page.locator('#giftRedeemMask')).toBeVisible();
  await expect(page.locator('#redeemCardHint')).toContainText('已经兑换');
});

test('盘点备注不清零实盘，负数实盘被拒绝', async ({ page }) => {
  await open(page);
  await page.locator('.tab[data-view="stocktake"]').click();
  await page.locator('#stWarehouseSel').selectOption('warehouse');
  await page.locator('#newStBtn').click();
  await expect(page.locator('#stocktakeBody .st-physical').first()).toBeVisible();

  const firstRow = page.locator('#stocktakeBody .st-lines tbody tr').first();
  const book = Number((await firstRow.locator('td').nth(1).innerText()).trim());
  const physical = firstRow.locator('.st-physical');
  await physical.fill(String(book + 2));
  await physical.blur();
  await firstRow.locator('.st-note').fill('实盘比账面多2瓶');
  await firstRow.locator('.st-note').blur();
  await expect(physical).toHaveValue(String(book + 2));
  await expect(firstRow.locator('.st-diff')).toContainText('+2');

  // 只改备注不改数量
  await firstRow.locator('.st-note').fill('再补一句备注');
  await firstRow.locator('.st-note').blur();
  await expect(physical).toHaveValue(String(book + 2));

  const beforeSubmit = await snapshot(page);
  // 有差异时提交需要二次确认
  page.on('dialog', dialog => dialog.accept());
  await page.locator('[data-st-submit]').first().click();
  await expect(page.locator('#toast')).toContainText('已提交盘点');
  const afterSubmit = await snapshot(page);
  expect(afterSubmit.entries).toHaveLength(beforeSubmit.entries.length + 1);
  expect(afterSubmit.entries[afterSubmit.entries.length - 1].bottlesDelta).toBe(2);
  expect(afterSubmit.stocktakeLines[0].physicalBottles).toBe(book + 2);

  // 新建盘点单，负数实盘被拒绝并恢复原值
  await page.locator('#newStBtn').click();
  const negativeInput = page.locator('#stocktakeBody .st-physical').last();
  const negativeRow = negativeInput.locator('xpath=ancestor::tr');
  const negativeBook = Number((await negativeRow.locator('td').nth(1).innerText()).trim());
  await negativeInput.fill('-5');
  await negativeInput.blur();
  await expect(page.locator('#toast')).toContainText('大于等于 0');
  await expect(negativeInput).toHaveValue(String(negativeBook));
});

test('非老板盘点提交只生成审批，老板批准后才改库存', async ({ page }) => {
  await open(page);
  const before = await snapshot(page);
  const entriesBefore = before.entries.length;

  await page.locator('#roleSelect').selectOption('warehouse');
  await page.locator('.tab[data-view="stocktake"]').click();
  await page.locator('#stWarehouseSel').selectOption('warehouse');
  await page.locator('#newStBtn').click();
  const firstRow = page.locator('#stocktakeBody .st-lines tbody tr').first();
  const book = Number((await firstRow.locator('td').nth(1).innerText()).trim());
  const physical = firstRow.locator('.st-physical');
  await physical.fill(String(book + 1));
  await physical.blur();
  await page.locator('[data-st-submit]').first().click();
  await expect(page.locator('#toast')).toContainText('老板批准');

  let state = await snapshot(page);
  expect(state.entries).toHaveLength(entriesBefore);
  expect(state.approvalRequests).toHaveLength(1);
  expect(state.approvalRequests[0]).toMatchObject({
    kind: 'check',
    applicantRole: 'warehouse',
    status: 'pending',
    quantity: book + 1
  });
  expect(state.stocktakeTasks[0].status).toBe('submitted');

  await page.locator('.tab[data-view="approval"]').click();
  await expect(page.locator('#approvalList')).toContainText('待审批');
  await expect(page.locator('[data-ap-act="approve"]')).toHaveCount(0);

  await page.locator('#roleSelect').selectOption('boss');
  await page.locator('.tab[data-view="approval"]').click();
  await page.locator('[data-ap-act="approve"]').first().click();
  await expect(page.locator('#toast')).toContainText('已批准并执行');
  state = await snapshot(page);
  expect(state.entries).toHaveLength(entriesBefore + 1);
  expect(state.entries[state.entries.length - 1].bottlesDelta).toBe(1);
});

test('打印只输出当前模块并带标题时间', async ({ page }) => {
  await open(page);
  await page.locator('.tab[data-view="stock"]').click();
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await expect(page.locator('#view-stock')).toBeVisible();
  await expect(page.locator('#view-alert')).toBeHidden();
  await expect(page.locator('#view-report')).toBeHidden();
  await expect(page.locator('#printMeta')).toBeVisible();
  await expect(page.locator('#printMeta')).toContainText('库存');
  await page.emulateMedia({ media: 'screen' });
  await expect(page.locator('#printMeta')).toBeHidden();
});

test('销售角色不能用记一笔直接出入库，库存保持不变', async ({ page }) => {
  await open(page);
  const before = await snapshot(page);
  const product = before.products.find((item: any) => {
    const stock = before.entries
      .filter((entry: any) => entry.spiritId === item.id && entry.warehouse === 'warehouse')
      .reduce((sum: number, entry: any) => sum + entry.bottlesDelta, 0);
    return stock >= 4;
  });
  expect(product).toBeTruthy();

  await page.locator('#roleSelect').selectOption('sales');
  await page.locator('#fabRecord').click();
  await page.locator('#recType [data-rt="out"]').click();
  await page.locator('#recSpirit').selectOption(product.id);
  await page.locator('#recCase').fill('0');
  await page.locator('#recBottle').fill('4');
  await page.locator('#recSubmit').click();
  await expect(page.locator('#toast')).toContainText('销售角色不能直接用记一笔改动库存');

  const after = await snapshot(page);
  expect(after.entries).toHaveLength(before.entries.length);
  expect(after.approvalRequests.length).toBe(before.approvalRequests.length);
});

test('盘点品类下拉显示中文名称而不是 cat-* 代码', async ({ page }) => {
  await open(page);
  await page.locator('[data-view="stocktake"]').first().click();
  const options = page.locator('#stCatSel option');
  await expect(options.nth(1)).toHaveText('白酒');
  await expect(options.nth(4)).toHaveText('啤酒');
  const texts = await options.allTextContents();
  expect(texts.join('')).not.toContain('cat-');
});

test('记一笔拒绝小数件数和瓶数，不静默取整', async ({ page }) => {
  await open(page);
  const before = await snapshot(page);
  const product = before.products.find((item: any) => {
    const stock = before.entries
      .filter((entry: any) => entry.spiritId === item.id && entry.warehouse === 'store')
      .reduce((sum: number, entry: any) => sum + entry.bottlesDelta, 0);
    return stock >= 3;
  });
  expect(product).toBeTruthy();

  await page.locator('#fabRecord').click();
  await page.locator('#recType [data-rt="out"]').click();
  await page.locator('#recSpirit').selectOption(product.id);
  await page.locator('#recCase').fill('0');
  await page.locator('#recBottle').fill('1.5');
  await page.locator('#recSubmit').click();
  await expect(page.locator('#toast')).toContainText('整数');
  await expect(page.locator('#recordSheet')).toHaveClass(/on/);
  expect((await snapshot(page)).entries).toHaveLength(before.entries.length);

  // 负数同样必须被拒绝，不能按绝对值或截断记入
  await page.locator('#recBottle').fill('-1');
  await page.locator('#recSubmit').click();
  await expect(page.locator('#toast')).toContainText('整数');
  expect((await snapshot(page)).entries).toHaveLength(before.entries.length);

  await page.locator('#recBottle').fill('1');
  await page.locator('#recSubmit').click();
  await expect(page.locator('#recordSheet')).not.toHaveClass(/on/);
  expect((await snapshot(page)).entries).toHaveLength(before.entries.length + 1);
});

test('回车键提交记一笔：移动端「前往」等同点确认', async ({ page }) => {
  await open(page);
  const before = await snapshot(page);
  const product = before.products[0];

  await page.locator('#fabRecord').click();
  await page.locator('#recType [data-rt="in"]').click();
  await page.locator('#recSpirit').selectOption(product.id);
  await page.locator('#recCase').fill('0');
  await page.locator('#recBottle').fill('2');
  await page.locator('#recBottle').press('Enter');

  await expect(page.locator('#recordSheet')).not.toHaveClass(/on/);
  expect((await snapshot(page)).entries).toHaveLength(before.entries.length + 1);
});

test('在途入库与在途到货：在途增加、到货转入门店后库存增加', async ({ page }) => {
  await open(page);
  const before = await snapshot(page);
  const product = before.products[0];
  const transitOf = (state: any): number =>
    state.entries
      .filter((entry: any) => entry.spiritId === product.id && entry.warehouse === 'transit')
      .reduce((sum: number, entry: any) => sum + entry.bottlesDelta, 0);
  const storeOf = (state: any): number =>
    state.entries
      .filter((entry: any) => entry.spiritId === product.id && entry.warehouse === 'store')
      .reduce((sum: number, entry: any) => sum + entry.bottlesDelta, 0);

  // 没有在途库存时到货必须被拒绝，且不产生流水
  await page.locator('#fabRecord').click();
  await page.locator('#recType [data-rt="transit-arrive"]').click();
  await page.locator('#recSpirit').selectOption(product.id);
  await page.locator('#recTo').selectOption('store');
  await page.locator('#recCase').fill('0');
  await page.locator('#recBottle').fill('5');
  await expect(page.locator('#recFromWrap')).toBeHidden();
  await page.locator('#recSubmit').click();
  await expect(page.locator('#recordSheet')).toHaveClass(/on/);
  await expect(page.locator('#toast')).toContainText('库存不足');
  expect((await snapshot(page)).entries).toHaveLength(before.entries.length);
  await page.locator('[data-close="recordSheet"]').click();

  // 在途入库：不选仓位，只记在途
  await page.locator('#fabRecord').click();
  await page.locator('#recType [data-rt="transit-in"]').click();
  await page.locator('#recSpirit').selectOption(product.id);
  await page.locator('#recCase').fill('0');
  await page.locator('#recBottle').fill('5');
  await page.locator('#recPrice').fill('100');
  await expect(page.locator('#recWhWrap')).toBeHidden();
  await expect(page.locator('#recSum')).toContainText('在途');
  await page.locator('#recSubmit').click();
  await expect(page.locator('#recordSheet')).not.toHaveClass(/on/);

  const afterIn = await snapshot(page);
  expect(transitOf(afterIn)).toBe(transitOf(before) + 5);
  expect(storeOf(afterIn)).toBe(storeOf(before));

  // 在途到货：转入门店，在途清零、门店 +5
  await page.locator('#fabRecord').click();
  await page.locator('#recType [data-rt="transit-arrive"]').click();
  await page.locator('#recSpirit').selectOption(product.id);
  await page.locator('#recTo').selectOption('store');
  await page.locator('#recCase').fill('0');
  await page.locator('#recBottle').fill('5');
  await page.locator('#recSubmit').click();
  await expect(page.locator('#recordSheet')).not.toHaveClass(/on/);

  const afterArrive = await snapshot(page);
  expect(transitOf(afterArrive)).toBe(transitOf(before));
  expect(storeOf(afterArrive)).toBe(storeOf(before) + 5);
});

test('待交付（已下单未发货）在库存与销售单表单可见', async ({ page }) => {
  await open(page);
  const state = await snapshot(page);
  const pending = state.salesOrders.filter((order: any) => order.status === 'pending');
  expect(pending.length).toBeGreaterThan(0);

  const bpcOf = (spiritId: string): number => {
    const found = state.products.find((item: any) => item.id === spiritId);
    return Number(found?.bottlesPerCase ?? 6);
  };
  const bottlesOf = (order: any): number => Number(order.cases) * bpcOf(order.spiritId) + Number(order.bottles);
  const totalPending = pending.reduce((sum: number, order: any) => sum + bottlesOf(order), 0);

  // 顶部可售公式：订单预留 = 全部待交付瓶数
  const reserved = (await page.locator('#sellableStock .sellable-item').nth(1).textContent()) ?? '';
  expect(Number(reserved.replace(/[^\d]/g, ''))).toBe(totalPending);

  // 该款酒的库存详情显示待交付与可售
  const order = pending.find((item: any) => bottlesOf(item) > 0);
  const product = state.products.find((item: any) => item.id === order.spiritId);
  const expected = pending
    .filter((item: any) => item.spiritId === order.spiritId)
    .reduce((sum: number, item: any) => sum + bottlesOf(item), 0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('#topSearch').fill(product.nameZh);
  await page.locator(`#tableBody tr[data-sp="${order.spiritId}"]`).first().click();
  await expect(page.locator('#panelBody')).toContainText('待交付');
  await expect(page.locator('#panelBody')).toContainText('可售');

  // 新建销售单时显示该款酒的待交付瓶数
  await page.locator('#topSearch').fill('');
  await page.locator('.tab[data-view="sales"]').click();
  await page.locator('#newSoBtn').click();
  await page.locator('#soSpiritInput').selectOption(order.spiritId);
  await expect(page.locator('#soStockHint')).toContainText(`待交付 ${expected} 瓶`);
});

test('导出库存表可选范围与余额为 0 的显示方式', async ({ page }) => {
  await open(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = await snapshot(page);

  await page.locator('#deskTools [data-i18n="exportBtn"]').click();
  await expect(page.locator('#exportMask')).toBeVisible();
  // 默认：全部显示 + 余额为 0 不显示
  await expect(page.locator('#exportHint')).toContainText(`共 ${state.products.length} 款`);
  await expect(page.locator('#exportHint')).toContainText('已排除');
  await expect(page.locator('#exportScopeChips [data-exp-scope="all"]')).toHaveClass(/on/);

  // 切换「余额为 0 显示」后行数增加
  const hiddenRows = Number(((await page.locator('#exportHint').textContent()) ?? '').match(/导出 (\d+) 行/)![1]);
  await page.locator('#exportZeroChips [data-exp-zero="show"]').click();
  await expect(page.locator('#exportHint')).toContainText('会保留');
  const shownRows = Number(((await page.locator('#exportHint').textContent()) ?? '').match(/导出 (\d+) 行/)![1]);
  expect(shownRows).toBeGreaterThan(hiddenRows);

  // 仅当前筛选：范围收窄
  await page.locator('#exportScopeChips [data-exp-scope="filtered"]').click();
  const filteredRows = Number(((await page.locator('#exportHint').textContent()) ?? '').match(/导出 (\d+) 行/)![1]);
  expect(filteredRows).toBeLessThanOrEqual(shownRows);

  // 回到全部显示后导出 CSV
  await page.locator('#exportScopeChips [data-exp-scope="all"]').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#exportConfirm').click()
  ]);
  expect(download.suggestedFilename()).toContain('.csv');
  await expect(page.locator('#exportMask')).toBeHidden();
  await expect(page.locator('#toast')).toContainText('CSV');
});

test('记一笔入库里能新建商品并自动选用', async ({ page }) => {
  await open(page);
  const before = await snapshot(page);

  await page.locator('#fabRecord').click();
  await page.locator('#recType [data-rt="in"]').click();
  // 酒品下拉第一项「＋ 新建商品…」直接打开表单，不用先去找按钮
  await page.locator('#recSpirit').selectOption('__new__');
  await expect(page.locator('#productMask')).toBeVisible();

  // 弹窗里的校验提示必须在弹窗之上可见（此前 toast z-index 低于弹窗，等于没提示）
  const [toastZ, maskZ] = await page.evaluate(() => [
    Number(getComputedStyle(document.querySelector('#toast')!).zIndex),
    Number(getComputedStyle(document.querySelector('#productMask')!).zIndex)
  ]);
  expect(toastZ).toBeGreaterThan(maskZ);
  await page.locator('#productName').fill('测试入库新酒');
  await page.locator('#productSave').click();
  await expect(page.locator('#toast')).toHaveClass(/on/);
  await expect(page.locator('#productMask')).toBeVisible();

  // 补齐参考售价后保存，回到记一笔并自动选中新商品
  await page.locator('#productRefPrice').fill('100');
  await page.locator('#productSave').click();
  await expect(page.locator('#productMask')).toBeHidden();
  const created = await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('chuncang.state.v2')!);
    return state.products.find((item: any) => item.nameZh === '测试入库新酒');
  });
  expect(created).toBeTruthy();
  await expect(page.locator('#recSpirit')).toHaveValue(created.id);

  // 接着录入库，流水记在新商品上
  await page.locator('#recCase').fill('1');
  await page.locator('#recPrice').fill('100');
  await page.locator('#recSubmit').click();
  await expect(page.locator('#recordSheet')).not.toHaveClass(/on/);
  const after = await snapshot(page);
  const added = after.entries.filter((entry: any) => entry.spiritId === created.id);
  expect(added).toHaveLength(1);
  expect(added[0].bottlesDelta).toBe(created.bottlesPerCase);
  expect(after.products).toHaveLength(before.products.length + 1);
});

test('搜索选品弹窗与仓库 chip 都能完成选择', async ({ page }) => {
  await open(page);
  const state = await snapshot(page);

  await page.locator('.tab[data-view="sales"]').click();
  await page.locator('#newSoBtn').click();

  // 不依赖原生下拉：搜索 → 点选商品
  await page.locator('#soSpiritPickBtn').click();
  await expect(page.locator('#pickerMask')).toBeVisible();
  const keyword = String(state.products[7].nameZh).slice(0, 3);
  await page.locator('#pickerSearch').fill(keyword);
  const firstRow = page.locator('#pickerList .picker-row').first();
  const pickId = await firstRow.getAttribute('data-pick');
  expect(pickId).toBeTruthy();
  await firstRow.click();
  await expect(page.locator('#pickerMask')).toBeHidden();
  await expect(page.locator('#soSpiritInput')).toHaveValue(pickId!);
  await expect(page.locator('#soStockHint')).toContainText('账面');

  // 门店/仓库/寄售 用 chip 一点即选
  await page.locator('#soWarehouseChips [data-so-wh="warehouse"]').click();
  await expect(page.locator('#soWarehouseInput')).toHaveValue('warehouse');
  await expect(page.locator('#soWarehouseChips [data-so-wh="warehouse"]')).toHaveClass(/on/);
  await page.locator('#salesOrderCancel').click();

  // 记一笔里同样能搜索选品，首行就是「新建商品」
  await page.locator('#fabRecord').click();
  await page.locator('#recSpiritPickBtn').click();
  await expect(page.locator('#pickerList .picker-row').first()).toContainText('新建商品');
  await page.locator('#pickerList .picker-row').first().click();
  await expect(page.locator('#productMask')).toBeVisible();
  await page.locator('#productClose').click();

  // 再打开选择器点一个真实商品，选中值写回
  await page.locator('#recSpiritPickBtn').click();
  await page.locator('#pickerSearch').fill(keyword);
  const recordRow = page.locator('#pickerList .picker-row').first();
  const recordPick = await recordRow.getAttribute('data-pick');
  await recordRow.click();
  await expect(page.locator('#recSpirit')).toHaveValue(recordPick!);
});

test('盘点留空不再清零，显式填 0 需二次确认', async ({ page }) => {
  await open(page);
  const before = await snapshot(page);
  const storeOf = (state: any, spiritId: string): number =>
    state.entries
      .filter((entry: any) => entry.spiritId === spiritId && entry.warehouse === 'store')
      .reduce((sum: number, entry: any) => sum + entry.bottlesDelta, 0);
  const product = before.products.find((item: any) => storeOf(before, item.id) >= 3);
  expect(product).toBeTruthy();

  await page.locator('#fabRecord').click();
  await page.locator('#recType [data-rt="check"]').click();
  await page.locator('#recSpirit').selectOption(product.id);
  await page.locator('#recWh').selectOption('store');

  // 两个数量都留空：只提示补填，库存与流水都不变
  await page.locator('#recCase').fill('');
  await page.locator('#recBottle').fill('');
  await page.locator('#recSubmit').click();
  await expect(page.locator('#toast')).toContainText('留空不会清零');
  await expect(page.locator('#recordSheet')).toHaveClass(/on/);
  expect((await snapshot(page)).entries).toHaveLength(before.entries.length);
  expect(storeOf(await snapshot(page), product.id)).toBe(storeOf(before, product.id));

  // 明确填 0：先说明清零影响，取消则不写入任何流水
  await page.locator('#recCase').fill('0');
  await page.locator('#recBottle').fill('0');
  await page.locator('#recSubmit').click();
  await expect(page.locator('#confirmMask')).toBeVisible();
  await expect(page.locator('#confirmBody')).toContainText('清零');
  await page.locator('#confirmCancel').click();
  await expect(page.locator('#confirmMask')).toBeHidden();
  await expect(page.locator('#recordSheet')).toHaveClass(/on/);
  expect((await snapshot(page)).entries).toHaveLength(before.entries.length);

  // 确认后写入盘点流水，本仓余额归零
  await page.locator('#recSubmit').click();
  await expect(page.locator('#confirmMask')).toBeVisible();
  await page.locator('#confirmOk').click();
  await expect(page.locator('#recordSheet')).not.toHaveClass(/on/);
  const after = await snapshot(page);
  expect(after.entries).toHaveLength(before.entries.length + 1);
  expect(storeOf(after, product.id)).toBe(0);
});

test('单仓记账分别显示本仓与合计，入库预览只看本仓', async ({ page }) => {
  await open(page);
  const state = await snapshot(page);
  const sumOf = (spiritId: string, warehouses: string[]): number =>
    state.entries
      .filter((entry: any) => entry.spiritId === spiritId && warehouses.includes(entry.warehouse))
      .reduce((acc: number, entry: any) => acc + entry.bottlesDelta, 0);
  // 与评测报告一致：门店 0 瓶，但其他仓位有货
  const product = state.products.find(
    (item: any) => sumOf(item.id, ['store']) === 0
      && sumOf(item.id, ['warehouse', 'consignment', 'transit']) > 0
  );
  expect(product).toBeTruthy();

  await page.locator('#fabRecord').click();
  await page.locator('#recType [data-rt="in"]').click();
  await page.locator('#recSpirit').selectOption(product.id);
  await page.locator('#recWh').selectOption('store');

  // 本仓 0 瓶 + 合计 > 0 瓶必须分别显示，不能只给合计
  await expect(page.locator('#recordStockHint')).toContainText('门店 0 瓶');
  await expect(page.locator('#recordStockHint')).toContainText('合计');
  expect((await page.locator('#recordStockHint').textContent()) ?? '').not.toBe('0 瓶');

  // 入库 1 瓶：预览必须从本仓 0 → 1，而不是从合计数开始
  await page.locator('#recCase').fill('0');
  await page.locator('#recBottle').fill('1');
  await expect(page.locator('#recSum')).toContainText('0 瓶 → 1 瓶');

  // 切换仓位后提示与预览同步刷新
  await page.locator('#recWh').selectOption('warehouse');
  const warehouseNow = sumOf(product.id, ['warehouse']);
  await expect(page.locator('#recordStockHint')).toContainText(`仓库 ${warehouseNow} 瓶`);
  await expect(page.locator('#recordStockHint')).toContainText('合计');
});

test('缺货建议的调拨量不超过来源仓可用量', async ({ page }) => {
  await open(page);
  await page.locator('.tab[data-view="alert"]').click();
  // 缺货预警的建议文案里带「需补」；仓库没有可调库存时不得再建议调拨
  const row = page.locator('.alert-row', { hasText: '需补' }).first();
  await expect(row).toBeVisible();
  const reason = (await row.locator('.alert-row-body').textContent()) ?? '';
  expect(reason).toMatch(/仓库现有 \d+ 瓶/);
  expect(reason).not.toMatch(/建议调拨 \d+ 瓶/);
  expect(reason).toContain('采购补货单');
});

test('销售单点展示行即可搜索选客户与酒品，不依赖原生下拉', async ({ page }) => {
  await open(page);
  const state = await snapshot(page);

  await page.locator('.tab[data-view="sales"]').click();
  await page.locator('#newSoBtn').click();
  await expect(page.locator('#salesOrderMask')).toBeVisible();

  // 客户：展示行 → 搜索 → 选中
  await page.locator('#soCustomerDisplay').click();
  await expect(page.locator('#pickerMask')).toBeVisible();
  await expect(page.locator('#pickerTitle')).toContainText('客户');
  const customer = state.customers.find((item: any) => !item.archived) ?? state.customers[0];
  await page.locator('#pickerSearch').fill(customer.nameZh);
  await page.locator('#pickerList .picker-row').first().click();
  await expect(page.locator('#pickerMask')).toBeHidden();
  await expect(page.locator('#soCustomerInput')).toHaveValue(customer.id);
  await expect(page.locator('#soCustomerDisplay')).toContainText(customer.nameZh);

  // 酒品：展示行 → 搜索 → 选中
  await page.locator('#soSpiritDisplay').click();
  await expect(page.locator('#pickerMask')).toBeVisible();
  await page.locator('#pickerSearch').fill(String(state.products[9].nameZh).slice(0, 3));
  const row = page.locator('#pickerList .picker-row').first();
  const pickId = await row.getAttribute('data-pick');
  await row.click();
  await expect(page.locator('#soSpiritInput')).toHaveValue(pickId!);
  await expect(page.locator('#soSpiritDisplay')).toContainText('▾');
  await expect(page.locator('#soStockHint')).toContainText('可售');
  await page.locator('#salesOrderCancel').click();
});

test('记一笔点展示行即可选品，首行可直接新建商品', async ({ page }) => {
  await open(page);
  const state = await snapshot(page);

  await page.locator('#fabRecord').click();
  await expect(page.locator('#recordSheet')).toHaveClass(/on/);

  await page.locator('#recSpiritDisplay').click();
  await expect(page.locator('#pickerMask')).toBeVisible();
  await expect(page.locator('#pickerList .picker-row').first()).toContainText('新建商品');
  await page.locator('#pickerSearch').fill(String(state.products[3].nameZh).slice(0, 2));
  const row = page.locator('#pickerList .picker-row').first();
  const pickId = await row.getAttribute('data-pick');
  await row.click();
  await expect(page.locator('#recSpirit')).toHaveValue(pickId!);
  await expect(page.locator('#recSpiritDisplay .pick-text')).not.toHaveText('');

  // 展示行 → 首行「＋ 新建商品…」直接进入新建表单
  await page.locator('#recSpiritDisplay').click();
  await page.locator('#pickerList .picker-row').first().click();
  await expect(page.locator('#productMask')).toBeVisible();
  await page.locator('#productClose').click();
});
