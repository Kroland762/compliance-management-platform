import { expect, test } from '@playwright/test';

test('risk navigation, scoped dashboard, register drill-down and legacy bookmarks', async ({ page }, testInfo) => {
  const slug = process.env.E2E_MUTATION_TENANT_SLUG;
  test.skip(!slug, 'Requires an isolated tenant');
  async function checkDownload(name: string, filename: string, filter: string) {
    const file = page.waitForEvent('download');
    const result = page.waitForResponse(r => r.url().includes('/api/export/risks?'));
    await page.getByRole('button', { name }).click();
    expect((await result).status()).toBe(200);
    expect((await result).url()).toContain(filter);
    expect((await file).suggestedFilename()).toBe(filename);
    expect(await (await file).failure()).toBeNull();
  }
  const errors: string[] = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/login');
  await page.getByPlaceholder('用户名').fill(process.env.E2E_ADMIN_USERNAME || 'admin');
  await page.getByPlaceholder('密码').fill(process.env.E2E_ADMIN_PASSWORD || 'Admin1234');
  await page.getByPlaceholder('验证码').fill('0000');
  await page.locator('button[type="submit"]').click();
  await page.getByRole('row').filter({ hasText: `(${slug})` }).getByRole('button', { name: '查看用户' }).click();
  await expect(page).toHaveURL(/\/users$/);
  const response = page.waitForResponse(r => r.url().endsWith('/api/risks/summary'));
  await page.getByRole('button', { name: '风险管理' }).click();
  const summary = await response;
  expect(summary.status()).toBe(200);
  const data = (await summary.json()).data;
  expect(data.trend).toHaveLength(6);
  await expect(page.getByRole('heading', { name: '风险驾驶舱' })).toBeVisible();
  await checkDownload('导出管理摘要', '风险管理摘要.xlsx', 'report=management');
  await page.getByRole("menuitem",{ name:/风险识别/ }).click();
  await expect(page.getByRole("heading",{name:"风险识别"})).toBeVisible();
  for(const name of ["账户审计问题","产品合规档案","评估不符合项"]){
    const response=page.waitForResponse(r=>r.url().includes("/api/risks/identification?"));
    await page.getByRole("tab",{ name,exact:true }).click();
    expect((await response).ok()).toBeTruthy();
    await expect(page.getByText("来源记录",{exact:true}).first()).toBeVisible();
  }
  await page.getByRole("menuitem",{ name:/风险驾驶舱/ }).click();
  const link = page.getByRole('link', { name: /风险总数/ });
  await expect(link).toContainText(String(data.counts.total));
  await expect(page.getByText('登录成功', { exact: true })).toHaveCount(0);
  for (const name of ['风险驾驶舱', '风险台账', '新增风险', '整改行动', '我的风险待办']) {
    await expect(page.getByRole('menuitem').filter({ hasText: name })).toBeVisible();
  }
  await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))));
  await page.screenshot({ path: testInfo.outputPath('risk-dashboard.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.app-body .ant-layout-sider')).toHaveCSS('width', '80px');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await expect(page.locator('.ant-menu-inline-collapsed')).toBeVisible();
  await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))));
  await page.screenshot({ path: testInfo.outputPath('risk-mobile.png'), fullPage: true });
  await page.getByRole('button', { name:'打开全部菜单' }).click();
  const drawer = page.getByRole('dialog');
  for (const entry of ['风险台账','整改行动','角色管理','产品档案待复核']) {
    await expect(drawer.getByRole('button', {name:entry})).toBeVisible();
  }
  await drawer.getByRole('button',{name:'风险台账'}).click();
  await expect(page).toHaveURL(/risk-management\/risks$/);
  await page.goBack();
  await page.setViewportSize({ width: 1440, height: 920 });
  const list = page.waitForResponse(r => r.url().includes('/api/risks?'));
  await link.click();
  expect((await (await list).json()).data.pagination.total).toBe(data.counts.total);
  await expect(page).toHaveURL(/risk-management\/risks\?metric=active/);
  await checkDownload('导出台账', '风险台账.xlsx', 'metric=active');
  await page.getByRole('menuitem', { name: /我的风险待办/ }).click();
  await expect(page.getByRole('tab', { name: /待确认风险/ })).toBeVisible();
  await expect(page.getByRole('tab', { name: /待填写/ })).toHaveCount(0);
  await page.goto('/governance?tab=remediation&page=2&pageSize=20');
  await expect(page).toHaveURL(/risk-management\/actions\?tab=remediation&page=2&pageSize=20/);
  await expect(page.getByRole('heading', { name: '整改行动' })).toBeVisible();
  await page.goto('/risks?riskLevel=high');
  await expect(page).toHaveURL(/risk-management\/risks\?riskLevel=high/);
  await page.goto('/remediation-actions?overdue=true');
  await expect(page).toHaveURL(/risk-management\/actions\?overdue=true/);
  expect(errors).toEqual([]);
});
