import { createECDH, randomBytes } from 'node:crypto';
import { test, expect, adminLogin, adminApi, adminNavLink, customerSignup, API, ADMIN_URL, CUSTOMER_URL, VIEWER, axeViolations } from './fixtures';

const NAV = ['Dashboard', 'Projects / Clients', 'Sender IDs', 'Pricing', 'SMS Logs', 'Wallets & Units', 'Payments', 'Providers', 'Data Bundles', 'Data Orders', 'Reports', 'Monitoring', 'Settings'];

test.describe('admin dashboard', () => {
  test('the bell and dashboard stop refreshing when idle 10 minutes or hidden, and refresh once on return', async ({ page }) => {
    await page.clock.install();
    await adminLogin(page);
    await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
    await page.waitForLoadState('networkidle');
    const hits: string[] = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (u.pathname === '/admin/alerts' || u.pathname === '/admin/dashboard/overview') hits.push(u.pathname);
    });
    // Active: the bell refreshes every 2 minutes.
    await page.mouse.move(10, 10);
    await page.clock.runFor(2 * 60_000 + 1000);
    await expect.poll(() => hits.filter((h) => h === '/admin/alerts').length).toBeGreaterThan(0);
    // No input for 10 minutes: refreshes stop.
    await page.clock.runFor(10 * 60_000);
    await page.waitForLoadState('networkidle');
    hits.length = 0;
    await page.clock.runFor(20 * 60_000);
    await page.waitForLoadState('networkidle');
    expect(hits, 'nothing refreshes while idle').toEqual([]);
    // Back: one refresh of the bell and the dashboard.
    await page.mouse.move(200, 200);
    await expect.poll(() => hits.includes('/admin/alerts') && hits.includes('/admin/dashboard/overview')).toBe(true);
    await page.waitForLoadState('networkidle');
    expect(hits.filter((h) => h === '/admin/alerts').length, 'once, not repeatedly').toBe(1);
  });

  test('every nav page loads without errors', async ({ page }) => {
    await adminLogin(page);
    for (const label of NAV) {
      await (await adminNavLink(page, label)).click();
      // Exactly one page title per screen (screen-reader landmark).
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await page.waitForLoadState('networkidle');
    }
  });

  test('dashboard covers every service: date range, sales/profit/orders/success per service, needs action, provider wallets, recent activity; SMS details in their own section', async ({ page }) => {
    await adminLogin(page);
    await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
    const range = page.getByRole('group', { name: 'Date range' });
    // A fresh start each year: the dashboard opens on this year.
    await expect(range.getByRole('button', { name: 'This year' })).toHaveAttribute('aria-pressed', 'true');
    await expect(range.getByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'false');
    const services = page.getByRole('region', { name: 'All services' });
    for (const name of ['Bulk SMS', 'Data bundles', 'Results checkers', 'Airtime']) await expect(services.getByRole('heading', { name, level: 3 })).toBeVisible();
    await expect(services.getByText('Sales, all services')).toBeVisible();
    await expect(services.getByText('Profit, all services')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Needs action' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Orders on hold/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Provider wallets' })).toBeVisible();
    await expect(page.getByRole('link', { name: /iDataGH \(checkers\)/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Recent activity' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Sales by service' })).toBeVisible();
    await page.getByRole('button', { name: 'Show as table' }).click();
    await expect(page.getByRole('columnheader', { name: 'Data bundles' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Month' })).toBeVisible();
    // Switching the range reloads the figures for that period.
    const reply = page.waitForResponse((r) => r.url().includes('/admin/dashboard/overview?range=30') && r.ok());
    await range.getByRole('button', { name: '30 days' }).click();
    await reply;
    await expect(range.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true');
    // The existing SMS figures live in their own section.
    await expect(page.getByRole('heading', { name: 'SMS', level: 2 })).toBeVisible();
    await expect(page.getByRole('region', { name: 'SMS metrics' })).toBeVisible();
    expect(await axeViolations(page)).toEqual([]);
  });

  test('notification bell: mark one read / unread, mark all read, alerts page; the count updates at once', async ({ page }) => {
    await adminLogin(page);
    const bell = page.getByRole('button', { name: /^Alerts/ });
    await expect(bell).toHaveAccessibleName(/Alerts \(\d+ new\)/);
    const count = async () => Number((await bell.getAttribute('aria-label'))?.match(/\((\d+) new\)/)?.[1] ?? 0);
    const before = await count();
    await bell.click();
    const panel = page.getByRole('dialog', { name: 'Alerts' });
    await expect(panel.getByText(/Sender ID request/)).toBeVisible();
    // Opening alone doesn't mark anything read.
    expect(await count()).toBe(before);
    await panel.getByRole('button', { name: /^Mark as read: .*Sender ID request/ }).click();
    await expect.poll(count).toBe(before - 1);
    await panel.getByRole('button', { name: /^Mark as unread: .*Sender ID request/ }).click();
    await expect.poll(count).toBe(before);
    await panel.getByRole('button', { name: 'Mark all as read' }).click();
    await expect(bell).toHaveAccessibleName(/^Alerts( \(\d+ critical\))?$/);
    await panel.getByRole('button', { name: /^Sender ID request|\d+ Sender ID request/ }).first().click();
    await expect(page).toHaveURL(/\/sender-ids/);
    // Read state is remembered by the server, not just this tab.
    await page.reload();
    await expect(page.getByRole('button', { name: /^Alerts/ })).toHaveAccessibleName(/^Alerts( \(\d+ critical\))?$/);
    // The Alerts page lists them too, with the same controls.
    await page.goto(`${ADMIN_URL}/alerts`);
    await expect(page.getByRole('heading', { name: 'Alerts', level: 1 })).toBeVisible();
    await page.getByRole('main').getByRole('button', { name: /^Mark as unread: .*Sender ID request/ }).click();
    await expect(page.getByRole('button', { name: /^Alerts/ })).toHaveAccessibleName(/Alerts \(1 new\)/);
    await page.getByRole('group', { name: 'Filter alerts' }).getByRole('button', { name: /^Unread/ }).click();
    await expect(page.getByRole('main').getByText(/Sender ID request/)).toBeVisible();
  });

  test('sidebar SMS balance links to the provider and quick actions open dialogs', async ({ page }) => {
    await adminLogin(page);
    const balance = page.getByRole('link', { name: /SMS Provider Balance/ });
    await expect(balance).toHaveAttribute('href', /\/providers\/sms_gw_01/);
    await balance.click();
    await expect(page).toHaveURL(/\/providers\/sms_gw_01/);
    await page.getByRole('link', { name: /Add Project/ }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page).toHaveURL(/\/projects/);
    await page.keyboard.press('Escape');
    await page.getByRole('link', { name: /Create Payment Link/ }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  test('settings save, persist, and take effect in the customer app', async ({ page, context }) => {
    await adminLogin(page);
    await page.goto(`${ADMIN_URL}/settings?tab=general`);
    await page.fill('#g-email', 'help@profjero.example');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText(/saved/i)).toBeVisible();
    await page.reload();
    await expect(page.locator('#g-email')).toHaveValue('help@profjero.example');

    // SMS review time + Security: close sign-ups.
    await page.getByRole('button', { name: 'SMS', exact: true }).click();
    await page.fill('#s-sla', 'about 2 hours');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText(/saved/i)).toBeVisible();

    // A new customer sees the support email and review time.
    const customer = await context.newPage();
    await customerSignup(customer, 'Settings Check Ltd');
    await expect(customer.getByText('help@profjero.example')).toBeVisible();
    await customer.goto(`${CUSTOMER_URL}/messaging/sender-ids/request`);
    await expect(customer.getByText(/about 2 hours/).first()).toBeVisible();

    await page.getByRole('button', { name: 'Security', exact: true }).click();
    await page.getByRole('switch', { name: /sign-ups open/i }).click();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText(/saved/i)).toBeVisible();
    const visitor = await context.browser()!.newPage();
    await visitor.goto(`${CUSTOMER_URL}/signup`);
    await expect(visitor.getByText(/New sign-ups are paused/)).toBeVisible();
    await expect(visitor.getByRole('button', { name: /create account|sign up/i })).toBeDisabled();
    await visitor.close();
    // Re-open sign-ups for the other tests.
    await adminApi('PUT', '/admin/settings/security', { customerSignupsEnabled: true, customerSendsPerMinute: 30, customerRequestsPerMinute: 300 });
  });

  test('audit log records the settings change', async ({ page }) => {
    await adminLogin(page);
    await page.goto(`${ADMIN_URL}/settings?tab=audit`);
    await expect(page.getByText(/Updated settings/i).first()).toBeVisible();
  });

  test('tables: rows per page is remembered and later pages load on demand', async ({ page }) => {
    test.setTimeout(120_000);
    // 35 audit entries, more than the first batch of 30 the audit log loads.
    for (let i = 0; i < 35; i++) {
      await adminApi('PUT', '/admin/settings/security', { customerSignupsEnabled: true, customerSendsPerMinute: 30, customerRequestsPerMinute: 300 + (i % 2) });
    }
    await adminApi('PUT', '/admin/settings/security', { customerSignupsEnabled: true, customerSendsPerMinute: 30, customerRequestsPerMinute: 300 });
    await adminLogin(page);
    const batches: string[] = [];
    page.on('request', (r) => { if (r.url().includes('/admin/audit-logs')) batches.push(r.url()); });
    await page.goto(`${ADMIN_URL}/settings?tab=audit`);
    const nav = page.getByRole('navigation', { name: /Pages of entries/ });
    await expect(nav).toBeVisible();
    await nav.getByLabel('Rows per page').selectOption('10');
    await expect(nav.getByText(/Showing 1–10 of 30\+ entries/)).toBeVisible();
    expect(batches.filter((u) => u.includes('before=')).length).toBe(0);
    // Pages 1–3 fit the first batch; page 4 needs rows 31–40, so the next batch is fetched then.
    await nav.getByRole('button', { name: 'Next page' }).click();
    await nav.getByRole('button', { name: 'Next page' }).click();
    await expect(nav.getByText(/Showing 21–30/)).toBeVisible();
    expect(batches.filter((u) => u.includes('before=')).length).toBe(0);
    await nav.getByRole('button', { name: 'Next page' }).click();
    await expect(nav.getByText(/Showing 31–40/)).toBeVisible();
    expect(batches.filter((u) => u.includes('before=')).length).toBe(1);
    await expect(nav.getByRole('button', { name: 'Page 4' })).toHaveAttribute('aria-current', 'page');
    // The choice is remembered for this table.
    await page.reload();
    await expect(page.getByRole('navigation', { name: /Pages of entries/ }).getByLabel('Rows per page')).toHaveValue('10');
    await page.evaluate(() => localStorage.removeItem('pj.rows.admin.audit'));
  });

  test('team: invite an admin and get a setup link', async ({ page }) => {
    await adminLogin(page);
    await page.goto(`${ADMIN_URL}/settings?tab=team`);
    await page.getByRole('button', { name: 'Invite admin' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Email').fill(`ops${Date.now()}@ops.example`);
    await dialog.getByLabel('Name').fill('New Operator');
    await dialog.getByLabel('Role').selectOption('support');
    await dialog.getByRole('button', { name: 'Send invite' }).click();
    await expect(page.getByRole('dialog', { name: 'Password setup link' })).toBeVisible();
    await expect(page.getByRole('dialog').locator('code')).toContainText('https://');
  });

  test('system tab shows configuration and job health', async ({ page }) => {
    await adminLogin(page);
    await page.goto(`${ADMIN_URL}/settings?tab=system`);
    await expect(page.getByText('Delivery receipts webhook')).toBeVisible();
    await expect(page.getByText(/reconciliation/i).first()).toBeVisible();
  });

  test('a viewer sees settings read-only and no team controls', async ({ page }) => {
    await adminLogin(page, VIEWER);
    await page.goto(`${ADMIN_URL}/settings?tab=general`);
    await expect(page.locator('#g-name')).toBeDisabled();
    await page.goto(`${ADMIN_URL}/settings?tab=team`);
    await expect(page.getByRole('button', { name: 'Invite admin' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Audit Log' })).toHaveCount(0);
  });

  test('profile menu: edit my name, change password, sign out', async ({ page }) => {
    await adminLogin(page);
    const menu = () => page.getByRole('button', { name: /Root Admin|Ops Lead|account menu|profile/i }).first();
    await menu().click();
    await page.getByRole('menuitem', { name: /profile/i }).click();
    await expect(page).toHaveURL(/tab=profile/);

    await page.fill('#me-name', 'Ops Lead');
    await page.getByRole('button', { name: 'Save name' }).click();
    // The topbar picks up the new name without a reload.
    await expect(page.getByRole('banner').getByText('Ops Lead')).toBeVisible();

    await page.fill('#pw-cur', 'correct horse battery');
    await page.fill('#pw-new', 'a-much-longer-passphrase');
    await page.fill('#pw-conf', 'a-much-longer-passphrase');
    await page.getByRole('button', { name: /change password|update password/i }).click();
    await expect(page.getByText(/password (changed|updated)/i)).toBeVisible();

    await adminApi('PATCH', '/admin/me', { displayName: 'Root Admin' });
    await menu().click();
    await page.getByRole('menuitem', { name: /sign out/i }).click();
    await expect(page).toHaveURL(/\/login/);
  });

  test('monitoring shows live health, traffic and security events', async ({ page }) => {
    // Some traffic, including a blocked request.
    await fetch(`${API}/v1/balance`, { headers: { Authorization: 'Bearer pk_live_000000000000000000_bad' } });
    await adminLogin(page);
    await (await adminNavLink(page, 'Monitoring')).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Monitoring' })).toBeVisible();
    await expect(page.getByText('Requests', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Server error rate')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'System health' })).toBeVisible();
    await page.getByRole('tab', { name: /Security events/ }).click();
    await expect(page.getByText('Invalid API keys').first()).toBeVisible();
    await page.getByRole('button', { name: '24 hours' }).click();
    await expect(page.getByRole('button', { name: '24 hours' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('monitoring is hidden from viewers', async ({ page }) => {
    await adminLogin(page, VIEWER);
    await expect(await adminNavLink(page, 'Monitoring')).toHaveCount(0);
  });

  test('the real logo and favicon are used', async ({ page }) => {
    await page.goto(`${ADMIN_URL}/login`);
    await expect(page.locator('img[src="/logo-tile.webp"]').first()).toBeVisible();
    await expect(page.locator('link[rel="icon"][href="/favicon.ico"]')).toHaveCount(1);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  });

  test('reports: separate SMS and data bundle reports, plus the overall profit', async ({ page }) => {
    await adminLogin(page);
    await page.goto(`${ADMIN_URL}/reports`);
    await expect(page.getByRole('heading', { level: 1, name: 'Reports' })).toBeVisible();
    await expect(page.getByText('Total profit (all services)')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Whole platform' })).toBeVisible();
    await page.getByRole('tab', { name: 'SMS' }).click();
    await expect(page.getByRole('heading', { name: 'How SMS profit is worked out' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'How data profit is worked out' })).toHaveCount(0);
    await page.getByRole('tab', { name: 'Data bundles' }).click();
    await expect(page.getByRole('heading', { name: 'How data profit is worked out' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'How SMS profit is worked out' })).toHaveCount(0);
  });

  test('reports open on this year, with a year picker; the annual report shows every month and exports to Excel and PDF', async ({ page }) => {
    const y = new Date().getUTCFullYear();
    await adminLogin(page);
    const yearly = page.waitForResponse((r) => r.url().includes(`/admin/reports/profit?year=${y}`) && r.ok());
    await page.goto(`${ADMIN_URL}/reports`);
    await yearly;
    await expect(page.getByRole('group', { name: 'Period' }).getByRole('button', { name: 'This year' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText(`1 Jan – `)).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Year' })).toHaveValue(String(y));
    // The day ranges are still there.
    const days = page.waitForResponse((r) => r.url().includes('/admin/reports/profit?days=30') && r.ok());
    await page.getByRole('group', { name: 'Period' }).getByRole('button', { name: '30D' }).click();
    await days;
    // Annual report.
    await page.getByRole('link', { name: 'Annual report' }).click();
    await expect(page.getByRole('heading', { level: 1, name: `Annual report ${y}` })).toBeVisible();
    const table = page.getByRole('table', { name: /each month of/ });
    await expect(table.getByRole('rowheader', { name: /^January/ })).toBeVisible();
    await expect(table.getByRole('rowheader', { name: /^December/ })).toBeVisible();
    await expect(table.getByRole('rowheader', { name: 'Total' })).toBeVisible();
    for (const name of ['Bulk SMS', 'Data bundles', 'Results checkers', 'Airtime']) await expect(page.getByRole('heading', { name, level: 3 })).toBeVisible();
    await expect(page.getByText('Best month', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Top customers' })).toBeVisible();
    // Excel (CSV): every month, the year's total and the top customers; no PINs or phone numbers.
    const dl = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Excel (CSV)' }).click();
    const file = await dl;
    expect(file.suggestedFilename()).toBe(`profjero-connect-annual-report-${y}.csv`);
    const text = (await (await import('node:fs/promises')).readFile((await file.path())!, 'utf8'));
    expect(text.charCodeAt(0)).toBe(0xfeff);
    for (const m of ['January', 'June', 'December', `Total ${y}`, 'Top customers', 'Data replaced manually']) expect(text).toContain(m);
    expect(text).not.toMatch(/(?<![0-9])0\d{9}(?![0-9])/);
    // PDF: the browser's print dialog ("Save as PDF"), with the navigation left out.
    await page.evaluate(() => { (window as unknown as { __printed: number }).__printed = 0; window.print = () => { (window as unknown as { __printed: number }).__printed++; }; });
    await page.getByRole('button', { name: 'PDF' }).click();
    expect(await page.evaluate(() => (window as unknown as { __printed: number }).__printed)).toBe(1);
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('aside')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Excel (CSV)' })).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: `Annual report ${y}` })).toBeVisible();
    await page.emulateMedia({ media: 'screen' });
    expect(await axeViolations(page)).toEqual([]);
  });

  test('the annual report is for money roles only', async ({ page }) => {
    await adminLogin(page, VIEWER);
    await page.goto(`${ADMIN_URL}/reports/annual`);
    await expect(page.getByText('The annual report is available to super admins, admins and finance.')).toBeVisible();
  });

  test('a project page shows real metrics, not "coming soon"', async ({ page }) => {
    await adminLogin(page);
    const list = (await adminApi('GET', '/admin/projects')) as { projects: Array<{ id: string }> };
    expect(list.projects.length).toBeGreaterThan(0);
    await page.goto(`${ADMIN_URL}/projects/${list.projects[0].id}`);
    await expect(page.getByRole('heading', { name: 'Activity & money' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Limits in force' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Wallet transactions' })).toBeVisible();
    await expect(page.getByText(/coming soon/i)).toHaveCount(0);
  });

  test('announcements: preview, publish, see it live in the admin site, edit, end; viewers can only look', async ({ page }) => {
    await adminLogin(page);
    await page.goto(`${ADMIN_URL}/announcements`);
    await expect(page.getByRole('heading', { name: 'Announcements', level: 1 })).toBeVisible();
    const form = page.getByRole('form', { name: 'New announcement' });
    await form.getByRole('button', { name: 'Banner' }).click();
    await form.getByLabel('Title').fill('Admin team: new reports');
    await form.getByLabel(/^Message/).fill('The annual report is under Insights.');
    await form.getByLabel('Button text (optional)').fill('Open reports');
    await form.getByLabel('Button link').fill('/reports');
    await expect(form.getByLabel(/^Close button text/)).toHaveAttribute('placeholder', 'Got it');
    await form.getByLabel(/^Close button text/).fill('OK');
    await form.getByRole('button', { name: 'Warning' }).click();
    await form.getByLabel('Customer site').uncheck();
    await form.getByLabel('Admin site').check();
    const preview = page.getByRole('region', { name: 'Preview' });
    await expect(preview).toContainText('Admin team: new reports');
    await expect(preview).toContainText('Open reports');
    expect((await axeViolations(page, 'announcements page')).join('\n')).toBe('');
    await form.getByRole('button', { name: 'Publish' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Published' })).toBeVisible();
    const row = page.getByRole('listitem').filter({ hasText: 'Admin team: new reports' });
    await expect(row.getByText('Live', { exact: true })).toBeVisible();

    // It shows in the admin site on the next load.
    await page.goto(`${ADMIN_URL}/dashboard`);
    const bar = page.getByRole('region', { name: 'Announcement: Admin team: new reports' });
    await expect(bar).toBeVisible();
    await expect(bar.getByRole('link', { name: 'Open reports' })).toHaveAttribute('href', '/reports');
    await expect(bar.getByRole('button', { name: 'OK', exact: true })).toBeVisible();

    // Edit, then end it.
    await page.goto(`${ADMIN_URL}/announcements`);
    await page.getByRole('listitem').filter({ hasText: 'Admin team: new reports' }).getByRole('button', { name: 'Edit' }).click();
    const editForm = page.getByRole('form', { name: 'Edit announcement' });
    await editForm.getByLabel('Title').fill('Admin team: reports moved');
    await editForm.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('listitem').filter({ hasText: 'Admin team: reports moved' }).getByRole('button', { name: 'End now' }).click();
    await expect(page.getByRole('listitem').filter({ hasText: 'Admin team: reports moved' }).getByText('Ended', { exact: true })).toBeVisible();

    // A bad link is explained, not saved.
    await page.getByRole('form', { name: 'New announcement' }).getByLabel('Title').fill('Bad link');
    await page.getByRole('form', { name: 'New announcement' }).getByLabel('Button text (optional)').fill('Go');
    await page.getByRole('form', { name: 'New announcement' }).getByLabel('Button link').fill('javascript:alert(1)');
    await page.getByRole('form', { name: 'New announcement' }).getByRole('button', { name: 'Publish' }).click();
    await expect(page.getByRole('alert')).toContainText(/link on this site/);
  });

  test('announcements: a viewer sees the list but cannot publish', async ({ page }) => {
    await adminLogin(page, VIEWER);
    await page.goto(`${ADMIN_URL}/announcements`);
    await expect(page.getByText('Only super admins and admins can create or change announcements.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Publish' })).toHaveCount(0);
  });

  test("SMS logs: settle a send whose results were lost from Arkesel's CSV export, with a preview first", async ({ page }) => {
    const batchId = await (await fetch(`${API}/__test/stuck-sms`)).text();
    await adminLogin(page);
    // A direct link opens the send, at any age.
    await page.goto(`${ADMIN_URL}/sms-logs?batch=${batchId}`);
    const inspector = page.locator('[data-purpose="details-drawer"]');
    await expect(inspector.getByRole('heading', { name: '4 messages with no result from Arkesel' })).toBeVisible();
    // And the "no result yet" list at the top opens it too.
    await page.goto(`${ADMIN_URL}/sms-logs`);
    const settleList = page.getByRole('region', { name: /messages with no result yet/ });
    await settleList.getByRole('button', { name: new RegExp(batchId) }).click();
    await expect(page).toHaveURL(new RegExp(`batch=${batchId}`));
    await expect(inspector.getByRole('heading', { name: '4 messages with no result from Arkesel' })).toBeVisible();
    const csv = ['Recipient,Sender,Message,Status,Date', '0241110001,BOATENGRX,"Hello Ama, your prescription is ready.",Delivered,2026-12-25 07:01', '233241110002,BOATENGRX,"Hello Kojo, your prescription is ready.",Failed,2026-12-25 07:01', '0209999999,OTHER,"Not ours",Delivered,2026-12-25 07:02'].join('\n');
    await inspector.locator('input[type=file]').setInputFiles({ name: 'arkesel.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await expect(inspector.getByRole('status').first()).toContainText('1 charged');
    await expect(inspector.getByRole('status').first()).toContainText('1 not delivered');
    await expect(inspector.getByRole('status').first()).toContainText('2 never sent');
    await expect(inspector.getByRole('status').first()).toContainText('1 row in the file belongs to other sends');
    expect((await axeViolations(page, 'settle panel')).join('\n')).toBe('');
    // Nothing moved yet.
    const before = (await adminApi('GET', `/admin/sms/batches/${batchId}`)) as { batch: { unknownCount: number } };
    expect(before.batch.unknownCount).toBe(4);
    await inspector.getByRole('button', { name: 'Settle 4 messages' }).click();
    await expect(inspector.getByText(/Settled: 1 charged, 3 returned/)).toBeVisible();
    const after = (await adminApi('GET', `/admin/sms/batches/${batchId}`)) as { batch: { unknownCount: number; settlement: { notSent: number } } };
    expect(after.batch.unknownCount).toBe(0);
    expect(after.batch.settlement.notSent).toBe(2);
    await expect(inspector.getByRole('heading', { name: '2 messages were never sent' })).toBeVisible();
    await inspector.getByRole('button', { name: 'Show what would be resent' }).click();
    const toResend = inspector.getByRole('listitem');
    await expect(toResend).toHaveCount(2);
    await expect(toResend.filter({ hasText: '233241110003' })).toHaveCount(1);
    await expect(toResend.filter({ hasText: '233241110004' })).toHaveCount(1);
    await expect(toResend.filter({ hasText: '233241110001' })).toHaveCount(0);
  });

  test('payments: re-check and close a stuck top-up with a reason', async ({ page }) => {
    const ref = await (await fetch(`${API}/__test/stale-payment`)).text();
    await adminLogin(page);
    await page.goto(`${ADMIN_URL}/payments?status=pending`);
    await expect(page.getByText(/pending for over 24 hours/)).toBeVisible();
    await page.getByRole('row', { name: new RegExp(ref.slice(0, 10)) }).click();
    const inspector = page.locator('[data-purpose="payment-details-inspector"]');
    await inspector.getByRole('button', { name: 'Re-check with Paystack' }).click();
    await expect(inspector.getByRole('status')).toContainText('The customer never finished checkout');
    await expect(inspector.getByText('Abandoned').first()).toBeVisible();
    // A second stale one: close it as expired, with a reason, in bulk.
    const ref2 = await (await fetch(`${API}/__test/stale-payment`)).text();
    await page.reload();
    await page.getByRole('checkbox', { name: `Select payment ${ref2}` }).check();
    await page.getByRole('button', { name: 'Mark as…' }).first().click();
    const dialog = page.getByRole('dialog');
    const confirm = dialog.getByRole('button', { name: 'Mark as expired' });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel(/Reason/).fill('Customer confirmed they did not pay');
    await confirm.click();
    await expect(page.getByText('1 marked expired')).toBeVisible();
    const p = (await adminApi('GET', `/admin/payments/${ref2}`)) as { payment: { status: string; resolutionReason: string } };
    expect(p.payment.status).toBe('expired');
    expect(p.payment.resolutionReason).toBe('Customer confirmed they did not pay');
  });

  test('failing outgoing email shows a red alert on the dashboard and keeps the bell flagged', async ({ page }) => {
    await fetch(`${API}/__test/email?failures=3`);
    try {
      await adminLogin(page);
      await page.goto(`${ADMIN_URL}/`);
      const banner = page.getByRole('alert').filter({ hasText: 'Outgoing email is failing' });
      await expect(banner).toBeVisible();
      await expect(banner).toContainText('last 3 emails failed');
      const bell = page.getByRole('button', { name: /^Alerts/ });
      await bell.click();
      const panel = page.getByRole('dialog', { name: 'Alerts' });
      await expect(panel.getByText('Outgoing email is failing')).toBeVisible();
      await expect(panel.getByText('Still happening').first()).toBeVisible();
      await panel.getByRole('button', { name: 'Mark all as read' }).click();
      await page.keyboard.press('Escape');
      // Read, but still flagged (red dot, listed as still happening) until fixed.
      await expect(bell).toHaveAccessibleName(/critical/);
      await expect(page.getByTestId('alerts-ongoing-dot')).toBeVisible();
      await banner.getByRole('link', { name: 'Fix email' }).click();
      await expect(page).toHaveURL(/settings\?tab=system/);
    } finally {
      await fetch(`${API}/__test/email?failures=0`);
    }
  });

  test('pricing: custom tiers are shown, editable, and the calculator follows them', async ({ page }) => {
    await adminLogin(page);
    await page.goto(`${ADMIN_URL}/pricing`);
    const tiers = page.getByRole('table', { name: 'Custom amount tiers' });
    await expect(tiers.getByText('Small top-up')).toBeVisible();
    await expect(tiers.getByText('Growth rate')).toBeVisible();
    await page.getByLabel('Try an amount (GHS)').fill('150');
    await expect(page.getByText('4,125 units · GHS 0.0364 · Growth rate')).toBeVisible();
    await page.getByRole('button', { name: 'Edit tiers' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Rate / unit').first().fill('0.055');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await page.getByLabel('Try an amount (GHS)').fill('5');
    await expect(page.getByText('90 units · GHS 0.0550 · Small top-up')).toBeVisible();
    // Put it back for other tests.
    await adminApi('PUT', '/admin/pricing/sms', { customTiers: [{ minAmountGhs: 0, rateGhs: 0.06, label: 'Small top-up' }, { minAmountGhs: 10, rateGhs: 0.05, label: 'Medium top-up' }] });
  });

  test('pricing: profit per unit after fees and provider cost; prices below cost are red', async ({ page }) => {
    const providers = (await adminApi('GET', '/admin/providers')) as { providers: Array<{ id: string; service: string; label: string; costPerUnitGhs: number | null }> };
    const sms = providers.providers.find((p) => p.service === 'sms')!;
    // Cost GH₵0.045/unit: Starter (0.04) loses money, Small top-up (0.06) doesn't.
    await adminApi('PUT', `/admin/providers/${sms.id}`, { label: sms.label, costPerUnitGhs: 0.045 });
    try {
      await adminLogin(page);
      await page.goto(`${ADMIN_URL}/pricing`);
      const tiers = page.getByRole('table', { name: 'Custom amount tiers' });
      await expect(tiers.getByRole('columnheader', { name: 'Profit / unit' })).toBeVisible();
      const small = tiers.getByRole('row', { name: /Small top-up/ });
      // 0.06 × 1.02 × (1 − 0.0198) − 0.045 = 0.0150
      await expect(small).toContainText('GHS 0.0150');
      await expect(small.getByText('Below cost')).toHaveCount(0);
      const starterTier = tiers.getByRole('row', { name: /Starter rate/ });
      await expect(starterTier.getByText('Below cost')).toBeVisible();
      await expect(starterTier).toContainText('−GHS 0.0050');
      await expect(page.getByText(/2% service charge, less the 1\.98% Paystack fee/)).toBeVisible();
      // Packages table too.
      const starterPkg = page.getByRole('row', { name: /Starter/ }).filter({ hasText: '500' }).last();
      await expect(starterPkg.getByText('Below cost')).toBeVisible();
    } finally {
      await adminApi('PUT', `/admin/providers/${sms.id}`, { label: sms.label, costPerUnitGhs: sms.costPerUnitGhs });
    }
  });

  test('results checkers: setup checks, prices with profit (below cost in red), settings save, accessible', async ({ page }) => {
    const cur = (await adminApi('GET', '/admin/settings')).settings.checkers;
    try {
      await adminLogin(page);
      // Supplier setup lives in Providers → Results checkers, in the same card as every supplier; airtime has its own tab.
      await page.goto(`${ADMIN_URL}/providers/checkers`);
      await expect(page.getByRole('heading', { name: 'Providers', level: 1 })).toBeVisible();
      await expect(page.getByRole('heading', { level: 2, name: 'iDataGH' })).toBeVisible();
      await expect(page.getByText('PIN encryption key')).toBeVisible();
      await expect(page.getByRole('heading', { level: 2, name: 'Airtime' })).toHaveCount(0);
      expect(await axeViolations(page, 'providers: results checkers')).toEqual([]);
      await page.getByRole('link', { name: 'Airtime', exact: true }).click();
      await expect(page).toHaveURL(/\/providers\/airtime$/);
      await expect(page.getByRole('heading', { level: 2, name: 'Airtime' })).toBeVisible();
      await expect(page.getByText('Coming soon')).toBeVisible();
      expect(await axeViolations(page, 'providers: airtime')).toEqual([]);
      await page.goto(`${ADMIN_URL}/checkers`);
      await expect(page.getByRole('heading', { name: 'Results checkers', level: 1 })).toBeVisible();
      await expect(page.getByText('PIN encryption key')).toHaveCount(0);
      await expect(page.getByRole('link', { name: /Supplier setup, webhook and alert in Providers/ })).toBeVisible();
      const bece = page.getByRole('row', { name: /BECE/ }).first();
      await expect(bece).toContainText('GH₵10.00');
      await page.getByLabel('BECE price (GH₵)').fill('12');
      await page.getByLabel('WASSCE price (GH₵)').fill('15');
      await page.getByRole('button', { name: 'Save' }).click();
      await expect(page.getByText('Checker settings saved.')).toBeVisible();
      // 12 + 2% = 12.24 − 1.98% fee (0.24) − 10.00 = 2.00; WASSCE at cost loses the fee.
      await expect(page.getByRole('row', { name: /BECE/ }).first()).toContainText('GH₵2.00');
      await expect(page.getByRole('row', { name: /WASSCE/ }).first().getByText('Below cost')).toBeVisible();
      expect(await axeViolations(page, 'admin checkers')).toEqual([]);
    } finally {
      await adminApi('PUT', '/admin/settings/checkers', cur);
    }
  });

  test('sender IDs: assign a house name to an account and set a network status by hand', async ({ page }) => {
    await adminLogin(page);
    await page.goto(`${ADMIN_URL}/sender-ids`);
    await page.getByRole('button', { name: 'Assign to account' }).click();
    const dialog = page.getByRole('dialog', { name: 'Assign a Sender ID to an account' });
    await dialog.getByLabel('Sender ID').fill('PJ-Connect');
    const account = dialog.getByLabel('Account');
    const option = account.locator('option', { hasText: 'Boateng Pharmacy' });
    await expect(option).toHaveCount(1);
    await account.selectOption(await option.getAttribute('value'));
    await dialog.getByRole('button', { name: 'Assign' }).click();
    await expect(dialog).toBeHidden();
    const row = page.getByRole('row', { name: /PJ-Connect/ });
    await expect(row.getByText('House')).toBeVisible();
    await row.getByRole('button', { name: 'Set status…' }).click();
    const st = page.getByRole('dialog', { name: 'Network status of "PJ-Connect"' });
    await st.getByRole('button', { name: 'Save status' }).click();
    await expect(st.getByRole('alert')).toContainText('Add a short note');
    await st.getByText('Verified', { exact: true }).click();
    await st.getByLabel(/Note/).fill('Confirmed on the provider dashboard');
    await st.getByRole('button', { name: 'Save status' }).click();
    await expect(st).toBeHidden();
    await expect(row.getByText(/set by hand/)).toBeVisible();
    await row.click();
    await expect(page.getByText(/Network status set by hand/)).toBeVisible();
    await expect(page.getByText(/verified — can send/)).toBeVisible();
  });
  test('data providers: routing settings, price sync and comparison, refunds owed', async ({ page }) => {
    await adminLogin(page);
    // The old address still works and lands on the Data bundles tab of Providers.
    await page.goto(`${ADMIN_URL}/providers/data/providers`);
    await expect(page).toHaveURL(/\/providers\/data$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Providers' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Provider types' }).getByRole('link', { name: 'Data bundles' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByText(/legacy mode/)).toBeVisible();
    for (const name of ['OrderMart', 'DataPlug', 'EliteDataGH']) await expect(page.getByRole('heading', { level: 2, name })).toBeVisible();
    await expect(page.getByText('Test key')).toBeVisible();
    // Sync OrderMart's price list, then switch it on in priority mode.
    await page.getByRole('button', { name: 'Sync prices' }).first().click();
    await expect(page.getByText(/synced/).first()).toBeVisible();
    await page.getByLabel('Send orders to OrderMart').check();
    await page.getByLabel('Mode').selectOption('priority');
    await page.getByRole('button', { name: 'Save routing' }).click();
    await expect(page.getByRole('status')).toHaveText('Saved.');
    await page.reload();
    await expect(page.getByText(/legacy mode/)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Webhooks' })).toBeVisible();
    await expect(page.getByLabel('OrderMart webhook address')).toHaveValue(/\/webhooks\/data\/ordermart\/omtok_dev_/);
    await page.getByRole('button', { name: 'Check OrderMart webhook (live)' }).click();
    await expect(page.getByTestId('webhook-check-ordermart')).toContainText('No webhook address is registered');
    await page.getByRole('tab', { name: 'Prices & mapping' }).click();
    const row = page.getByRole('row', { name: /MTN 1GB/ });
    await expect(row.getByText(/MTN-1GB · auto/)).toBeVisible();
    await expect(row.getByRole('cell').last()).toHaveText('OrderMart');
    await page.getByRole('tab', { name: 'Smart routing' }).click();
    await expect(page.getByRole('heading', { name: 'How smart routing decides' })).toBeVisible();
    await expect(page.getByText(/smart routing is recorded in the shadow/)).toBeVisible();
    await page.getByRole('button', { name: 'Recompute now' }).click();
    await expect(page.getByRole('heading', { name: /Delivery record/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Shadow comparison/ })).toBeVisible();
    await page.getByRole('tab', { name: 'Provider refunds due' }).click();
    await expect(page.getByText('No money owed by providers.')).toBeVisible();
    // Back to legacy so the other tests keep using EliteDataGH.
    await page.getByRole('tab', { name: 'Providers & routing' }).click();
    await page.getByLabel('Mode').selectOption('legacy');
    await page.getByRole('button', { name: 'Save routing' }).click();
    await expect(page.getByRole('status')).toHaveText('Saved.');
  });

  test('MTN verification: the policy option, and the list with Copy numbers and Mark as sent', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ADMIN_URL });
    await page.request.get(`${API}/__test/mtn?number=0245550107&status=not_approved&policy=dataplug_verification`);
    const r = await page.request.post(`${API}/public/data/orders`, { headers: { 'Idempotency-Key': `verify-admin-${Date.now()}-abcd` }, data: { bundleId: 'mtn_1gb', recipientNumber: '0245550107', acceptDeliveryRisk: true } });
    expect(r.status()).toBe(201);
    const id = (await r.json()).order.id as string;
    await page.request.get(`${API}/__test/verifying?order=${id}`);
    await adminLogin(page);
    await page.goto(`${ADMIN_URL}/providers/data`);
    await expect(page.getByLabel('MTN numbers not approved for data')).toHaveValue('dataplug_verification');
    await expect(page.getByText(/never refunded on our own timer/)).toBeVisible();
    await expect(page.getByLabel('Alert me after (days waiting)')).toHaveValue('14');
    await expect(page.getByLabel(/Let customers cancel waiting orders/)).toBeDisabled();
    await page.getByRole('tab', { name: 'MTN verification' }).click();
    await expect(page.getByRole('heading', { name: 'Numbers waiting for MTN verification' })).toBeVisible();
    await expect(page.getByRole('row', { name: /0245550107/ })).toContainText('Waiting since');
    await expect(page.getByRole('row', { name: /0245550199/ })).toContainText('Refused (refunded)');
    await page.getByRole('button', { name: /^Copy numbers/ }).click();
    await expect(page.getByRole('status').filter({ hasText: /Copied/ })).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied.split('\n')).toEqual(expect.arrayContaining(['0245550107', '0245550199']));
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Mark as sent to DataPlug' }).click();
    await expect(page.getByRole('status').filter({ hasText: /Marked \d+ as sent/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /0245550107/ }).getByRole('cell').last()).not.toHaveText('Not yet');
    expect(await axeViolations(page, 'verification list')).toEqual([]);
    // Orders list shows the wait.
    await page.goto(`${ADMIN_URL}/providers/data/orders`);
    await expect(page.getByText('Waiting for MTN verification').first()).toBeVisible();
    await page.request.get(`${API}/__test/mtn?number=0245550107&status=approved&policy=block`);
  });

  test('data providers: a viewer can look but not change anything', async ({ page }) => {
    await adminLogin(page, VIEWER);
    await page.goto(`${ADMIN_URL}/providers/data`);
    await expect(page.getByRole('heading', { level: 2, name: 'OrderMart' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save routing' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Pause' })).toHaveCount(0);
    await expect(page.getByLabel('Mode')).toBeDisabled();
  });

  test('promotions: the margin check shows each item, below-cost rows in red block saving; save, list, report and end', async ({ page }) => {
    await adminLogin(page);
    await page.goto(`${ADMIN_URL}/promotions`);
    await expect(page.getByRole('heading', { name: 'Promotions', level: 1 })).toBeVisible();
    const form = page.getByRole('form', { name: 'New promotion' });
    await form.getByLabel('Name (admin only)').fill('E2E admin sale');
    await form.getByLabel('Badge next to the price (optional)').fill('Weekend');
    await expect(form.getByLabel('Uses per customer')).toHaveValue('5');
    await expect(form.getByLabel(/Also apply to API orders/)).not.toBeChecked();
    await form.getByLabel('Percent (1–90)').fill('40');
    const margin = page.getByRole('region', { name: 'Margin check' });
    await expect(margin.getByRole('alert')).toContainText('below cost');
    await expect(margin.getByRole('row', { name: /1GB/ }).first()).toContainText('Loss');
    await expect(form.getByRole('button', { name: 'Save promotion' })).toBeDisabled();
    expect((await axeViolations(page, 'promotions with a loss warning')).join('\n')).toBe('');
    await form.getByLabel('Percent (1–90)').fill('1');
    await expect(margin.getByRole('alert')).toHaveCount(0);
    await expect(margin).toContainText('stay above cost');
    await expect(page.getByRole('region', { name: 'Preview' })).toContainText('Weekend');
    await form.getByRole('button', { name: 'Save promotion' }).click();
    await expect(page.getByRole('status')).toContainText('Saved');
    const row = page.getByRole('listitem').filter({ hasText: 'E2E admin sale' });
    await expect(row).toContainText('1% off');
    await expect(row).toContainText('Data bundles');
    await expect(row).toContainText('5 per customer');
    await expect(row.getByText('Live')).toBeVisible();
    await row.getByRole('button', { name: 'Report' }).click();
    await expect(row.getByRole('definition').first()).toHaveText('0');
    await expect(row).toContainText('Paid orders');
    page.once('dialog', (d) => void d.accept());
    await row.getByRole('button', { name: 'End now' }).click();
    await expect(row.getByText('Ended')).toBeVisible();
    // Audited.
    const audit = (await adminApi('GET', '/admin/audit-logs?limit=20')) as { logs?: Array<{ action: string }>; items?: Array<{ action: string }> };
    const actions = (audit.logs ?? audit.items ?? []).map((l) => l.action);
    expect(actions).toContain('Ended a promotion');
  });

  test('appearance: seasonal theme schedule, Eid confirmation and preview link; saving shows it on the site', async ({ page }) => {
    const appearance = ((await adminApi('GET', '/admin/settings')) as { settings: { appearance: Record<string, unknown> } }).settings.appearance;
    try {
      await adminLogin(page);
      await page.goto(`${ADMIN_URL}/settings?tab=appearance`);
      await expect(page.getByRole('heading', { name: 'Seasonal theme' })).toBeVisible();
      await expect(page.getByRole('radio', { name: 'Follow the schedule' })).toBeChecked();
      // Easter and Farmers' Day show worked-out dates; Eids wait for confirmation.
      await expect(page.getByRole('row', { name: /Easter/ })).toContainText(/\d{1,2} (Mar|Apr) \d{4}/);
      await expect(page.getByRole('row', { name: /Eid al-Fitr/ })).toContainText('Confirm the date below');
      await expect(page.getByRole('link', { name: /Preview Christmas/ })).toHaveAttribute('href', /\?theme_preview=christmas$/);
      // Confirm an Eid date with the suggested day, change a greeting, always show Republic Day.
      const eid = page.getByRole('button', { name: /^Use \d{1,2} \w{3} \d{4}$/ }).first();
      await eid.click();
      await page.getByRole('textbox', { name: 'Republic Day greeting' }).fill('Happy Republic Day from the team!');
      await page.getByText('Always one theme').click();
      await page.getByLabel('Theme to show').selectOption('republic');
      await expect(page.getByText(/Showing now: Republic Day/)).toBeVisible();
      expect(await axeViolations(page, 'settings › appearance')).toEqual([]);
      await page.getByRole('button', { name: /Save/ }).click();
      await expect(page.getByText(/Saved/)).toBeVisible();
      const saved = ((await adminApi('GET', '/admin/settings')) as { settings: { appearance: { mode: string; alwaysTheme: string; eidDates: Record<string, { eid_fitr: string | null }> } } }).settings.appearance;
      expect(saved.mode).toBe('always');
      expect(saved.alwaysTheme).toBe('republic');
      expect(Object.values(saved.eidDates).some((y) => !!y.eid_fitr)).toBe(true);
      await expect.poll(async () => ((await (await fetch(`${API}/public/theme`)).json()) as { theme: { greeting: string } | null }).theme?.greeting, { timeout: 70_000 }).toBe('Happy Republic Day from the team!');
    } finally {
      await adminApi('PUT', '/admin/settings/appearance', appearance);
    }
  });

  test('push to this device: turn on, choose types, test notification, remove', async ({ page }) => {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${Date.now()}`;
    const keys = { p256dh: Buffer.from(ecdh.getPublicKey()).toString('base64url'), auth: randomBytes(16).toString('base64url') };
    // Headless browsers have no push service: stand in for the browser's subscription.
    await page.addInitScript(({ endpoint, keys }) => {
      let sub: unknown = null;
      const fake = { endpoint, toJSON: () => ({ endpoint, keys }), unsubscribe: async () => { sub = null; return true; } };
      Notification.requestPermission = async () => 'granted';
      PushManager.prototype.subscribe = async function () { sub = fake; return fake as unknown as PushSubscription; };
      PushManager.prototype.getSubscription = async function () { return sub as PushSubscription | null; };
    }, { endpoint, keys });
    await adminLogin(page);
    await page.goto(`${ADMIN_URL}/settings?tab=notifications`);
    const card = page.getByTestId('push-card');
    await card.getByRole('button', { name: 'Turn on for this device' }).click();
    await expect(card.getByText('Push is on for this device.')).toBeVisible();
    await expect(card.getByText('This device', { exact: true })).toBeVisible();
    await expect(card.getByRole('switch')).toHaveCount(9);
    const held = card.getByRole('switch', { name: 'Orders on hold' });
    await expect(held).toHaveAttribute('aria-checked', 'true');
    await held.click();
    await expect(held).toHaveAttribute('aria-checked', 'false');
    await card.getByRole('button', { name: 'Send a test notification' }).click();
    await expect(card.getByText(/Sent to 1 device/)).toBeVisible();
    const pushes = await (await page.request.get(`${API}/__test/pushes`)).json();
    expect(pushes.sent).toContain(endpoint);
    expect(await axeViolations(page, 'push card')).toEqual([]);
    await page.reload();
    await expect(page.getByTestId('push-card').getByRole('switch', { name: 'Orders on hold' })).toHaveAttribute('aria-checked', 'false');
    await page.getByTestId('push-card').getByRole('button', { name: /^Remove / }).click();
    await expect(page.getByTestId('push-card').getByRole('button', { name: 'Turn on for this device' })).toBeVisible();
  });
});
