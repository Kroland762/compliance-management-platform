import { test, expect } from '@playwright/test';

test('workspace shortcuts, product review and tenant-specific editing', async ({ page }) => {
  const slug = process.env.E2E_MUTATION_TENANT_SLUG;
  test.skip(!slug, 'Only run on an isolated test tenant');
  await page.goto('/login');
  await page.getByPlaceholder('用户名').fill(process.env.E2E_ADMIN_USERNAME || 'admin');
  await page.getByPlaceholder('密码').fill(process.env.E2E_ADMIN_PASSWORD || 'Admin1234');
  await page.getByPlaceholder('验证码').fill('0000');
  await page.locator('button[type="submit"]').click();
  await page.getByRole('row').filter({hasText:'('+slug+')'}).getByRole('button',{name:'查看用户'}).click();
  await expect(page.getByText('登录成功')).toHaveCount(0);
  const tenant = await page.getByText(/^当前租户 · /).innerText();
  for (const [path, action] of [['/users','新建本地成员'], ['/roles','新建角色']]) {
    await page.goto(path);
    await page.getByRole('button',{name:action}).click();
    await expect(page.getByRole('dialog')).toContainText(tenant);
    await page.getByRole('dialog').getByRole('button',{name:'Close'}).click();
    await expect(page.getByRole('dialog')).toBeHidden();
  }
  await page.getByRole('button',{name:'工作台',exact:true}).click();
  await page.getByRole('button',{name:/待填写/}).click();
  await expect(page.getByRole('tab',{name:/待填写/})).toHaveAttribute('aria-selected','true');
  await page.getByRole('tab',{name:'产品档案待复核'}).click();
  await expect(page.getByRole('columnheader',{name:'产品版本'})).toBeVisible();
  if (process.env.UAT_DEMO === 'true') {
    const dossier = page.getByRole('row').filter({hasText:'PilotDemo'});
    await expect(dossier).toContainText('1.8');
    await dossier.getByRole('button',{name:'进入复核'}).click();
    await expect(page.getByText(/1.8 · R1/).first()).toBeVisible();
    await page.goto('/risk-management/identification?source=problem&q=PilotDemo');
    await page.getByRole('row').filter({hasText:'PilotDemo'}).getByText('登记风险').click();
    await page.getByRole('button',{name:/取\s*消/}).click();
    await expect(page).toHaveURL(/identification.*q=PilotDemo/);
    await page.goto('/account-audit/problems?search=PilotDemo&severity=HIGH');
    await page.getByRole('row').filter({hasText:'PilotDemo'}).getByRole('button').first().click();
    await page.getByRole('button',{name:'登记风险'}).first().click();
    await expect(page.getByRole('heading',{name:'新增独立风险'})).toBeVisible();
    await page.getByRole('button',{name:/取\s*消/}).click();
    await expect(page.getByPlaceholder('搜索账户或描述')).toHaveValue('PilotDemo');
    await expect(page).toHaveURL(/severity=HIGH/);
  }
  await page.getByRole('button',{name:'产品合规',exact:true}).click();
  await page.getByRole('menuitem',{name:/产品类型与问卷配置/}).click();
  await expect(page.getByRole('tab',{name:'产品类型与规则'})).toBeVisible();
  await page.goto('/users');
  await expect(page.getByPlaceholder('搜索成员姓名')).toBeVisible();
  await page.locator('.app-topbar-actions .ant-select').first().click();
  await page.locator('.ant-select-item-option').filter({hasText:'平台管理'}).click();
  await expect(page).toHaveURL(/\/tenants$/);
  await expect(page.getByPlaceholder('搜索成员姓名')).toHaveCount(0);
});
