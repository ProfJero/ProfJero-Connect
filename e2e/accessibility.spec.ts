import { test, expect, adminLogin, customerSignup, axeViolations, ADMIN_URL, CUSTOMER_URL } from './fixtures';

test.describe('accessibility (axe, WCAG 2.1 A/AA)', () => {
  test('admin screens', async ({ page }) => {
    test.setTimeout(180_000);
    const found: string[] = [];
    await page.goto(`${ADMIN_URL}/login`);
    found.push(...await axeViolations(page, 'admin /login'));
    await adminLogin(page);
    for (const path of ['/dashboard', '/projects', '/sender-ids', '/pricing', '/sms-logs', '/wallets', '/payments', '/providers', '/providers/data', '/providers/checkers', '/providers/airtime', '/providers/data/providers?tab=prices', '/providers/data/providers?tab=refunds', '/providers/data/providers?tab=smart', '/reports', '/reports/annual',
      '/settings?tab=general', '/settings?tab=notifications', '/settings?tab=security', '/settings?tab=team', '/settings?tab=audit', '/settings?tab=system', '/settings?tab=profile', '/monitoring']) {
      await page.goto(`${ADMIN_URL}${path}`);
      await page.waitForLoadState('networkidle');
      found.push(...await axeViolations(page, `admin ${path}`));
    }
    await page.getByRole('button', { name: /^Alerts/ }).click();
    found.push(...await axeViolations(page, 'admin alerts panel'));
    expect(found, found.join('\n')).toEqual([]);
  });

  test('customer screens', async ({ page }) => {
    test.setTimeout(180_000);
    const found: string[] = [];
    for (const path of ['/login', '/signup', '/forgot-password', '/developers', '/data', '/data/track', '/about', '/check-number']) {
      await page.goto(`${CUSTOMER_URL}${path}`);
      found.push(...await axeViolations(page, `customer ${path}`));
    }
    await customerSignup(page, 'A11y Org');
    for (const path of ['/dashboard', '/messaging/sms', '/messaging/history', '/messaging/sender-ids', '/messaging/sender-ids/request',
      '/contacts', '/contacts/groups', '/wallet', '/wallet/add-funds', '/transactions', '/api', '/notifications', '/settings', '/settings?tab=organisation', '/settings?tab=security', '/messaging/campaigns', '/services', '/services/data', '/services/data/orders', '/services/airtime', '/transactions?tab=data']) {
      await page.goto(`${CUSTOMER_URL}${path}`);
      await page.waitForLoadState('networkidle');
      found.push(...await axeViolations(page, `customer ${path}`));
    }
    expect(found, found.join('\n')).toEqual([]);
  });
});
