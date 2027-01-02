import { test, expect, customerSignup, adminApi, adminLogin, API, ADMIN_URL, CUSTOMER_URL, axeViolations } from './fixtures';

const PAGES = [
  '/dashboard', '/messaging', '/messaging/sms', '/messaging/history', '/messaging/sender-ids', '/messaging/sender-ids/request',
  '/contacts', '/contacts/groups', '/services', '/wallet', '/wallet/add-funds', '/transactions', '/api', '/notifications',
  '/settings', '/settings?tab=organisation', '/messaging/campaigns', '/developers',
  '/services/data', '/services/data/orders', '/services/airtime', '/transactions?tab=data',
];

test.describe('customer app', () => {
  test('every page loads without errors and has one page title', async ({ page }) => {
    test.setTimeout(150_000);
    await customerSignup(page, 'Smoke Test Ltd');
    const wrongTitles: string[] = [];
    for (const path of PAGES) {
      await page.goto(`${CUSTOMER_URL}${path}`);
      await page.waitForLoadState('networkidle');
      await expect(page, path).toHaveURL(new RegExp(path.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')));
      // Sign-in is restored after the network goes quiet; wait for the page itself.
      await page.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 10_000 }).catch(() => {});
      const h1s = await page.getByRole('heading', { level: 1 }).count();
      if (h1s !== 1) wrongTitles.push(`${path}: ${h1s} h1`);
    }
    expect(wrongTitles, 'each page needs exactly one <h1> page title').toEqual([]);
  });

  test('custom amount shows live units, rate and tier; the server charges the same', async ({ page }) => {
    await customerSignup(page, 'Tier Shop');
    await page.goto(`${CUSTOMER_URL}/wallet/add-funds`);
    await page.getByRole('button', { name: /Enter an amount/ }).click();
    const amount = page.getByLabel('Amount (GH₵)');
    const quote = page.locator('#custom-quote');
    await amount.fill('0.5');
    await expect(quote).toContainText('minimum custom amount is GH₵1.00');
    await amount.fill('5');
    await expect(quote).toContainText('83 units');
    await expect(quote).toContainText('0.0600/unit · Small top-up');
    await amount.fill('15');
    await expect(quote).toContainText('300 units');
    await expect(quote).toContainText('Medium top-up');
    await amount.fill('150');
    await expect(quote).toContainText('4,125 units');
    await expect(quote).toContainText('0.0364/unit · Growth rate');
    await page.getByText('How custom amounts are priced').click();
    await expect(page.getByText(/GH₵200\.00 and above/)).toBeVisible();
    const [checkout] = await Promise.all([
      page.waitForRequest((r) => r.url().includes('checkout.example')),
      page.getByRole('button', { name: 'Pay GH₵150.00' }).click(),
    ]);
    const reference = checkout.url().split('/').pop()!;
    const p = (await adminApi('GET', `/admin/payments/${reference}`)) as { payment: { units: number; amountPesewas: number } };
    expect(p.payment.units).toBe(4125);
    expect(p.payment.amountPesewas).toBe(15000);
  });

  test('full journey: top up, get a Sender ID approved, send, see it in history', async ({ page }) => {
    await customerSignup(page, 'Journey Bakery');

    // Top up: package → secure checkout (stubbed) → gateway confirms → back.
    await page.goto(`${CUSTOMER_URL}/wallet/add-funds`);
    await page.getByRole('button', { name: /Basic/ }).click();
    const [checkout] = await Promise.all([
      page.waitForRequest((r) => r.url().includes('checkout.example')),
      page.getByRole('button', { name: /^Pay / }).click(),
    ]);
    const reference = checkout.url().split('/').pop()!;
    await page.waitForURL(/checkout\.example/);
    await fetch(`${API}/__test/paid`);
    await page.goto(`${CUSTOMER_URL}/wallet/add-funds/complete?reference=${reference}`);
    await expect(page.getByText('Payment successful')).toBeVisible();
    await page.goto(`${CUSTOMER_URL}/wallet`);
    await expect(page.getByText(/1,303/).first()).toBeVisible(); // 3 welcome + 1,300 bought
    // Transaction history: the short reference; the long ID on hover, or on a tap (phones).
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${CUSTOMER_URL}/transactions`);
    const refBtn = page.getByRole('button', { name: /^PJS-\d{4}-\d{4}: show the full ID$/ }).first();
    await expect(refBtn).toBeVisible();
    await expect(refBtn).toHaveAttribute('title', `purchase__${reference}`);
    await expect(page.getByText(reference.slice(0, 12))).toHaveCount(0);
    await refBtn.click();
    await expect(refBtn).toHaveAttribute('aria-expanded', 'true');
    const panel = page.getByRole('group', { name: 'Full ID' });
    await expect(panel.getByTestId('ref-full-id')).toHaveText(`purchase__${reference}`);
    await expect(panel.getByRole('button', { name: 'Copy full ID' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Copy reference' })).toBeVisible();
    const box = (await panel.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(await axeViolations(page, 'reference panel')).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(refBtn).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 800 });

    // Sender ID request → approved by the operator.
    await page.goto(`${CUSTOMER_URL}/messaging/sender-ids/request`);
    await page.getByLabel(/Sender ID/i).first().fill('JBAKERY');
    await page.getByLabel(/purpose/i).selectOption({ index: 1 });
    await page.getByLabel(/description|how will you use/i).fill('We send order confirmations, delivery updates and receipts to customers who buy from our shop.');
    await page.getByRole('button', { name: /submit|request/i }).last().click();
    await expect(page.getByText(/JBAKERY/).first()).toBeVisible();
    await fetch(`${API}/__test/approve?value=JBAKERY`);

    // Send.
    await page.goto(`${CUSTOMER_URL}/messaging/sms`);
    await page.getByPlaceholder(/024|\+233|phone/i).first().fill('0241234567, 0209876543');
    await page.getByPlaceholder(/type your message|message/i).first().fill('Your order is ready for pickup!');
    await page.getByRole('button', { name: /^Send/ }).last().click();
    await expect(page.getByText(/sent|submitted|queued/i).first()).toBeVisible();

    await page.goto(`${CUSTOMER_URL}/messaging/history`);
    await expect(page.getByText(/Your order is ready/).first()).toBeVisible();
  });

  test('API key is shown exactly once and can be revoked', async ({ page }) => {
    await customerSignup(page, 'Api Key Co');
    await page.goto(`${CUSTOMER_URL}/api`);
    await page.getByRole('button', { name: /create|new/i }).first().click();
    await page.getByRole('dialog').getByRole('textbox').first().fill('Server');
    await page.getByRole('dialog').getByRole('button', { name: /create/i }).click();
    const secret = page.getByRole('dialog').locator('code').filter({ hasText: /^pk_live_/ });
    await expect(secret).toBeVisible();
    await page.keyboard.press('Escape');
    await page.reload();
    await expect(page.getByText(/pk_live_[0-9a-f]{18}_.{20,}/)).toHaveCount(0);
  });

  test('paused top-ups show the operator message and block checkout', async ({ page }) => {
    await adminApi('PUT', '/admin/settings/payments', { customerTopupsEnabled: false, topupsDisabledMessage: 'Payments are back at 5pm.' });
    try {
      await customerSignup(page, 'Paused Payments Ltd');
      await page.goto(`${CUSTOMER_URL}/wallet/add-funds`);
      await expect(page.getByText('Payments are back at 5pm.')).toBeVisible();
      await expect(page.getByRole('button', { name: /^Pay |Continue to Payment/ })).toBeDisabled();
    } finally {
      await adminApi('PUT', '/admin/settings/payments', { customerTopupsEnabled: true, topupsDisabledMessage: null });
    }
  });

  test('settings show one tab at a time, and the organisation from sign-up', async ({ page }) => {
    await customerSignup(page, 'Tabs & Co Ltd');
    await page.goto(`${CUSTOMER_URL}/settings`);
    const nav = page.getByRole('navigation', { name: 'Settings sections' });
    await expect(page.locator('#p-name')).toBeVisible();
    await expect(page.locator('#pw-current')).toHaveCount(0);
    await nav.getByRole('button', { name: 'Security' }).click();
    await expect(page).toHaveURL(/tab=security/);
    await page.getByRole('button', { name: 'Change' }).click();
    await expect(page.locator('#pw-current')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#p-name')).toHaveCount(0);
    await nav.getByRole('button', { name: 'Organisation' }).click();
    // Sign-up details show straight away — no need to click Edit.
    await expect(page.getByText('Tabs & Co Ltd').first()).toBeVisible();
    await expect(page.getByText('Ama Mensah').first()).toBeVisible();
    await page.goto(`${CUSTOMER_URL}/settings/organisation`);
    await expect(page).toHaveURL(/tab=organisation/);
  });

  test('import contacts with column mapping, then send a personalised message with preview', async ({ page }) => {
    await customerSignup(page, 'Personal Touch');
    // Sender ID + units so the send can go out.
    await page.goto(`${CUSTOMER_URL}/messaging/sender-ids/request`);
    await page.getByLabel(/Sender ID/i).first().fill('PTOUCH');
    await page.getByLabel(/purpose/i).selectOption({ index: 1 });
    await page.getByLabel(/description|how will you use/i).fill('We send order confirmations, delivery updates and receipts to customers who buy from our shop.');
    await page.getByRole('button', { name: /submit|request/i }).last().click();
    await expect(page.getByText(/PTOUCH/).first()).toBeVisible();
    await fetch(`${API}/__test/approve?value=PTOUCH`);

    await page.goto(`${CUSTOMER_URL}/contacts`);
    await page.getByRole('button', { name: /import/i }).first().click();
    const csv = 'First Name,Surname,Mobile,Birthday,Balance\nEsi,Owusu,0245550111,02/03/1990,GH₵ 50\nYaw,Boateng,0245550222,,GH₵ 10\n';
    await page.locator('input[type=file]').setInputFiles({ name: 'members.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('Import “Mobile” as')).toHaveValue('phone');
    await expect(dialog.getByLabel('Import “First Name” as')).toHaveValue('firstName');
    await expect(dialog.getByLabel('Import “Birthday” as')).toHaveValue('dateOfBirth');
    await expect(dialog.getByLabel('Import “Balance” as')).toHaveValue('custom');
    await dialog.getByRole('button', { name: /Import 2 contacts/ }).click();
    await expect(dialog.getByText(/2 added/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByText('balance: GH₵ 50')).toBeVisible();

    await page.goto(`${CUSTOMER_URL}/messaging/sms`);
    // Type the numbers; they're saved contacts, so their fields apply.
    await page.getByLabel('Phone numbers').fill('0245550111, 0245550222');
    await page.locator('#message').fill('Hi ');
    await page.getByRole('button', { name: /Insert field/ }).click();
    await page.getByRole('menuitem', { name: /First name/ }).click();
    await page.locator('#message').press('End');
    await page.locator('#message').pressSequentially(', your balance is {balance}.');
    await expect(page.getByText('Hi Esi, your balance is GH₵ 50.')).toBeVisible();
    await expect(page.getByText('Hi Yaw, your balance is GH₵ 10.')).toBeVisible();
    await page.getByRole('button', { name: /^Send to 2 recipients/ }).click();
    await expect(page.getByRole('heading', { name: /Message sent|Sending your message/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Message sent' })).toBeVisible({ timeout: 15_000 });

    // Schedule the next one instead.
    await page.getByRole('button', { name: 'Send another message' }).click();
    await page.getByLabel('Phone numbers').fill('0245550111');
    await page.locator('#message').fill('Reminder: meeting tomorrow at 9am.');
    await page.getByRole('radio', { name: 'Schedule' }).click();
    const later = new Date(Date.now() + 2 * 3_600_000);
    const local = new Date(later.getTime() - later.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    await page.locator('#schedule-at').fill(local);
    await page.getByRole('button', { name: 'Schedule message' }).click();
    await expect(page.getByRole('heading', { name: 'Scheduled' })).toBeVisible();
    await page.getByRole('link', { name: 'View campaigns' }).click();
    await expect(page.getByText('Reminder: meeting tomorrow at 9am.').first()).toBeVisible();
  });

  test('campaigns: turn on birthday wishes, cancel a scheduled send', async ({ page }) => {
    await customerSignup(page, 'Birthday Bakery');
    await page.goto(`${CUSTOMER_URL}/messaging/sender-ids/request`);
    await page.getByLabel(/Sender ID/i).first().fill('BBAKERY');
    await page.getByLabel(/purpose/i).selectOption({ index: 1 });
    await page.getByLabel(/description|how will you use/i).fill('We send birthday wishes and special offers to customers who signed up at our bakery.');
    await page.getByRole('button', { name: /submit|request/i }).last().click();
    await expect(page.getByText(/BBAKERY/).first()).toBeVisible();
    await fetch(`${API}/__test/approve?value=BBAKERY`);

    await page.goto(`${CUSTOMER_URL}/messaging/campaigns`);
    await page.getByRole('button', { name: /Birthday wishes/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('#cm-message')).toHaveValue(/Happy birthday \{first_name\|friend\}/);
    await dialog.getByRole('button', { name: 'Turn on birthday wishes' }).click();
    await expect(page.getByRole('heading', { name: 'Birthday wishes' })).toBeVisible();
    await expect(page.getByText(/every day at 08:00/)).toBeVisible();

    await page.getByRole('button', { name: 'New campaign' }).click();
    await dialog.locator('#cm-name').fill('Weekend promo');
    await dialog.locator('#cm-message').fill('Weekend promo: 10% off everything!');
    await dialog.getByPlaceholder(/024|\+233|phone/i).first().fill('0241112223');
    await dialog.getByRole('button', { name: 'Schedule campaign' }).click();
    const card = page.getByRole('listitem').filter({ hasText: 'Weekend promo' });
    await expect(card.getByText('Scheduled')).toBeVisible();
    await card.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel campaign' }).click();
    await expect(page.getByRole('listitem').filter({ hasText: 'Weekend promo' }).getByText('Cancelled')).toBeVisible();
  });

  test('API docs are public and linked from the API page', async ({ page }) => {
    await page.goto(`${CUSTOMER_URL}/developers`);
    await expect(page.getByRole('heading', { level: 1, name: 'ProfJero Connect SMS API' })).toBeVisible();
    for (const p of ['/v1/balance', '/v1/sms/send', '/v1/payments', '/v1/sms/estimate', '/v1/campaigns']) {
      await expect(page.getByRole('heading', { name: new RegExp(p.replace(/\//g, '\\/')) }).first()).toBeVisible();
    }
    await page.getByRole('tab', { name: 'Python' }).first().click();
    await expect(page.getByText(/requests\.post/).first()).toBeVisible();
    await customerSignup(page, 'Docs Reader');
    await page.goto(`${CUSTOMER_URL}/api`);
    await expect(page.getByRole('link', { name: 'Read the API docs' })).toHaveAttribute('href', '/developers');
  });

  test('share previews and search tags are present', async ({ page }) => {
    await page.goto(`${CUSTOMER_URL}/signup`);
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', /^https:\/\/.+\/og-image\.jpg$/);
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute('content', 'summary_large_image');
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /SMS/);
    await expect(page).toHaveTitle(/ProfJero Connect/);
    const og = await page.request.get(`${CUSTOMER_URL}/og-image.jpg`);
    expect(og.headers()['content-type']).toContain('image/jpeg');
    const robots = await (await page.request.get(`${CUSTOMER_URL}/robots.txt`)).text();
    expect(robots).toContain('Sitemap:');
    await expect(page.locator('img[src="/logo-tile.webp"]').first()).toBeVisible();
  });

  test('services are front and centre: dashboard launcher, Buy menu, grouped sidebar', async ({ page }) => {
    await customerSignup(page, 'Launch Pad Ltd');
    await expect(page.getByRole('heading', { name: 'What would you like to do today?' })).toBeVisible();
    for (const name of ['Bulk SMS', 'Data Bundles', 'Airtime']) {
      await expect(page.getByRole('heading', { level: 3, name, exact: true })).toBeVisible();
    }
    const nav = page.getByRole('navigation', { name: 'Main Sidebar Navigation' });
    await expect(nav.getByText('Services', { exact: true })).toBeVisible();
    await expect(nav.getByRole('link', { name: /^Data Bundles/ })).toBeVisible();
    await expect(nav.getByRole('link', { name: /^Airtime\s*Soon/ })).toBeVisible();

    await page.getByRole('button', { name: 'Buy' }).click();
    const menu = page.getByRole('menu', { name: 'Buy' });
    await expect(menu.getByRole('menuitem', { name: /SMS units/ })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: /Airtime\s*Soon/ })).toHaveAttribute('aria-disabled', 'true');
    await menu.getByRole('menuitem', { name: /Data bundle/ }).click();
    await expect(page).toHaveURL(/\/services\/data$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Buy data' })).toBeVisible();

    await page.goto(`${CUSTOMER_URL}/services/airtime`);
    await expect(page.getByText('Coming soon').first()).toBeVisible();
    await expect(page.getByRole('link', { name: /Buy data/ }).last()).toBeVisible();
  });

  test('report a problem on a delivered data order; the team sees it in admin Complaints', async ({ page }) => {
    await customerSignup(page, 'Complaint Buyers Ltd');
    await page.goto(`${CUSTOMER_URL}/services/data`);
    await page.getByLabel('Phone number').fill('0241239876');
    await page.getByRole('radio', { name: /^1GB for GH₵4\.60/ }).click();
    const [checkout] = await Promise.all([
      page.waitForRequest((r) => r.url().includes('checkout.example')),
      page.getByRole('button', { name: 'Pay GH₵4.60' }).click(),
    ]);
    const reference = checkout.url().split('/').pop()!;
    await page.waitForURL(/checkout\.example/);
    await fetch(`${API}/__test/paid`);
    await page.goto(`${CUSTOMER_URL}/services/data/complete?reference=${reference}`);
    await expect(page.getByRole('heading', { name: 'Data delivered' })).toBeVisible({ timeout: 15_000 });
    const panel = page.getByTestId('report-problem');
    await panel.getByRole('button', { name: /Didn’t get it\? Report a problem/ }).click();
    await expect(panel.getByText(/check the data balance/)).toBeVisible();
    const send = panel.getByRole('button', { name: 'Send report' });
    await expect(send).toBeDisabled();
    await panel.getByRole('radio', { name: 'I received less than I paid for' }).check();
    await panel.getByLabel('Tell us more').fill('Only part of the bundle showed on my balance.');
    await send.click();
    const status = page.getByTestId('complaint-status');
    await expect(status.getByRole('heading', { name: 'Your report' })).toBeVisible();
    await expect(status.getByText('Only part of the bundle showed on my balance.')).toBeVisible();
    await expect(status.getByText(/dataplug|ordermart|elite/i)).toHaveCount(0);
    // Reload: the report is still there, and there's no second "Report a problem".
    await page.reload();
    await expect(page.getByTestId('complaint-status')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('report-problem')).toHaveCount(0);

    // Admin: the complaint is listed and can be answered and closed.
    const orderUrl = page.url();
    const admin = page;
    await adminLogin(admin);
    await admin.goto(`${ADMIN_URL}/providers/data/complaints`);
    const card = admin.getByTestId('complaint-card').filter({ hasText: 'Only part of the bundle showed on my balance.' });
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(card.getByText('Received less')).toBeVisible();
    await card.getByLabel('Reply to the customer').fill('We are checking this with the network now.');
    await card.getByRole('button', { name: 'Send' }).click();
    await expect(card.getByText('We are checking this with the network now.')).toBeVisible();
    await card.getByLabel('Outcome note').fill('Network confirms the bundle was delivered in full.');
    await card.getByRole('button', { name: 'Save outcome' }).click();
    await admin.getByRole('tab', { name: 'Resolved' }).click();
    await expect(admin.getByTestId('complaint-card').filter({ hasText: 'Only part of the bundle' }).getByText('Network confirms it was delivered')).toBeVisible();
    await page.goto(orderUrl);
    await expect(page.getByTestId('complaint-status').getByText('We are checking this with the network now.')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('complaint-status').getByText(/The network confirms the data was delivered/)).toBeVisible();
  });

  test('buy a data bundle: number → network detected → bundle → pay → delivered', async ({ page }) => {
    await customerSignup(page, 'Data Buyers Ltd');
    await page.goto(`${CUSTOMER_URL}/services/data`);
    await page.getByLabel('Phone number').fill('020 123 4567');
    await expect(page.getByText(/Telecel\s*number — showing Telecel bundles/)).toBeVisible();
    await expect(page.getByRole('tab', { name: /Telecel/ })).toHaveAttribute('aria-selected', 'true');
    // Pick an MTN bundle for a Telecel number → warning, pay blocked until confirmed.
    await page.getByRole('tab', { name: /^MTN/ }).click();
    await page.getByRole('radio', { name: /^1GB for GH₵4\.60/ }).click();
    await expect(page.getByText(/looks like a Telecel number/)).toBeVisible();
    const pay = page.getByRole('button', { name: 'Pay GH₵4.60' });
    await expect(pay).toBeDisabled();
    // Switch to the right number instead.
    await page.getByLabel('Phone number').fill('0241234567');
    await expect(page.getByText(/looks like a/)).toHaveCount(0);
    await expect(pay).toBeEnabled();

    const [checkout] = await Promise.all([
      page.waitForRequest((r) => r.url().includes('checkout.example')),
      pay.click(),
    ]);
    const reference = checkout.url().split('/').pop()!;
    expect(reference).toMatch(/^pjd_/);
    await page.waitForURL(/checkout\.example/);
    await fetch(`${API}/__test/paid`);
    await page.goto(`${CUSTOMER_URL}/services/data/complete?reference=${reference}`);
    await expect(page.getByRole('heading', { name: 'Data delivered' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('+233 24 123 4567').first()).toBeVisible();

    await page.getByRole('link', { name: 'All orders' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'My data orders' })).toBeVisible();
    await expect(page.getByText('Delivered').first()).toBeVisible();
    await page.goto(`${CUSTOMER_URL}/transactions?tab=data`);
    await expect(page.getByRole('region', { name: 'Data orders' }).getByText('1GB')).toBeVisible();
    // The dashboard overview covers every service, not just SMS.
    await page.goto(`${CUSTOMER_URL}/dashboard`);
    await expect(page.getByRole('heading', { name: 'Account overview' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Spending by service' })).toBeVisible();
    const feed = page.locator('section', { has: page.getByRole('heading', { name: 'Account overview' }) });
    await expect(feed.getByText('MTN 1GB data').first()).toBeVisible();
    await expect(feed.getByText('1 bundle')).toBeVisible();
    await expect(feed.getByText('Data GH₵4.60', { exact: true })).toBeVisible();
    // A fresh start each year: the totals open on this year; the day ranges are still there.
    await expect(page.getByRole('group', { name: 'Period' }).getByRole('button', { name: 'This year' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText(`this year (since 1 January ${new Date().getUTCFullYear()})`)).toBeVisible();
    const thirty = page.waitForResponse((r) => r.url().includes('/customer/overview?range=30') && r.ok());
    await page.getByRole('group', { name: 'Period' }).getByRole('button', { name: '30 days' }).click();
    await thirty;
    await expect(feed.getByText('1 bundle')).toBeVisible();
  });

  test('data orders: operators see purchases with cost, real profit and a plain status', async ({ page }) => {
    // Runs after the purchase above (same backend).
    await adminLogin(page);
    await page.goto(`${ADMIN_URL}/providers/data/orders`);
    await expect(page.getByRole('heading', { level: 1, name: 'Data Orders' })).toBeVisible();
    await page.getByRole('tab', { name: 'All' }).click();
    const table = page.getByRole('region', { name: 'Data orders' });
    await expect(table.getByText('Delivered').first()).toBeVisible();
    await expect(table.getByText(/cost GH₵4\.10/).first()).toBeVisible();
    await expect(page.getByText('Real profit').first()).toBeVisible();
    // Details open on demand; no raw provider JSON in the status column.
    await table.getByRole('button', { name: /Details/ }).first().click();
    await expect(table.getByText('Customer paid (with service charge)')).toBeVisible();
    await expect(table.getByText(/invalid_type|"code"/)).toHaveCount(0);
    await page.getByRole('tab', { name: 'Needs attention' }).click();
    await expect(page.getByText('Nothing needs attention')).toBeVisible();
    await page.getByRole('tab', { name: 'On hold' }).click();
    await expect(page.getByRole('tab', { name: 'On hold' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('No orders here yet')).toBeVisible();
  });

  test('data orders: admins pause data sales and stop/resume provider requests; customers see the pause', async ({ page, context }) => {
    await adminLogin(page);
    await page.goto(`${ADMIN_URL}/providers/data/orders`);
    await expect(page.getByText('Data sales are open')).toBeVisible();
    await expect(page.getByText(/provider requests used this minute/)).toBeVisible();
    // Pause sales (default message).
    page.once('dialog', (d) => d.accept('Data purchases are temporarily paused. Please try again later.'));
    await page.getByRole('button', { name: 'Pause data sales' }).click();
    await expect(page.getByText('Data sales are paused')).toBeVisible();
    const buyer = await context.newPage();
    await buyer.goto(`${CUSTOMER_URL}/data`);
    await expect(buyer.getByRole('alert').filter({ hasText: 'Data purchases are temporarily paused' })).toBeVisible();
    await buyer.close();
    await page.getByRole('button', { name: 'Resume data sales' }).click();
    await expect(page.getByText('Data sales are open')).toBeVisible();
    // Stop every provider request, then resume.
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Stop provider requests' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Provider requests are stopped' })).toBeVisible();
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Resume provider' }).click();
    await expect(page.getByText('Provider requests are stopped')).toHaveCount(0);
    // The request log opens on demand.
    await page.getByRole('button', { name: /Provider activity/ }).click();
    await expect(page.getByText(/requests logged/)).toBeVisible();
  });

  test('SMS top-up opens the payment window inside a ProfJero-branded frame (no amount or charge shown by us)', async ({ page }) => {
    // Stand-in for the gateway's in-page window: records what was on screen, then is closed.
    await page.route('https://js.paystack.co/**', (route) =>
      route.fulfill({
        contentType: 'application/javascript',
        body: `window.PaystackPop = function () {};
          window.PaystackPop.prototype.resumeTransaction = function (code, cb) {
            window.__paystackCode = code;
            if (cb.onLoad) cb.onLoad();
            window.__closeCheckout = function () { cb.onCancel(); };
          };`,
      }),
    );
    await customerSignup(page, 'Frame Check Ltd');
    await page.goto(`${CUSTOMER_URL}/wallet/add-funds`);
    await page.getByRole('button', { name: /Starter/ }).first().click();
    await page.getByRole('button', { name: /^Pay GH₵20\.00/ }).click();
    const frame = page.getByRole('dialog', { name: 'Secure checkout — ProfJero Connect' });
    await expect(frame).toBeVisible();
    await expect(frame.getByText('ProfJero Connect', { exact: true })).toBeVisible();
    await expect(frame.getByText('Secure checkout · 500 SMS units')).toBeVisible();
    // Once the gateway's card is up, our centre text gets out of its way.
    await expect(frame.getByText('Opening secure payment…')).toBeHidden();
    await expect(frame.getByText(/GH₵|GHS|charge|fee/i)).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __paystackCode?: string }).__paystackCode)).toMatch(/^ac_pjc_/);
    // The gateway charges GH₵20.40 (2% added there only).
    const ref = (await page.evaluate(() => (window as unknown as { __paystackCode: string }).__paystackCode)).replace(/^ac_/, '');
    const pay = (await adminApi('GET', `/admin/payments/${ref}`)) as { payment: { amountPesewas: number; chargePesewas?: number } };
    expect(pay.payment.amountPesewas).toBe(2000);
    expect(pay.payment.chargePesewas).toBe(2040);
    await page.evaluate(() => (window as unknown as { __closeCheckout: () => void }).__closeCheckout());
    await expect(frame).toBeHidden();
  });

  test('customers get the popup; the embedded window (opt-in) shows no amount from us, closing returns to the page, payment completes; popup is the fallback', async ({ page }) => {
    // Stand-in for the gateway script's embed call: it mounts a frame inside our element.
    await page.route('https://js.paystack.co/**', (route) =>
      route.fulfill({
        contentType: 'application/javascript',
        body: `window.PaystackPop = function () {};
          window.PaystackPop.prototype.resumeTransaction = function () { window.__usedPopup = true; };
          window.PaystackPop.setup = function (o) {
            window.__embedCode = o.accessCode;
            var c = document.getElementById(o.container);
            var f = document.createElement('iframe'); f.id = 'embed-checkout-test'; f.title = 'Paystack checkout'; f.srcdoc = '<p>Paystack card</p>';
            c.appendChild(f);
            setTimeout(function () { o.onLoad && o.onLoad(); }, 50);
            window.__embedPay = function () { o.onSuccess({ status: 'success' }); };
            return {};
          };`,
      }),
    );
    // Off for customers: by default the gateway's popup opens.
    await customerSignup(page, 'Embed Check Ltd');
    await page.goto(`${CUSTOMER_URL}/wallet/add-funds`);
    await page.getByRole('button', { name: /Starter/ }).first().click();
    await page.getByRole('button', { name: /^Pay GH₵20\.00/ }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __usedPopup?: boolean }).__usedPopup)).toBe(true);
    await expect(page.locator('#pj-checkout-modal')).toHaveCount(0);
    await page.addInitScript(() => { (window as unknown as { __pjCheckoutMode?: string }).__pjCheckoutMode = 'embed'; });
    await page.goto(`${CUSTOMER_URL}/wallet/add-funds`);
    await page.getByRole('button', { name: /Starter/ }).first().click();
    await page.getByRole('button', { name: /^Pay GH₵20\.00/ }).click();
    const modal = page.getByRole('dialog', { name: 'Secure checkout — ProfJero Connect' });
    await expect(modal).toBeVisible();
    await expect(modal.getByText('Secure checkout · 500 SMS units')).toBeVisible();
    await expect(page.locator('#pj-checkout-embed iframe#embed-checkout-test')).toHaveCount(1);
    await expect(modal.getByText('Opening secure payment…')).toBeHidden();
    // The gateway's card is the only place an amount appears.
    await expect(modal.getByText(/GH₵|GHS|charge|fee/i)).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __embedCode?: string }).__embedCode)).toMatch(/^ac_pjc_/);
    expect(await page.evaluate(() => (window as unknown as { __usedPopup?: boolean }).__usedPopup)).toBeUndefined();
    await expect(modal.getByRole('button', { name: 'Close payment' })).toBeFocused();
    expect(await axeViolations(page, 'embedded checkout')).toEqual([]);
    // Closing before paying: back to the page, ready to pay again.
    await modal.getByRole('button', { name: 'Close payment' }).click();
    await expect(modal).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Pay GH₵20\.00/ })).toBeEnabled();
    // Again, and pay.
    await page.getByRole('button', { name: /^Pay GH₵20\.00/ }).click();
    await expect(modal).toBeVisible();
    await page.evaluate(() => (window as unknown as { __embedPay: () => void }).__embedPay());
    await page.waitForURL(/\/wallet\/add-funds\/complete\?reference=/);
    await expect(page.locator('#pj-checkout-modal')).toHaveCount(0);
  });

  /** The gateway's window stuck on "Checking transaction status": it never calls back. */
  const stuckGateway = (page: import('@playwright/test').Page) =>
    page.route('https://js.paystack.co/**', (route) =>
      route.fulfill({
        contentType: 'application/javascript',
        body: `window.PaystackPop = function () {};
          window.PaystackPop.prototype.resumeTransaction = function (code, cb) {
            window.__paystackCode = code;
            if (cb.onLoad) cb.onLoad();
            var f = document.createElement('iframe'); f.id = 'inline-checkout-test'; document.body.appendChild(f);
          };`,
      }),
    );

  test('checkout confirms the payment itself when the gateway window hangs: verified with the server, window closed, order page opens', async ({ page }) => {
    await stuckGateway(page);
    await page.addInitScript(() => { (window as unknown as { __pjCheckoutTiming: object }).__pjCheckoutTiming = { firstMs: 300, everyMs: 400, limitSeconds: 30 }; });
    await page.goto(`${CUSTOMER_URL}/data`);
    await page.getByLabel('Phone number').fill('0245556678');
    await page.getByRole('radio', { name: /^1GB for GH₵4\.60/ }).click();
    const checks: string[] = [];
    page.on('request', (r) => { if (/\/public\/data\/orders\/pjd_[a-f0-9]+\/refresh$/.test(r.url())) checks.push(r.url()); });
    await page.getByRole('button', { name: 'Pay GH₵4.60' }).click();
    await expect(page.getByRole('dialog', { name: 'Secure checkout — ProfJero Connect' })).toBeVisible();
    // The customer approves on their phone: the gateway now says "ongoing", then "success".
    await fetch(`${API}/__test/gateway?status=ongoing`);
    await expect.poll(() => checks.length, { timeout: 10_000 }).toBeGreaterThan(1);
    await fetch(`${API}/__test/paid`);
    await page.waitForURL(/\/data\/orders\/pjd_/, { timeout: 15_000 });
    await expect(page.locator('#inline-checkout-test')).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Secure checkout — ProfJero Connect' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /Data delivered|Order received — pending/ })).toBeVisible({ timeout: 15_000 });
  });

  test('payment checks never pause for idleness: 11 minutes with no activity inside the gateway window, the order still confirms by itself', async ({ page }) => {
    await stuckGateway(page);
    await page.clock.install();
    // A window that keeps checking for 20 minutes, so only the idle pause could stop it.
    await page.addInitScript(() => { (window as unknown as { __pjCheckoutTiming: object }).__pjCheckoutTiming = { firstMs: 7000, everyMs: 7000, limitSeconds: 1200, giveUpSeconds: 1200 }; });
    await page.goto(`${CUSTOMER_URL}/data`);
    await page.getByLabel('Phone number').fill('0245556681');
    await page.getByRole('radio', { name: /^1GB for GH₵4\.60/ }).click();
    const checks: string[] = [];
    page.on('request', (r) => { if (/\/public\/data\/orders\/pjd_[a-f0-9]+\/refresh$/.test(r.url())) checks.push(r.url()); });
    await page.getByRole('button', { name: 'Pay GH₵4.60' }).click();
    await expect(page.getByRole('dialog', { name: 'Secure checkout — ProfJero Connect' })).toBeVisible();
    await fetch(`${API}/__test/gateway?status=ongoing`);
    // The customer is inside the gateway's window: our page sees no mouse or keyboard for 11 minutes.
    // Jump the clock (a real 11 minutes makes ~9 checks a minute; replaying them all at once would hit the server's per-order limit).
    await page.clock.fastForward(11 * 60_000);
    const before = checks.length;
    await page.clock.runFor(30_000);
    await expect.poll(() => checks.length, { message: 'still checking after 11 idle minutes' }).toBeGreaterThan(before);
    await fetch(`${API}/__test/paid`);
    // Let the next checks run (the clock is fake; the server's answers are real).
    await expect.poll(async () => { await page.clock.runFor(7_000); return /\/data\/orders\/pjd_/.test(page.url()); }, { timeout: 20_000 }).toBe(true);
    await expect(page.getByRole('heading', { name: /Data delivered|Order received — pending/ })).toBeVisible({ timeout: 15_000 });
  });

  test('the order page keeps checking a payment that is not confirmed yet, even when idle 10+ minutes', async ({ page }) => {
    await stuckGateway(page);
    await page.clock.install();
    await page.addInitScript(() => { (window as unknown as { __pjCheckoutTiming: object }).__pjCheckoutTiming = { firstMs: 300, everyMs: 400, limitSeconds: 30 }; });
    await page.goto(`${CUSTOMER_URL}/data`);
    await page.getByLabel('Phone number').fill('0245556682');
    await page.getByRole('radio', { name: /^1GB for GH₵4\.60/ }).click();
    let orderId = '';
    page.on('request', (r) => { const m = /\/public\/data\/orders\/(pjd_[a-f0-9]+)/.exec(r.url()); if (m) orderId = m[1]; });
    await page.getByRole('button', { name: 'Pay GH₵4.60' }).click();
    await expect(page.getByRole('dialog', { name: 'Secure checkout — ProfJero Connect' })).toBeVisible();
    await page.clock.runFor(1000);
    await expect.poll(() => orderId).not.toBe('');
    // The customer returns from the gateway's own page to the order link, payment still pending.
    await fetch(`${API}/__test/gateway?status=ongoing`);
    await page.goto(`${CUSTOMER_URL}/data/orders/${orderId}`);
    await expect(page.getByRole('heading', { name: 'Confirming your payment…' })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.clock.fastForward(11 * 60_000);
    await fetch(`${API}/__test/paid`);
    await expect.poll(async () => { await page.clock.runFor(60_000); return page.getByRole('heading', { name: /Data delivered|Order received — pending/ }).isVisible(); }, { timeout: 20_000 }).toBe(true);
    await expect(page.getByRole('heading', { name: /Data delivered|Order received — pending/ })).toBeVisible({ timeout: 15_000 });
  });

  test('after the automatic checks stop, "Check payment again" confirms a slow payment with one check per tap', async ({ page }) => {
    await stuckGateway(page);
    await page.addInitScript(() => { (window as unknown as { __pjCheckoutTiming: object }).__pjCheckoutTiming = { firstMs: 300, everyMs: 600, limitSeconds: 2 }; });
    await page.goto(`${CUSTOMER_URL}/data`);
    await page.getByLabel('Phone number').fill('0245556683');
    await page.getByRole('radio', { name: /^1GB for GH₵4\.60/ }).click();
    const checks: string[] = [];
    page.on('request', (r) => { if (/\/public\/data\/orders\/pjd_[a-f0-9]+\/refresh$/.test(r.url())) checks.push(r.url()); });
    await page.getByRole('button', { name: 'Pay GH₵4.60' }).click();
    await expect(page.getByRole('dialog', { name: 'Secure checkout — ProfJero Connect' })).toBeVisible();
    await fetch(`${API}/__test/gateway?status=ongoing`);
    const note = page.getByTestId('still-confirming');
    await expect(note).toBeVisible({ timeout: 15_000 });
    const again = note.getByRole('button', { name: 'Check payment again' });
    await expect(again).toBeVisible({ timeout: 15_000 }); // the automatic checks have stopped
    await page.waitForLoadState('networkidle');
    const before = checks.length;
    await again.click();
    await expect(note.getByText(/Not confirmed yet/)).toBeVisible();
    expect(checks.length - before, 'one check per tap').toBe(1);
    await expect(again).toBeDisabled(); // a short pause between taps
    // The customer approves late; the next tap moves on.
    await fetch(`${API}/__test/paid`);
    await expect(again).toBeEnabled({ timeout: 8000 });
    await again.click();
    await page.waitForURL(/\/data\/orders\/pjd_/, { timeout: 15_000 });
    expect(await axeViolations(page)).toEqual([]);
  });

  test('checkout gives up waiting after the time limit: reference and "still confirming" shown, then moves on by itself once paid', async ({ page }) => {
    await stuckGateway(page);
    await page.addInitScript(() => { (window as unknown as { __pjCheckoutTiming: object }).__pjCheckoutTiming = { firstMs: 300, everyMs: 500, limitSeconds: 3 }; });
    await page.goto(`${CUSTOMER_URL}/data`);
    await page.getByLabel('Phone number').fill('0245556679');
    await page.getByRole('radio', { name: /^1GB for GH₵4\.60/ }).click();
    await page.getByRole('button', { name: 'Pay GH₵4.60' }).click();
    await expect(page.getByRole('dialog', { name: 'Secure checkout — ProfJero Connect' })).toBeVisible();
    await fetch(`${API}/__test/gateway?status=ongoing`);
    const note = page.getByTestId('still-confirming');
    await expect(note).toBeVisible({ timeout: 15_000 });
    await expect(note).toContainText("We're still confirming your payment.");
    await expect(note).toContainText("You won't be charged twice.");
    await expect(note.getByRole('link', { name: 'your order page' })).toBeVisible();
    await expect(note.locator('code')).toHaveText(/^PJD-\d{4}-\d{4}$/);
    await expect(page.getByRole('dialog', { name: 'Secure checkout — ProfJero Connect' })).toHaveCount(0);
    // Never "nothing was charged" while a payment may have gone through.
    await expect(page.getByText(/Nothing was charged/)).toHaveCount(0);
    expect(await axeViolations(page)).toEqual([]);
    await fetch(`${API}/__test/paid`);
    await page.waitForURL(/\/data\/orders\/pjd_/, { timeout: 15_000 });
  });

  test('top-up: the stuck gateway window is confirmed by our server and the wallet is credited once', async ({ page }) => {
    await stuckGateway(page);
    await page.addInitScript(() => { (window as unknown as { __pjCheckoutTiming: object }).__pjCheckoutTiming = { firstMs: 300, everyMs: 400, limitSeconds: 30 }; });
    await customerSignup(page, 'Stuck Window Ltd');
    await page.goto(`${CUSTOMER_URL}/wallet/add-funds`);
    await page.getByRole('button', { name: /Starter/ }).first().click();
    await page.getByRole('button', { name: /^Pay GH₵20\.00/ }).click();
    await expect(page.getByRole('dialog', { name: 'Secure checkout — ProfJero Connect' })).toBeVisible();
    await fetch(`${API}/__test/gateway?status=ongoing`);
    await page.waitForTimeout(800);
    await fetch(`${API}/__test/paid`);
    await page.waitForURL(/\/wallet\/add-funds\/complete\?reference=pjc_/, { timeout: 15_000 });
    await expect(page.locator('#inline-checkout-test')).toHaveCount(0);
  });

  test('buy data without an account: in-page payment, pending, then track by number', async ({ page }) => {
    // Stand-in for the payment gateway's in-page window: "pays" at once.
    await page.route('https://js.paystack.co/**', (route) =>
      route.fulfill({
        contentType: 'application/javascript',
        body: `window.PaystackPop = function () {};
          window.PaystackPop.prototype.resumeTransaction = function (code, cb) {
            window.__paystackCode = code;
            fetch('${API}/__test/paid').then(function () { setTimeout(function () { cb.onSuccess({ reference: code }); }, 50); });
          };`,
      }),
    );
    await page.goto(`${CUSTOMER_URL}/data`);
    await expect(page.getByRole('heading', { name: 'Buy data' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Sign in/ })).toBeVisible();
    await page.getByLabel('Phone number').fill('0245556677');
    await page.getByRole('radio', { name: /^1GB for GH₵4\.60/ }).click();
    await page.getByLabel(/Email for your receipt/).fill('guest.buyer@example.com');
    await page.getByRole('button', { name: 'Pay GH₵4.60' }).click();
    await page.waitForURL(/\/data\/orders\/pjd_/);
    await expect(page.getByRole('heading', { name: /Data delivered|Order received — pending/ })).toBeVisible({ timeout: 15_000 });
    expect(await page.evaluate(() => (window as unknown as { __paystackCode?: string }).__paystackCode)).toMatch(/^ac_pjd_/);
    // Never a service charge or fee in our pages.
    await expect(page.getByText(/service charge|GH₵4\.69/i)).toHaveCount(0);
    const orderId = page.url().split('/').pop()!;
    // The short reference is what the customer sees; the long ID stays in the address.
    const ref = (await page.getByRole('button', { name: /^PJD-\d{4}-\d{4}: show the full ID$/ }).innerText()).trim();
    expect(ref).toMatch(/^PJD-\d{4}-\d{4}$/);

    await page.getByRole('link', { name: 'Track order' }).first().click();
    await page.getByLabel('Order reference or phone number').fill('024 555 6677');
    await page.getByRole('button', { name: 'Track' }).click();
    await expect(page.getByRole('link', { name: /MTN 1GB/ })).toBeVisible();
    await page.getByLabel('Order reference or phone number').fill(orderId);
    await page.getByRole('button', { name: 'Track' }).click();
    await page.waitForURL(new RegExp(`/data/orders/${orderId}`));
    // By short reference: it asks for the phone number too.
    await page.goto(`${CUSTOMER_URL}/data/track`);
    await page.getByLabel('Order reference or phone number').fill(ref);
    await page.getByRole('button', { name: 'Track' }).click();
    await expect(page.getByRole('alert')).toContainText('phone number the order was for');
    await page.getByLabel('Phone number the order was for').fill('024 555 6677');
    await page.getByRole('button', { name: 'Track' }).click();
    await page.waitForURL(new RegExp(`/data/orders/${orderId}`));
  });

  test('results checker without an account: pay in page, serial and PIN shown with copy buttons, find it again; status-only without the key', async ({ page, browser }) => {
    const cur = (await adminApi('GET', '/admin/settings')).settings.checkers;
    await adminApi('PUT', '/admin/settings/checkers', { ...cur, products: { bece: { enabled: true, priceGhs: 12 }, wassce: { enabled: false, priceGhs: null } } });
    await page.route('https://js.paystack.co/**', (route) =>
      route.fulfill({
        contentType: 'application/javascript',
        body: `window.PaystackPop = function () {};
          window.PaystackPop.prototype.resumeTransaction = function (code, cb) {
            window.__paystackCode = code;
            fetch('${API}/__test/paid').then(function () { setTimeout(function () { cb.onSuccess({ reference: code }); }, 50); });
          };`,
      }),
    );
    await page.goto(`${CUSTOMER_URL}/checkers`);
    await expect(page.getByRole('heading', { name: 'Results checkers', level: 1 })).toBeVisible();
    await expect(page.getByRole('radio', { name: /WASSCE/ })).toBeDisabled();
    await page.getByRole('radio', { name: /BECE/ }).click();
    await page.getByLabel('Phone number').fill('024 123 4567');
    await page.getByRole('button', { name: 'Pay GH₵12.00' }).click();
    await page.waitForURL(/\/checkers\/orders\/pjk_/);
    await expect(page.getByText('Ready to use')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Copy PIN' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Copy Serial number' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Check results on the official site/ })).toHaveAttribute('href', 'https://eresults.waecgh.org/');
    // No service charge, no supplier name.
    await expect(page.getByText(/service charge|GH₵12\.24|idatagh/i)).toHaveCount(0);
    const orderId = page.url().split('/').pop()!;
    const pin = (await page.locator('code').nth(1).textContent())!.trim();
    expect(pin.length).toBeGreaterThan(6);

    // Another device with only the order ID: status, no PIN.
    const other = await browser.newContext();
    const p2 = await other.newPage();
    await p2.goto(`${CUSTOMER_URL}/checkers/orders/${orderId}`);
    await expect(p2.getByText('Your checker is ready')).toBeVisible({ timeout: 15_000 });
    await expect(p2.getByText(pin)).toHaveCount(0);
    // ...the phone number used at purchase opens it on that device.
    await p2.getByLabel('Phone number used at purchase').fill('024 000 0000');
    await p2.getByRole('button', { name: 'Show my PIN' }).click();
    await expect(p2.getByRole('alert')).toContainText("doesn't match");
    await p2.getByLabel('Phone number used at purchase').fill('024 123 4567');
    await p2.getByRole('button', { name: 'Show my PIN' }).click();
    await expect(p2.getByText(pin)).toBeVisible();
    await expect(p2.getByText('Save or screenshot this page')).toBeVisible();
    await other.close();

    // A third device: "Find my checker" with the order ID and phone.
    const third = await browser.newContext();
    const p3 = await third.newPage();
    await p3.goto(`${CUSTOMER_URL}/checkers/track`);
    await p3.getByLabel('Order reference', { exact: true }).fill(orderId);
    await p3.getByLabel('Phone number', { exact: true }).fill('0241234567');
    await p3.getByRole('button', { name: 'Show my PIN' }).click();
    await p3.waitForURL(new RegExp(`/checkers/orders/${orderId}`));
    await expect(p3.getByText(pin)).toBeVisible({ timeout: 15_000 });
    await third.close();

    await page.getByRole('link', { name: 'Find my checker' }).first().click();
    await page.getByLabel('Order ID or phone number').fill('0241234567');
    await page.getByRole('button', { name: 'Find' }).click();
    await expect(page.getByRole('link', { name: /BECE results checker/ }).first()).toBeVisible();
    await adminApi('PUT', '/admin/settings/checkers', cur);
  });

  test('results checkers inside the dashboard: sidebar, phone and email prefilled, order and My checkers in the app; the public page sends signed-in users here', async ({ page }) => {
    const cur = (await adminApi('GET', '/admin/settings')).settings.checkers;
    await adminApi('PUT', '/admin/settings/checkers', { ...cur, products: { bece: { enabled: true, priceGhs: 12 }, wassce: { enabled: false, priceGhs: null } } });
    await page.route('https://js.paystack.co/**', (route) =>
      route.fulfill({
        contentType: 'application/javascript',
        body: `window.PaystackPop = function () {};
          window.PaystackPop.prototype.resumeTransaction = function (code, cb) {
            fetch('${API}/__test/paid').then(function () { setTimeout(function () { cb.onSuccess({ reference: code }); }, 50); });
          };`,
      }),
    );
    const email = await customerSignup(page, 'Checker Org');
    // Sidebar: Results checkers under Services, with its sub-pages.
    const nav = page.getByRole('navigation', { name: 'Main Sidebar Navigation' });
    await nav.getByRole('link', { name: /^Results checkers/ }).click();
    await expect(page).toHaveURL(/\/services\/checkers$/);
    await expect(nav.getByRole('link', { name: 'Buy a checker' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'My checkers' })).toBeVisible();
    // Same layout as the rest of the dashboard.
    await expect(page.getByRole('button', { name: /^Notifications/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Results checkers', level: 1 })).toBeVisible();
    await expect(page.getByLabel(/^Email/)).toHaveValue(email);
    await page.getByRole('radio', { name: /BECE/ }).click();
    await page.getByLabel('Phone number').fill('024 123 4567');
    await page.getByRole('button', { name: 'Pay GH₵12.00' }).click();
    await page.waitForURL(/\/services\/checkers\/orders\/pjk_/);
    await expect(page.getByText('Ready to use')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Copy PIN' })).toBeVisible();
    const orderId = page.url().split('/').pop()!;
    // My checkers lists it, and it opens in the app.
    await page.getByRole('link', { name: 'My checkers' }).first().click();
    await expect(page).toHaveURL(/\/services\/checkers\/orders$/);
    await expect(page.getByRole('heading', { name: 'My checkers', level: 1 })).toBeVisible();
    await page.getByRole('link', { name: /BECE results checker/ }).first().click();
    await expect(page).toHaveURL(new RegExp(`/services/checkers/orders/${orderId}$`));
    // The public pages send a signed-in customer to the dashboard version.
    await page.goto(`${CUSTOMER_URL}/checkers`);
    await expect(page).toHaveURL(/\/services\/checkers$/);
    await page.goto(`${CUSTOMER_URL}/checkers/track`);
    await expect(page).toHaveURL(/\/services\/checkers\/orders$/);
    await page.goto(`${CUSTOMER_URL}/checkers/orders/${orderId}`);
    await expect(page).toHaveURL(new RegExp(`/services/checkers/orders/${orderId}$`));
    await expect(page.getByText('Ready to use')).toBeVisible({ timeout: 15_000 });
    // All services and the dashboard cards include it.
    await page.goto(`${CUSTOMER_URL}/services`);
    await expect(page.getByRole('heading', { name: 'Results checkers' }).first()).toBeVisible();
    await adminApi('PUT', '/admin/settings/checkers', cur);
  });

  test('MTN number check: a number MTN hasn\'t approved is blocked before payment, or allowed only after the buyer ticks the warning', async ({ page }) => {
    await page.request.get(`${API}/__test/mtn?number=0245550101&status=not_approved&policy=block`);
    await page.goto(`${CUSTOMER_URL}/data`);
    await page.getByLabel('Phone number').fill('0245550101');
    await page.getByRole('radio', { name: /^1GB for GH₵4\.60/ }).click();
    await expect(page.getByTestId('number-blocked')).toContainText("hasn't approved this number");
    await expect(page.getByRole('button', { name: 'Pay GH₵4.60' })).toBeDisabled();
    await expect(page.getByText(/ordermart|dataplug/i)).toHaveCount(0);

    // An approved number passes straight through.
    await page.request.get(`${API}/__test/mtn?number=0245550102&status=approved`);
    await page.getByLabel('Phone number').fill('0245550102');
    await expect(page.getByTestId('number-ok')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pay GH₵4.60' })).toBeEnabled();

    // "Allow with warning": paying needs the tick.
    await page.request.get(`${API}/__test/mtn?number=0245550103&status=not_approved&policy=allow_with_warning`);
    await page.getByLabel('Phone number').fill('0245550103');
    await expect(page.getByTestId('number-warning')).toContainText('refunded in full automatically');
    const pay = page.getByRole('button', { name: 'Pay GH₵4.60' });
    await expect(pay).toBeDisabled();
    await page.getByLabel(/I understand delivery may fail/).check();
    await expect(pay).toBeEnabled();
    await page.request.get(`${API}/__test/mtn?number=0245550103&status=approved&policy=block`);
  });

  test('hold until approved: the buyer agrees to wait, the order page shows the wait and refund date, and Check my number answers', async ({ page }) => {
    await page.request.get(`${API}/__test/mtn?number=0245550104&status=not_approved&policy=hold_until_approved`);
    await page.goto(`${CUSTOMER_URL}/data`);
    await page.getByLabel('Phone number').fill('0245550104');
    await page.getByRole('radio', { name: /^1GB for GH₵4\.60/ }).click();
    await expect(page.getByTestId('number-warning')).toContainText('hold your order');
    const pay = page.getByRole('button', { name: 'Pay GH₵4.60' });
    await expect(pay).toBeDisabled();
    await page.getByLabel(/I agree to wait for MTN/).check();
    await expect(pay).toBeEnabled();
    await expect(page.getByText(/ordermart|dataplug/i)).toHaveCount(0);

    // A paid order waiting for approval.
    const r = await page.request.post(`${API}/public/data/orders`, { headers: { 'Idempotency-Key': `hold-${Date.now()}-abcd` }, data: { bundleId: 'mtn_1gb', recipientNumber: '0245550104', acceptDeliveryRisk: true } });
    expect(r.status()).toBe(201);
    const id = (await r.json()).order.id as string;
    await page.request.get(`${API}/__test/awaiting?order=${id}`);
    await page.goto(`${CUSTOMER_URL}/data/orders/${id}`);
    await expect(page.getByRole('heading', { name: 'Waiting for MTN approval' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/send your bundle as soon as it's approved, or refund you in full automatically by/)).toBeVisible();
    await expect(page.getByText(/ordermart|dataplug|trial/i)).toHaveCount(0);
    expect(await axeViolations(page, 'waiting order')).toEqual([]);

    // A second order for the same number is refused at checkout.
    await page.goto(`${CUSTOMER_URL}/data`);
    await page.getByLabel('Phone number').fill('0245550104');
    await page.getByRole('radio', { name: /^1GB for GH₵4\.60/ }).click();
    await expect(page.getByText(/already waiting for MTN's approval/).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pay GH₵4.60' })).toBeDisabled();

    // Check my number, from the home page box.
    await page.request.get(`${API}/__test/mtn?number=0245550105&status=approved`);
    await page.goto(`${CUSTOMER_URL}/`);
    await page.getByRole('textbox', { name: 'MTN number' }).fill('0245550105');
    await page.getByRole('button', { name: 'Check number' }).click();
    await expect(page).toHaveURL(/\/check-number\?n=/);
    await expect(page.getByRole('status')).toContainText('Approved');
    await page.getByRole('textbox', { name: 'MTN number' }).fill('0245550104');
    await page.getByRole('button', { name: 'Check number' }).click();
    await expect(page.getByRole('status')).toContainText('Not approved yet');
    await expect(page.getByRole('status')).toContainText('already waiting');
    await page.getByRole('textbox', { name: 'MTN number' }).fill('0201234567');
    await page.getByRole('button', { name: 'Check number' }).click();
    await expect(page.getByRole('status')).toContainText('Not an MTN number');
    expect(await axeViolations(page, 'check number')).toEqual([]);
    await page.request.get(`${API}/__test/mtn?number=0245550104&status=approved&policy=block`);
  });

  test('wait for MTN verification: the exact warning and tick at checkout, then "Waiting for MTN verification" on the order page', async ({ page }) => {
    await page.request.get(`${API}/__test/mtn?number=0245550106&status=not_approved&policy=dataplug_verification`);
    await page.goto(`${CUSTOMER_URL}/data`);
    await page.getByLabel('Phone number').fill('0245550106');
    await page.getByRole('radio', { name: /^1GB for GH₵4\.60/ }).click();
    const warning = page.getByTestId('number-warning');
    await expect(warning).toContainText("This number isn't verified by MTN for data bundles yet. MTN verifies numbers in batches, so delivery can take several weeks.");
    await expect(warning).toContainText("Please don't place another order for this number while it's waiting.");
    const pay = page.getByRole('button', { name: 'Pay GH₵4.60' });
    await expect(pay).toBeDisabled();
    await page.getByLabel(/delivery can take several weeks while MTN verifies/).check();
    await expect(pay).toBeEnabled();
    await expect(page.getByText(/ordermart|dataplug/i)).toHaveCount(0);
    expect(await axeViolations(page, 'verification warning')).toEqual([]);

    const r = await page.request.post(`${API}/public/data/orders`, { headers: { 'Idempotency-Key': `verify-${Date.now()}-abcd` }, data: { bundleId: 'mtn_1gb', recipientNumber: '0245550106', acceptDeliveryRisk: true } });
    expect(r.status()).toBe(201);
    const id = (await r.json()).order.id as string;
    await page.request.get(`${API}/__test/verifying?order=${id}`);
    await page.goto(`${CUSTOMER_URL}/data/orders/${id}`);
    await expect(page.getByRole('heading', { name: 'Waiting for MTN verification' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/delivered once the number is verified, or you'll get a full refund/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Cancel and refund/ })).toHaveCount(0);
    await expect(page.getByText(/ordermart|dataplug/i)).toHaveCount(0);
    expect(await axeViolations(page, 'verification order')).toEqual([]);

    // One waiting order per number.
    await page.goto(`${CUSTOMER_URL}/data`);
    await page.getByLabel('Phone number').fill('0245550106');
    await page.getByRole('radio', { name: /^1GB for GH₵4\.60/ }).click();
    await expect(page.getByText(/already waiting/).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pay GH₵4.60' })).toBeDisabled();
    await page.request.get(`${API}/__test/mtn?number=0245550106&status=approved&policy=block`);
  });

  test('signed-out visitors to the in-app data shop land in the open shop', async ({ page }) => {
    await page.goto(`${CUSTOMER_URL}/services/data`);
    await page.waitForURL(/\/data$/);
    await page.goto(`${CUSTOMER_URL}/login`);
    await expect(page.getByRole('link', { name: /Just buying data\?/ })).toBeVisible();
    // A wrong order ID gets a clear page (and stops checking), with a way on.
    await page.goto(`${CUSTOMER_URL}/data/orders/pjd_000000000000000000000000`);
    await expect(page.getByRole('heading', { name: 'Order not found' })).toBeVisible();
    await expect(page).toHaveTitle(/Data order · ProfJero Connect/);
    await page.getByRole('link', { name: 'Track an order' }).click();
    await expect(page.getByRole('heading', { name: 'Track your data order' })).toBeVisible();
  });

  test('password sign-up waits for the email to be confirmed, then opens the account', async ({ page }) => {
    const email = `pw${Date.now().toString(36)}@example.com`;
    await page.goto(`${CUSTOMER_URL}/signup`);
    await page.fill('#signup-name', 'Kwame Asare');
    await page.fill('#signup-company', 'Asare Logistics');
    await page.fill('#signup-email', email);
    await page.getByRole('button', { name: /Prefer a password/ }).click();
    await page.fill('#signup-password', 'password123');
    await page.fill('#signup-confirm', 'password123');
    await page.check('input[type=checkbox]');
    await page.getByRole('button', { name: 'Create Account' }).click();
    await expect(page).toHaveURL(/\/verify-email/);
    await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
    await expect(page.getByText('Not in your inbox?')).toBeVisible();
    await expect(page.getByText(email)).toBeVisible();
    // The test inbox "clicks" the link at once; the page continues on its own.
    await page.waitForURL(/\/dashboard/, { timeout: 20_000 });
    await expect(page.getByText('Asare Logistics').first()).toBeVisible();
  });

  test('throwaway emails are refused before anything is sent', async ({ page }) => {
    await page.goto(`${CUSTOMER_URL}/signup`);
    await page.fill('#signup-name', 'Free Units');
    await page.fill('#signup-company', 'Farm Ltd');
    await page.fill('#signup-email', 'x@mailinator.com');
    await page.check('input[type=checkbox]');
    await page.getByRole('button', { name: 'Email me a sign-up link' }).click();
    await expect(page.getByText(/Temporary email addresses/)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Check your inbox' })).toHaveCount(0);
  });

  test('sign in with an emailed link instead of a password', async ({ page }) => {
    const email = await customerSignup(page, 'Link Users Ltd');
    await page.getByRole('button', { name: /Ama Mensah/ }).click();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.goto(`${CUSTOMER_URL}/login`);
    await page.getByRole('button', { name: 'Email me a sign-in link instead' }).click();
    await page.fill('#login-email', email);
    await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
    await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
    await expect(page.getByText(/Check your Spam or\s*Junk folder/)).toBeVisible();
    await page.goto(`${CUSTOMER_URL}/auth/link?apiKey=test-api-key&oobCode=login1&mode=signIn&lang=en`);
    await page.waitForURL(/\/dashboard/);
    await expect(page.getByText('Link Users Ltd').first()).toBeVisible();
  });

  test('pricing page: live SMS and data prices from the API, FAQ, and links from sign-in, sign-up and the footer', async ({ page }) => {
    await page.goto(`${CUSTOMER_URL}/pricing`);
    await expect(page.getByRole('heading', { level: 1, name: 'Pricing' })).toBeVisible();
    // The dev server has no worker, so this also exercises the in-browser fallback.
    const sms = page.locator('[data-live="sms"]');
    await expect(sms.getByRole('heading', { name: 'Starter' })).toBeVisible();
    await expect(sms).toContainText('500');
    await expect(sms).toContainText('GH₵20.00');
    await expect(sms.locator('table tbody tr').first()).toBeVisible();
    await expect(page.locator('[data-live="data"] table').first()).toBeVisible();
    await expect(page.getByText('1 unit = 1 SMS page to 1 recipient')).toBeVisible();
    await expect(page.getByText('Failed messages are refunded')).toBeVisible();
    await page.getByText('Do units expire?').click();
    await expect(page.getByText('Units stay in your wallet until you use them.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Create a free account' }).first()).toHaveAttribute('href', '/signup');
    await expect(page.getByRole('link', { name: /^Buy data/ }).first()).toHaveAttribute('href', '/data');
    expect(await page.content()).not.toMatch(/service charge|2%/i);
    for (const path of ['/login', '/signup', '/data']) {
      await page.goto(`${CUSTOMER_URL}${path}`);
      await expect(page.locator('a[href="/pricing"]').first(), path).toBeVisible();
    }
  });

  test('home page: readable without JavaScript, structured data, accessible in light and dark, phone-sized, and signed-in visitors go to the app', async ({ browser, page }) => {
    const noJs = await browser.newContext({ javaScriptEnabled: false });
    const raw = await noJs.newPage();
    await raw.goto(`${CUSTOMER_URL}/`);
    await expect(raw.getByRole('heading', { level: 1 })).toHaveText('Reach everyone. Instantly.');
    for (const name of ['Data for every network', 'Pay for what you send. Units never expire.', 'Built for how Ghana communicates', 'Questions, answered']) {
      await expect(raw.getByRole('heading', { level: 2, name })).toBeVisible();
    }
    for (const name of ['Bulk SMS', 'Personalised SMS', 'Scheduling', 'Sender IDs', 'Data bundles', 'SMS API']) {
      await expect(raw.getByRole('heading', { level: 3, name, exact: true })).toBeVisible();
    }
    await expect(raw.getByRole('link', { name: /^Create free account/ }).first()).toHaveAttribute('href', '/signup');
    await expect(raw.getByRole('link', { name: 'Buy data, no account needed' })).toHaveAttribute('href', '/data');
    // The quick buy is a plain form, so it works without JavaScript too.
    expect(await raw.locator('form.qb').getAttribute('action')).toBe('/data');
    const ldDocs = (await raw.locator('script[type="application/ld+json"]').allTextContents()).map((j) => JSON.parse(j));
    expect(ldDocs.map((j) => j['@type'])).toEqual(expect.arrayContaining(['Organization', 'WebSite', 'FAQPage']));
    const org = ldDocs.find((j) => j['@type'] === 'Organization');
    expect(org.sameAs).toEqual(expect.arrayContaining(['https://profjerohub.pages.dev/', 'https://www.tiktok.com/@profjero']));
    expect(org.founder).toMatchObject({ name: 'Benjamin Amoako', alternateName: 'ProfJero', url: 'https://profjero.pages.dev/' });
    expect(ldDocs.find((j) => j['@type'] === 'WebSite').publisher['@id']).toBe(org['@id']);
    expect(await raw.locator('link[rel="canonical"]').getAttribute('href')).toMatch(/\/$/);
    expect(await raw.locator('meta[property="og:image"]').getAttribute('content')).toMatch(/og-image\.jpg$/);
    // No real-looking phone numbers in the samples; no fake testimonials or stats.
    expect(await raw.content()).not.toMatch(/053 120 7256|055 136 5207|024 455 5531/);
    await expect(raw.locator('[data-live="home-quotes"]')).toBeHidden();
    await noJs.close();

    await page.goto(`${CUSTOMER_URL}/`);
    await expect(page.locator('#data .bundle').first()).toBeVisible();
    expect(await page.content()).not.toMatch(/service charge|2%/i);
    expect(await axeViolations(page, 'home light')).toEqual([]);
    // Fade-ins end at full opacity, and are skipped with reduced motion.
    const opacity = () => page.locator('#data-h').evaluate((e) => { let o = 1; for (let n: Element | null = e; n; n = n.parentElement) o *= +getComputedStyle(n).opacity; return o; });
    await page.locator('#data-h').scrollIntoViewIfNeeded();
    await expect.poll(opacity).toBe(1);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    expect(await opacity()).toBe(1);
    // (Reduced motion stays on so the scans below see final colours, not a fade in progress.)
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.reload();
    await expect(page.locator('#data .bundle').first()).toBeVisible();
    expect(await axeViolations(page, 'home dark')).toEqual([]);
    // The theme switch overrides the device setting and is remembered.
    await page.getByRole('button', { name: /Switch to light mode|Switch colour theme/ }).click();
    expect(await page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe('light');
    await page.reload();
    expect(await page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe('light');
    await page.evaluate(() => localStorage.removeItem('profjeroconnect.theme'));
    await page.emulateMedia({ colorScheme: 'light' });

    for (const width of [320, 390, 768, 1024]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${CUSTOMER_URL}/`);
      await expect(page.locator('#data .bundle').first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `width ${width}`).toBe(true);
    }
    // Phone: the menu opens and closes with Escape.
    await page.setViewportSize({ width: 390, height: 800 });
    await page.getByLabel('Menu').first().click();
    await expect(page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'Track an order' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'Track an order' })).toBeHidden();
    await page.setViewportSize({ width: 1366, height: 900 });

    // Signed-in visitors (flag set by the app on sign-in) go straight to the dashboard.
    await page.evaluate(() => localStorage.setItem('pj_signed_in', '1'));
    await page.goto(`${CUSTOMER_URL}/`);
    await expect(page).toHaveURL(/\/(dashboard|login)/);
    await page.evaluate(() => localStorage.removeItem('pj_signed_in'));
  });

  test('home page data prices: live, tabbed by network, Buy pre-fills /data, and still shown while sales are paused', async ({ page }) => {
    const catalog = await (await page.request.get(`${API}/public/data/bundles`)).json();
    await page.goto(`${CUSTOMER_URL}/`);
    const data = page.locator('#data');
    const tabs = data.getByRole('tab');
    await expect(tabs).toHaveCount(catalog.networks.length);
    await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
    // Every bundle on sale is listed with its live price and price per GB.
    for (const b of catalog.bundles) {
      const card = data.locator(`#panel-${String(b.networkKey).toLowerCase()} .bundle`, { hasText: b.size });
      await expect(card).toContainText(`GH₵${b.sellPriceGhs.toFixed(2)}`);
    }
    await expect(data.locator('.net-panel.active .b-per').first()).toContainText('per GB');
    // Tabs follow the ARIA pattern: arrow keys move between networks.
    await tabs.first().focus();
    await page.keyboard.press('ArrowRight');
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(data.locator('.net-panel.active')).toHaveCount(1);
    // Buy opens /data with the bundle chosen.
    const buy = data.locator('.net-panel.active .b-buy').first();
    const href = await buy.getAttribute('href');
    expect(href).toMatch(/^\/data\?network=[^&]+&bundle=/);
    await buy.click();
    await expect(page).toHaveURL(/\/data\?network=/);

    await adminApi('PUT', '/admin/providers/data/sales', { paused: true, message: 'Back shortly.' });
    try {
      await page.goto(`${CUSTOMER_URL}/`);
      await expect(data.getByText('Temporarily paused.')).toBeVisible();
      await expect(data.locator('.bundle').first()).toBeVisible();
      await expect(data.locator('.b-buy.off').first()).toHaveText('Paused');
      await expect(page.locator('form.qb')).toHaveAttribute('data-state', 'paused');
      await expect(page.getByText('Data purchases are temporarily paused. Prices are still shown')).toBeVisible();
    } finally {
      await adminApi('PUT', '/admin/providers/data/sales', { paused: false });
    }
  });

  test('home quick buy: network detected from the number, live price, Continue pre-fills /data', async ({ page }) => {
    await page.goto(`${CUSTOMER_URL}/`);
    const qb = page.locator('form.qb');
    await expect(qb.locator('#qb-bundle option[value]:not([value=""])').first()).toBeAttached();
    await qb.getByLabel('Phone number').fill('0201234567');
    await expect(qb.getByText('Telecel number')).toBeVisible();
    await expect(qb.getByRole('radio', { name: 'Telecel' })).toBeChecked();
    const option = qb.locator('#qb-bundle option[value]:not([value=""])').first();
    const [value, label] = [await option.getAttribute('value'), await option.textContent()];
    await qb.getByLabel('Bundle').selectOption(value!);
    await expect(qb.locator('#qb-total')).toHaveText(label!.split(' · ')[1]);
    await qb.getByRole('button', { name: /Continue/ }).click();
    await expect(page).toHaveURL(new RegExp(`/data\\?network=Telecel&number=0201234567&bundle=${value}`));
    await expect(page.getByLabel('Phone number')).toHaveValue('0201234567');
  });

  test('night-time notice shows at data checkout and on the home quick buy only between its hours (Ghana time)', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-23T23:30:00Z'));
    await page.goto(`${CUSTOMER_URL}/data`);
    await expect(page.getByTestId('night-notice')).toHaveText('Orders placed late at night may be delivered in the morning.');
    await page.goto(`${CUSTOMER_URL}/`);
    await expect(page.getByTestId('qb-night')).toHaveText('Orders placed late at night may be delivered in the morning.');

    await page.clock.setFixedTime(new Date('2026-12-23T12:00:00Z'));
    await page.goto(`${CUSTOMER_URL}/data`);
    await expect(page.getByRole('heading', { name: 'Buy data' })).toBeVisible();
    await expect(page.locator('#qb-bundle, [role="radio"]').first()).toBeAttached();
    await expect(page.getByTestId('night-notice')).toHaveCount(0);
    await page.goto(`${CUSTOMER_URL}/`);
    await expect(page.locator('form.qb #qb-bundle option[value]:not([value=""])').first()).toBeAttached();
    await expect(page.getByTestId('qb-night')).toBeHidden();
  });

  test('live delivery estimates show under the network choice in our own words, change with the network, and give way to the night notice', async ({ page }) => {
    await fetch(`${API}/__test/estimates?state=live`);
    try {
      await page.clock.setFixedTime(new Date('2026-12-23T12:00:00Z'));
      await page.goto(`${CUSTOMER_URL}/data`);
      await page.getByRole('tab', { name: /^MTN/ }).click();
      const line = page.getByTestId('delivery-estimate');
      await expect(line).toHaveText('Usually delivered in 11–34 minutes right now.');
      await expect(line).toHaveAttribute('data-tone', 'green');
      await page.getByRole('tab', { name: /^Telecel/ }).click();
      // Only the time estimate: no "slower"/"delayed" notice from the provider's feed.
      await expect(line).toHaveText('Usually delivered in 40–90 minutes right now.');
      await expect(line).toHaveAttribute('data-tone', 'green');
      // Never the provider's own words or name.
      const body = await page.locator('main').innerText();
      expect(body).not.toMatch(/PORTAL|TELECEL SLOW|DataPlug/i);
      expect(await axeViolations(page, 'buy data with estimate')).toEqual([]);

      await page.clock.setFixedTime(new Date('2026-12-23T23:30:00Z'));
      await page.goto(`${CUSTOMER_URL}/data`);
      await expect(page.getByTestId('night-notice')).toBeVisible();
      await expect(page.getByTestId('delivery-estimate')).toHaveCount(0);
    } finally {
      await fetch(`${API}/__test/estimates?state=off`);
    }
  });

  test('home SMS calculator matches checkout pricing, by amount and by number of messages', async ({ page }) => {
    const { buildSmsTiers, quoteSmsByAmount, quoteSmsByUnits } = await import('../packages/shared/src/lib/smsTiers');
    const pricing = await (await page.request.get(`${API}/v1/pricing`)).json();
    const svc = pricing.services.find((s: { service: string }) => s.service === 'sms');
    const tiers = buildSmsTiers(svc, svc.packages.map((p: object) => ({ ...p, active: true })));
    await page.goto(`${CUSTOMER_URL}/`);
    const calc = page.locator('.calc');
    const out = calc.locator('#calc-out');
    for (const amount of [5, 15, 150, 777.5]) {
      await calc.getByLabel('Amount you top up').fill(String(amount));
      const q = quoteSmsByAmount(svc, tiers, amount);
      if (!q.ok) throw new Error(q.error);
      await expect(out).toContainText(`${q.units.toLocaleString('en-GH')} SMS units`);
    }
    await expect(calc.getByRole('link', { name: /Top up GH₵777\.50/ })).toHaveAttribute('href', '/wallet/add-funds?amount=777.50');
    await calc.getByRole('radio', { name: 'Messages' }).check();
    for (const units of [180, 2000]) {
      await calc.getByLabel('Messages you want to send').fill(String(units));
      const q = quoteSmsByUnits(svc, tiers, units);
      if (!q.ok) throw new Error(q.error);
      await expect(out).toContainText(`GH₵${q.amountGhs.toFixed(2)}`);
      await expect(out).toContainText(`${q.units.toLocaleString('en-GH')} units`);
    }
    await expect(out).toHaveAttribute('aria-live', 'polite');
    // Packages: Growth is the recommended one; every package links to checkout with it chosen.
    await expect(page.locator('.pkg.rec .pkg-name')).toHaveText('Growth');
    await expect(page.locator('.pkg-buy').first()).toHaveAttribute('href', /\/wallet\/add-funds\?package=/);
  });

  test('sign in and sign up: public header, new message panel, one page title, nothing unsupported, accessible', async ({ page }) => {
    for (const [path, h1] of [['/login', 'Welcome back'], ['/signup', 'Create your free account']] as const) {
      await page.goto(`${CUSTOMER_URL}${path}`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(h1);
      await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Pricing' })).toBeVisible();
      await expect(page.getByText('Reach everyone.')).toBeVisible();
      await expect(page.getByText('Data for every network')).toBeVisible();
      await expect(page.getByText(/Airtime|Coming soon|Trusted by/i)).toHaveCount(0);
      expect(await axeViolations(page, `${path} light`)).toEqual([]);
      await page.emulateMedia({ colorScheme: 'dark' });
      expect(await axeViolations(page, `${path} dark`)).toEqual([]);
      await page.emulateMedia({ colorScheme: 'light' });
    }
  });

  test('install app: one tap where the browser offers it, steps on iPhone, phone bar can be dismissed', async ({ page, browser }) => {
    // Stand-in for Chrome's install offer (headless browsers never send one).
    const fakeOffer = () => {
      addEventListener('load', () => setTimeout(() => {
        const e = new Event('beforeinstallprompt', { cancelable: true }) as Event & Record<string, unknown>;
        e.prompt = () => { (window as unknown as { __prompted: number }).__prompted = ((window as unknown as { __prompted?: number }).__prompted ?? 0) + 1; return Promise.resolve(); };
        e.userChoice = Promise.resolve({ outcome: 'accepted' });
        dispatchEvent(e);
      }, 50));
    };
    await page.addInitScript(fakeOffer);
    // Static home page: header button.
    await page.goto(`${CUSTOMER_URL}/`);
    const homeBtn = page.locator('header.site').getByRole('button', { name: 'Install app' });
    await expect(homeBtn).toBeVisible();
    await homeBtn.click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __prompted?: number }).__prompted)).toBe(1);
    await expect(homeBtn).toBeHidden();
    // App pages: header button on /data.
    await page.goto(`${CUSTOMER_URL}/data`);
    const appBtn = page.getByRole('banner').getByRole('button', { name: 'Install app' });
    await expect(appBtn).toBeVisible();
    await appBtn.click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __prompted?: number }).__prompted)).toBe(1);
    await expect(appBtn).toBeHidden();
    // Phone: the bar shows, "Not now" hides it and it stays hidden.
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`${CUSTOMER_URL}/data`);
    const bar = page.getByRole('region', { name: 'Install the app' });
    await expect(bar).toBeVisible();
    await bar.getByRole('button', { name: 'Not now' }).click();
    await expect(bar).toBeHidden();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Buy data' })).toBeVisible();
    await expect(bar).toBeHidden();
    await page.setViewportSize({ width: 1366, height: 900 });

    // iPhone Safari: no offer, so the button explains the three taps.
    const ios = await browser.newContext({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      viewport: { width: 390, height: 800 },
    });
    const ip = await ios.newPage();
    await ip.goto(`${CUSTOMER_URL}/`);
    await ip.getByRole('region', { name: 'Install the app' }).getByRole('button', { name: 'Install' }).click();
    const steps = ip.getByRole('dialog', { name: 'Install on iPhone or iPad' });
    await expect(steps).toBeVisible();
    await expect(steps.getByText('Add to Home Screen')).toBeVisible();
    await steps.getByRole('button', { name: 'Got it' }).click();
    await expect(steps).toBeHidden();
    await ip.goto(`${CUSTOMER_URL}/data`);
    await ip.getByRole('region', { name: 'Install the app' }).getByRole('button', { name: 'Install' }).click();
    await expect(ip.getByRole('dialog', { name: 'Install on iPhone or iPad' })).toBeVisible();
    await ios.close();
  });

  test('the contact number is one setting: changing Support phone updates the footer, About, tel and WhatsApp links', async ({ browser, page }) => {
    const noJs = await browser.newContext({ javaScriptEnabled: false });
    const raw = await noJs.newPage();
    await raw.goto(`${CUSTOMER_URL}/about`);
    const ld = (await raw.locator('script[type="application/ld+json"]').allTextContents()).join(' ');
    expect(ld).toContain('"telephone":"+233551365207"');
    expect(await raw.locator('main a[data-wa]').getAttribute('href')).toBe('https://wa.me/233551365207');
    await noJs.close();
    const cur = (await adminApi('GET', '/admin/settings')).settings.general;
    await adminApi('PUT', '/admin/settings/general', { ...cur, supportPhone: '0209998887', whatsappNumber: null });
    try {
      await page.goto(`${CUSTOMER_URL}/about`);
      const main = page.locator('main');
      await expect(main.getByText('0209998887').first()).toBeVisible();
      await expect(main.locator('a[data-biz-tel]')).toHaveAttribute('href', 'tel:0209998887');
      await expect(main.locator('a[data-wa]')).toHaveAttribute('href', 'https://wa.me/233209998887');
      await expect(page.getByRole('contentinfo').getByText('0209998887')).toBeVisible();
      await page.goto(`${CUSTOMER_URL}/terms`);
      await expect(page.getByText('0209998887').first()).toBeVisible();
    } finally {
      await adminApi('PUT', '/admin/settings/general', cur);
    }
  });

  test('about page: readable without JavaScript, real contact details, structured data, linked from the footer and sitemap', async ({ browser, page }) => {
    const noJs = await browser.newContext({ javaScriptEnabled: false });
    const raw = await noJs.newPage();
    await raw.goto(`${CUSTOMER_URL}/about`);
    await expect(raw.getByRole('heading', { level: 1 })).toHaveText('About ProfJero Connect');
    const text = await raw.locator('main').innerText();
    for (const t of ['ProfJero Digital Studio', 'Benjamin Amoako (ProfJero)', 'Cape Coast, Ghana', '0551365207', 'profjero.org@gmail.com']) expect(text).toContain(t);
    await expect(raw.locator('main a[href="https://profjerohub.pages.dev/"]').first()).toBeVisible();
    await expect(raw.locator('main a[href="https://profjero.pages.dev/"]').first()).toBeVisible();
    const types = (await raw.locator('script[type="application/ld+json"]').allTextContents()).map((j) => JSON.parse(j)['@type']);
    expect(types).toEqual(expect.arrayContaining(['AboutPage', 'Organization', 'BreadcrumbList']));
    expect(await raw.locator('link[rel="canonical"]').getAttribute('href')).toMatch(/\/about$/);
    await expect(raw.getByRole('contentinfo').getByRole('link', { name: 'About us' })).toHaveAttribute('href', '/about');
    await noJs.close();
    const sitemap = await (await page.request.get(`${CUSTOMER_URL}/sitemap.xml`)).text();
    expect(sitemap).toContain('/about</loc>');
    await page.goto(`${CUSTOMER_URL}/data`);
    await expect(page.getByRole('contentinfo').last().getByRole('link', { name: 'About us' })).toHaveAttribute('href', '/about');
    await page.goto(`${CUSTOMER_URL}/about`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('About ProfJero Connect');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });

  test('terms and privacy are readable without JavaScript and show the registration number once set', async ({ browser, page }) => {
    const noJs = await browser.newContext({ javaScriptEnabled: false });
    const raw = await noJs.newPage();
    for (const [path, title] of [['/terms', 'Terms of Service'], ['/privacy', 'Privacy Policy']] as const) {
      await raw.goto(`${CUSTOMER_URL}${path}`);
      await expect(raw.getByRole('heading', { level: 1 })).toHaveText(title);
      await expect(raw.getByText(/Last updated:/)).toBeVisible();
      await expect(raw.getByText('Cape Coast, Ghana').first()).toBeVisible();
    }
    await raw.goto(`${CUSTOMER_URL}/terms`);
    await expect(raw.getByText('A service charge applies to payments.')).toBeVisible();
    await expect(raw.getByText(/If your account is closed, unused units are not refunded/)).toBeVisible();
    for (const path of ['/terms', '/privacy']) {
      await raw.goto(`${CUSTOMER_URL}${path}`);
      const text = await raw.locator('body').innerText();
      expect(text, 'no registration wording until it is set').not.toContain('registration number:');
      expect(text.match(/(?<!\.)\.\s*\.(?!\.)/g), `no double full stops on ${path}`).toBeNull();
    }
    await noJs.close();

    const cur = (await adminApi('GET', '/admin/settings')).settings.general;
    await adminApi('PUT', '/admin/settings/general', { ...cur, registrationNumber: 'CS000111222', address: 'Cape Coast, Ghana.' });
    try {
      await page.goto(`${CUSTOMER_URL}/privacy`);
      await expect(page.getByText('Business registration number: CS000111222').first()).toBeVisible();
      for (const path of ['/terms', '/privacy']) {
        await page.goto(`${CUSTOMER_URL}${path}`);
        await expect(page.getByText(/Reg\. no\. CS000111222/)).toBeVisible();
        const text = await page.locator('body').innerText();
        expect(text.match(/(?<!\.)\.\s*\.(?!\.)/g), `no double full stops on ${path} with details filled in`).toBeNull();
      }
      await page.goto(`${CUSTOMER_URL}/data`);
      const footer = page.getByRole('contentinfo').last();
      await expect(footer).toContainText('Reg. no. CS000111222');
      await expect(footer.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/terms');
      await expect(page.getByRole('link', { name: 'Terms', exact: false }).first()).toBeVisible();
      await page.goto(`${CUSTOMER_URL}/signup`);
      await expect(page.locator('a[href="/terms"]').first()).toBeVisible();
      await expect(page.locator('a[href="/privacy"]').first()).toBeVisible();
    } finally {
      await adminApi('PUT', '/admin/settings/general', { ...cur, registrationNumber: null, address: cur.address ?? null });
    }
  });

  test('finishing setup can be abandoned: sign out from the setup page', async ({ page }) => {
    // Signing in by link with an email that has no account yet lands on "Finish setting up".
    const email = `newbie${Date.now().toString(36)}@example.com`;
    await page.goto(`${CUSTOMER_URL}/login`);
    await page.getByRole('button', { name: 'Email me a sign-in link instead' }).click();
    await page.fill('#login-email', email);
    await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
    await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
    await page.goto(`${CUSTOMER_URL}/auth/link?apiKey=test-api-key&oobCode=setup1&mode=signIn&lang=en`);
    await page.waitForURL(/\/complete-setup/);
    await expect(page.getByText(`Signed in as ${email}`)).toBeVisible();
    await expect(page.getByLabel('Your name')).toBeVisible();
    await page.getByRole('button', { name: 'Sign out and use a different account' }).click();
    await page.waitForURL(/\/login/);
    await page.goto(`${CUSTOMER_URL}/dashboard`);
    await page.waitForURL(/\/login/);
  });

  test('composing warns before sending when a ProfJero content rule matches; business wording does not', async ({ page }) => {
    await customerSignup(page, 'Filter Check Ltd');
    await page.goto(`${CUSTOMER_URL}/messaging/sms`);
    await page.locator('#message').fill('Your data bundle refund is complete. Order again at https://profjeroconnect.pages.dev/data');
    await expect(page.getByText(/content rules/)).toHaveCount(0);
    await page.locator('#message').fill('Your account will be suspended. Send your MoMo PIN now.');
    await expect(page.getByText('This message breaks ProfJero content rules and will not be sent:')).toBeVisible();
    await expect(page.getByText(/Asks for a PIN, password or code/)).toBeVisible();
    await page.locator('#message').fill('See our menu: bit.ly/menu');
    await expect(page.getByText('Check this message before sending:')).toBeVisible();
  });
  test('the bell stops refreshing after 10 idle minutes and refreshes once on return', async ({ page }) => {
    await page.clock.install();
    await customerSignup(page, 'Idle Org');
    await page.waitForLoadState('networkidle');
    const hits: string[] = [];
    page.on('request', (r) => { if (new URL(r.url()).pathname.endsWith('/customer/notifications')) hits.push(r.url()); });
    await page.mouse.move(10, 10);
    await page.clock.runFor(2 * 60_000 + 1000);
    await expect.poll(() => hits.length).toBeGreaterThan(0);
    await page.clock.runFor(10 * 60_000);
    await page.waitForLoadState('networkidle');
    hits.length = 0;
    await page.clock.runFor(20 * 60_000);
    await page.waitForLoadState('networkidle');
    expect(hits, 'nothing refreshes while idle').toEqual([]);
    await page.keyboard.press('Shift');
    await expect.poll(() => hits.length).toBe(1);
  });

  test('notifications: the bell panel marks one read / unread and all read; the count updates at once', async ({ page }) => {
    const email = await customerSignup(page, 'Bell Org');
    // Give the account a few notifications to work with.
    await fetch(`${API}/__test/notify?email=${encodeURIComponent(email)}`);
    await page.goto(`${CUSTOMER_URL}/notifications`);
    const bell = page.getByRole('button', { name: /^Notifications/ });
    const count = async () => Number((await bell.getAttribute('aria-label'))?.match(/\((\d+) unread\)/)?.[1] ?? 0);
    await expect.poll(count, { timeout: 15_000 }).toBeGreaterThan(0);
    const before = await count();
    await bell.click();
    const panel = page.getByRole('dialog', { name: 'Notifications' });
    await panel.getByRole('button', { name: /^Mark as read: / }).first().click();
    await expect.poll(count).toBe(before - 1);
    await panel.getByRole('button', { name: /^Mark as unread: / }).first().click();
    await expect.poll(count).toBe(before);
    await panel.getByRole('button', { name: 'Mark all as read' }).click();
    await expect(bell).toHaveAccessibleName('Notifications');
    await expect(panel.getByText('All caught up')).toBeVisible();
    // Same controls on the Notifications page; the bell follows straight away.
    await panel.getByRole('link', { name: 'See all notifications' }).click();
    await expect(page).toHaveURL(/\/notifications$/);
    await page.getByRole('main').getByRole('button', { name: /^Mark as unread: / }).first().click();
    await expect(bell).toHaveAccessibleName('Notifications (1 unread)');
    // Saved on the server, not just this tab.
    await page.reload();
    await expect(page.getByRole('button', { name: /^Notifications/ })).toHaveAccessibleName('Notifications (1 unread)');
  });
  test('Message History: after settlement, the customer sees exactly which messages never went out and resends only those, once', async ({ page }) => {
    const email = await customerSignup(page, 'Resend Pharmacy');
    const batchId = await (await fetch(`${API}/__test/stuck-sms?email=${encodeURIComponent(email)}`)).text();
    await adminApi('POST', `/admin/sms/batches/${batchId}/settle`, { rows: [{ phone: '0241110001', status: 'Delivered' }, { phone: '0241110002', status: 'Delivered' }] });
    await page.goto(`${CUSTOMER_URL}/messaging/history/${batchId}`);
    const card = page.getByRole('region', { name: '2 messages were never sent' });
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'Review and resend' }).click();
    const list = card.getByRole('list', { name: 'Messages to resend' });
    await expect(list.getByRole('listitem')).toHaveCount(2);
    await expect(list).toContainText('Esi');
    await expect(list).toContainText('Yaw');
    await expect(list).not.toContainText('Ama');
    await card.getByRole('button', { name: 'Resend 2 messages' }).click();
    await expect(card.getByText(/uses 2 units from your wallet/)).toBeVisible();
    expect((await axeViolations(page, 'resend card')).join('\n')).toBe('');
    await card.getByRole('button', { name: 'Send now' }).click();
    await expect(card.getByText('Sent again.')).toBeVisible();
    await card.getByRole('link', { name: 'See the new send' }).click();
    await expect(page).toHaveURL(new RegExp(`${batchId}__resend`));
    // Back on the original: nothing left to resend.
    await page.goto(`${CUSTOMER_URL}/messaging/history/${batchId}`);
    await page.getByRole('region', { name: '2 messages were never sent' }).getByRole('button', { name: 'Review and resend' }).click();
    await expect(page.getByText('Already sent again.')).toBeVisible();
  });
  test('announcements: a banner shows on the home page and in the app, dismisses for good; urgent ones stay; one pop-up per visit, never at checkout', async ({ page }) => {
    const now = Date.now();
    const base = { message: '', level: 'info', audience: 'everyone', sites: ['customer'], startsAt: new Date(now - 60_000).toISOString(), endsAt: new Date(now + 3600_000).toISOString(), frequency: 'once', minOpenMinutes: 15 };
    const made: string[] = [];
    const add = async (o: Record<string, unknown>) => {
      const r = (await adminApi('POST', '/admin/announcements', { ...base, ...o })) as { announcement: { id: string } };
      made.push(r.announcement.id);
    };
    try {
      await add({ kind: 'banner', title: 'Sunday maintenance', message: 'Data pauses 01:00 to 02:00.', buttonText: 'Details', buttonUrl: '/pricing', closeText: 'Thanks' });
      await add({ kind: 'banner', title: 'Service notice', level: 'urgent', message: 'MTN deliveries are slow right now.' });
      await add({ kind: 'popup', title: 'Results checkers are here', message: 'BECE and WASSCE in seconds.', buttonText: 'Buy a checker', buttonUrl: '/checkers' });

      // Public home page (visitor): banners and the pop-up.
      await page.goto(`${CUSTOMER_URL}/`);
      const info = page.getByRole('region', { name: 'Announcement: Sunday maintenance' });
      await expect(info).toBeVisible();
      await expect(page.getByRole('region', { name: 'Announcement: Service notice' })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Announcement: Service notice' }).getByRole('button')).toHaveCount(0);
      // Banners float over the page: the header stays at the very top.
      expect(await page.locator('header.site').evaluate((e) => e.getBoundingClientRect().top)).toBe(0);
      const pop = page.getByRole('dialog', { name: 'Results checkers are here' });
      await expect(pop).toBeVisible();
      expect((await axeViolations(page, 'home announcements')).join('\n')).toBe('');
      // Default close text "Got it", plus an accessible ×.
      await expect(pop.getByRole('button', { name: 'Got it' })).toBeVisible();
      await expect(pop.getByRole('button', { name: 'Close "Results checkers are here"' })).toBeVisible();
      await pop.getByRole('button', { name: 'Close "Results checkers are here"' }).click();
      await expect(pop).toBeHidden();
      // The banner's own close text, and its ×.
      await expect(info.getByRole('button', { name: 'Thanks' })).toBeVisible();
      await info.getByRole('button', { name: 'Dismiss "Sunday maintenance"' }).click();
      await expect(info).toBeHidden();
      await page.reload();
      await expect(page.getByRole('region', { name: 'Announcement: Service notice' })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Announcement: Sunday maintenance' })).toHaveCount(0);
      await page.waitForTimeout(2000);
      await expect(page.getByRole('dialog')).toHaveCount(0);

      // At checkout: banners yes, pop-up never (a fresh visit).
      await page.evaluate(() => { sessionStorage.clear(); localStorage.clear(); });
      await page.goto(`${CUSTOMER_URL}/data`);
      await expect(page.getByRole('region', { name: 'Announcement: Sunday maintenance' })).toBeVisible();
      await page.waitForTimeout(2500);
      await expect(page.getByRole('dialog', { name: 'Results checkers are here' })).toHaveCount(0);

      // Signed in: the app shows them too, in light and dark.
      await customerSignup(page, 'Announce Co');
      await expect(page.getByRole('region', { name: 'Announcement: Service notice' })).toBeVisible();
      expect(await page.locator('header').first().evaluate((e) => e.getBoundingClientRect().top)).toBe(0);
      await expect(page.getByRole('dialog', { name: 'Results checkers are here' })).toBeVisible();
      expect((await axeViolations(page, 'app announcements')).join('\n')).toBe('');
      await expect(page.getByRole('dialog').getByRole('button', { name: 'Close "Results checkers are here"' })).toBeVisible();
      await page.getByRole('dialog').getByRole('button', { name: 'Got it' }).click();
      await page.emulateMedia({ colorScheme: 'dark' });
      expect((await axeViolations(page, 'app announcements dark')).join('\n')).toBe('');
    } finally {
      for (const id of made) await adminApi('POST', `/admin/announcements/${id}/end`, {});
    }
  });

  test('a "new version" prompt reaches only pages opened before it started and open long enough', async ({ page }) => {
    const realNow = Date.now();
    // This page was opened 2 hours ago (by its own clock).
    await page.clock.install({ time: realNow - 2 * 3600_000 });
    const email = await customerSignup(page, 'Long Tab Ltd');
    void email;
    const r = (await adminApi('POST', '/admin/announcements', {
      kind: 'update', title: 'A new version is ready', message: 'Refresh to get the new checker pages.', level: 'info', audience: 'everyone', sites: ['customer'], closeText: 'Remind me later',
      startsAt: new Date(realNow - 60_000).toISOString(), endsAt: null, frequency: 'once', minOpenMinutes: 20,
    })) as { announcement: { id: string } };
    try {
      await page.clock.runFor(2000);
      await expect(page.getByText('A new version is ready')).toHaveCount(0);
      // 21 minutes later the tab has been open long enough (and it opened long before the prompt started).
      await page.mouse.move(10, 10);
      await page.clock.runFor(21 * 60_000);
      await page.mouse.move(20, 20);
      await page.clock.runFor(61_000);
      const prompt = page.getByRole('status').filter({ hasText: 'A new version is ready' });
      await expect(prompt).toBeVisible();
      await expect(prompt.getByRole('button', { name: 'Refresh now' })).toBeVisible();
      await prompt.getByRole('button', { name: 'Remind me later' }).click();
      await expect(prompt).toBeHidden();
    } finally {
      await adminApi('POST', `/admin/announcements/${r.announcement.id}/end`, {});
    }
  });

  test('a "new version" prompt is not shown to someone who has just loaded the page', async ({ page }) => {
    const r = (await adminApi('POST', '/admin/announcements', {
      kind: 'update', title: 'Fresh page prompt', message: '', level: 'info', audience: 'everyone', sites: ['customer'],
      startsAt: new Date(Date.now() - 60_000).toISOString(), endsAt: null, frequency: 'once', minOpenMinutes: 0,
    })) as { announcement: { id: string } };
    try {
      await customerSignup(page, 'Fresh Tab Ltd');
      await page.waitForTimeout(2500);
      await expect(page.getByText('Fresh page prompt')).toHaveCount(0);
    } finally {
      await adminApi('POST', `/admin/announcements/${r.announcement.id}/end`, {});
    }
  });

  test('WhatsApp Channel: the receipt button shows only once the payment is confirmed', async ({ page }) => {
    await stuckGateway(page);
    await page.addInitScript(() => { (window as unknown as { __pjCheckoutTiming: object }).__pjCheckoutTiming = { firstMs: 300, everyMs: 400, limitSeconds: 30 }; });
    await page.goto(`${CUSTOMER_URL}/data`);
    await page.getByLabel('Phone number').fill('0245556684');
    await page.getByRole('radio', { name: /^1GB for GH₵4\.60/ }).click();
    let orderId = '';
    page.on('request', (r) => { const m = /\/public\/data\/orders\/(pjd_[a-f0-9]+)/.exec(r.url()); if (m) orderId = m[1]; });
    await page.getByRole('button', { name: 'Pay GH₵4.60' }).click();
    await expect(page.getByRole('dialog', { name: 'Secure checkout — ProfJero Connect' })).toBeVisible();
    await expect.poll(() => orderId).not.toBe('');
    await fetch(`${API}/__test/gateway?status=ongoing`);
    await page.goto(`${CUSTOMER_URL}/data/orders/${orderId}`);
    await expect(page.getByRole('heading', { name: 'Confirming your payment…' })).toBeVisible();
    const follow = page.getByRole('link', { name: 'Follow our WhatsApp Channel' });
    await expect(follow).toHaveCount(0); // not while the payment is pending
    await fetch(`${API}/__test/paid`);
    await expect(page.getByRole('heading', { name: /Data delivered|Order received — pending/ })).toBeVisible({ timeout: 30_000 });
    await expect(follow).toBeVisible();
    await expect(follow).toHaveAttribute('href', 'https://whatsapp.com/channel/0029VbEdz7jD38CaoRZJRl1x');
    await expect(follow).toHaveAttribute('target', '_blank');
    expect((await axeViolations(page, 'order page with channel button')).join('\n')).toBe('');
  });

  test('WhatsApp Channel: the dashboard card closes for 30 days, comes back after, and stays away once followed', async ({ page, context }) => {
    await customerSignup(page, 'Channel Card Co');
    const card = page.getByRole('region', { name: 'Follow our WhatsApp Channel' });
    await expect(card).toBeVisible();
    await expect(card.getByRole('link', { name: 'Follow on WhatsApp' })).toHaveAttribute('href', 'https://whatsapp.com/channel/0029VbEdz7jD38CaoRZJRl1x');
    expect((await axeViolations(page, 'dashboard channel card')).join('\n')).toBe('');
    await page.emulateMedia({ colorScheme: 'dark' });
    expect((await axeViolations(page, 'dashboard channel card dark')).join('\n')).toBe('');
    await page.emulateMedia({ colorScheme: 'light' });
    await card.getByRole('button', { name: 'Hide for now' }).click();
    await expect(card).toHaveCount(0);
    const until = Number(await page.evaluate(() => localStorage.getItem('pjc.waChannel.hiddenUntil')));
    const days = (until - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
    await page.reload();
    await expect(page.getByRole('heading', { name: /Good (morning|afternoon|evening)/ })).toBeVisible();
    await expect(card).toHaveCount(0);
    // 30 days later it comes back.
    await page.evaluate(() => localStorage.setItem('pjc.waChannel.hiddenUntil', String(Date.now() - 1000)));
    await page.reload();
    await expect(card).toBeVisible();
    // Following hides it for good, without a pop-up of our own.
    const popup = context.waitForEvent('page');
    await page.route('https://whatsapp.com/**', (r) => r.fulfill({ body: 'ok' }));
    await context.route('https://whatsapp.com/**', (r) => r.fulfill({ body: 'ok' }));
    await card.getByRole('link', { name: 'Follow on WhatsApp' }).click();
    await (await popup).close();
    await expect(card).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('heading', { name: /Good (morning|afternoon|evening)/ })).toBeVisible();
    await expect(card).toHaveCount(0);
  });

  test('WhatsApp Channel: home page and footers link to the setting, and clearing it hides every link', async ({ browser }) => {
    const def = 'https://whatsapp.com/channel/0029VbEdz7jD38CaoRZJRl1x';
    const visit = async () => {
      const ctx = await browser.newContext();
      const p = await ctx.newPage();
      return { ctx, p };
    };
    let { ctx, p } = await visit();
    await p.goto(`${CUSTOMER_URL}/`);
    await expect(p.getByRole('link', { name: 'Follow our Channel' })).toHaveAttribute('href', def);
    await expect(p.locator('footer').getByRole('link', { name: 'WhatsApp Channel' })).toHaveAttribute('href', def);
    await p.goto(`${CUSTOMER_URL}/data`);
    await expect(p.locator('footer').getByRole('link', { name: 'WhatsApp Channel' })).toHaveAttribute('href', def);
    await ctx.close();
    const general = ((await adminApi('GET', '/admin/settings')) as { settings: { general: Record<string, unknown> } }).settings.general;
    try {
      await adminApi('PUT', '/admin/settings/general', { ...general, whatsappChannelUrl: null });
      ({ ctx, p } = await visit());
      await p.goto(`${CUSTOMER_URL}/`);
      await expect(p.getByRole('link', { name: 'Follow our Channel' })).toBeHidden({ timeout: 10_000 });
      await expect(p.locator('footer').getByRole('link', { name: 'WhatsApp Channel' })).toBeHidden();
      await p.goto(`${CUSTOMER_URL}/data`);
      await expect(p.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(p.locator('footer').getByRole('link', { name: 'WhatsApp Channel' })).toHaveCount(0);
      await ctx.close();
    } finally {
      await adminApi('PUT', '/admin/settings/general', { ...general, whatsappChannelUrl: def });
    }
  });

  test('promotions: sale price crossed out with its badge, a code at checkout, the discount on the receipt; accessible in light and dark', async ({ page }) => {
    const live = { startsAt: new Date(Date.now() - 60_000).toISOString(), endsAt: new Date(Date.now() + 3_600_000).toISOString() };
    const sale = (await adminApi('POST', '/admin/promotions', { ...live, name: 'E2E sale', kind: 'sale', badge: 'Test offer', discountType: 'percent', value: 2, service: 'data', networks: ['MTN'] })) as { promotion: { id: string } };
    const code = (await adminApi('POST', '/admin/promotions', { ...live, name: 'E2E code', kind: 'code', code: 'E2ESAVE', discountType: 'fixed', value: 0.15, service: 'data', networks: ['MTN'] })) as { promotion: { id: string } };
    try {
      await page.route('https://js.paystack.co/**', (route) =>
        route.fulfill({
          contentType: 'application/javascript',
          body: `window.PaystackPop = function () {};
            window.PaystackPop.prototype.resumeTransaction = function (code, cb) {
              fetch('${API}/__test/paid').then(function () { setTimeout(function () { cb.onSuccess({ reference: code }); }, 50); });
            };`,
        }),
      );
      await page.goto(`${CUSTOMER_URL}/data`);
      await page.getByLabel('Phone number').fill('0245556691');
      const bundle = page.getByRole('radio', { name: '1GB for GH₵4.51, was GH₵4.60' });
      await expect(bundle).toBeVisible();
      await expect(bundle.getByText('Test offer')).toBeVisible();
      await bundle.click();
      await expect(page.getByTestId('data-total')).toContainText('GH₵4.51');
      await expect(page.getByText('Test offer: you save GH₵0.09')).toBeVisible();
      // A wrong code says why and changes nothing.
      await page.getByRole('button', { name: 'Have a promo code?' }).click();
      await page.getByLabel('Promo code').fill('nope123');
      await page.getByRole('button', { name: 'Apply' }).click();
      await expect(page.getByText("That code isn't valid.")).toBeVisible();
      expect((await axeViolations(page, 'data checkout with promo code box')).join('\n')).toBe('');
      await page.emulateMedia({ colorScheme: 'dark' });
      expect((await axeViolations(page, 'data checkout with promo code box, dark')).join('\n')).toBe('');
      await page.emulateMedia({ colorScheme: 'light' });
      // The real code is better than the sale, so it wins.
      await page.getByLabel('Promo code').fill('e2esave');
      await page.getByRole('button', { name: 'Apply' }).click();
      await expect(page.getByTestId('promo-applied')).toContainText('E2ESAVE saves you GH₵0.15');
      await expect(page.getByTestId('data-total')).toContainText('GH₵4.45');
      await page.getByRole('button', { name: 'Pay GH₵4.45' }).click();
      await page.waitForURL(/\/data\/orders\/pjd_/);
      await expect(page.getByRole('heading', { name: /Data delivered|Order received — pending/ })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('receipt-discount')).toHaveText('E2E code (E2ESAVE): \u2212GH₵0.15');
      await expect(page.getByText('GH₵4.45').first()).toBeVisible();
      // Never a service charge in our pages.
      await expect(page.getByText(/service charge/i)).toHaveCount(0);
      // The server charged what the page showed (the 2% is added only at Paystack).
      const orderId = page.url().split('/').pop()!;
      const order = (await (await fetch(`${API}/public/data/orders/${orderId}`)).json()) as { order: { amountGhs: number; promo?: { code: string; fullPriceGhs: number } } };
      expect([order.order.amountGhs, order.order.promo?.code, order.order.promo?.fullPriceGhs]).toEqual([4.45, 'E2ESAVE', 4.6]);
    } finally {
      await adminApi('POST', `/admin/promotions/${sale.promotion.id}/end`);
      await adminApi('POST', `/admin/promotions/${code.promotion.id}/end`);
    }
    await page.goto(`${CUSTOMER_URL}/data`);
    await expect(page.getByRole('radio', { name: /^1GB for GH₵4\.60$/ })).toBeVisible();
  });

  test('offer labels: "New customers only" shows on the offer; a returning customer sees the normal price and why; "Limit reached" once used', async ({ page }) => {
    test.setTimeout(120_000);
    const live = { startsAt: new Date(Date.now() - 60_000).toISOString(), endsAt: new Date(Date.now() + 3_600_000).toISOString() };
    const cur = (await adminApi('GET', '/admin/settings')).settings.checkers;
    await adminApi('PUT', '/admin/settings/checkers', { ...cur, products: { bece: { enabled: true, priceGhs: 12 }, wassce: { enabled: false, priceGhs: null } } });
    const ids: string[] = [];
    const add = async (body: Record<string, unknown>) => ids.push(((await adminApi('POST', '/admin/promotions', { ...live, allowLoss: true, ...body })) as { promotion: { id: string } }).promotion.id);
    await add({ name: 'New Year Offer', kind: 'sale', badge: 'New Year Offer', discountType: 'percent', value: 6, service: 'data', networks: ['MTN'], newCustomersOnly: true, perCustomer: 3 });
    await add({ name: 'SMS offer', kind: 'sale', badge: 'New Year SMS', discountType: 'percent', value: 10, service: 'sms', perCustomer: 1 });
    await add({ name: 'Exam offer', kind: 'sale', badge: 'Exam offer', discountType: 'percent', value: 5, service: 'checkers', newCustomersOnly: true });
    await page.route('https://js.paystack.co/**', (route) =>
      route.fulfill({
        contentType: 'application/javascript',
        body: `window.PaystackPop = function () {};
          window.PaystackPop.prototype.resumeTransaction = function (code, cb) {
            fetch('${API}/__test/paid').then(function () { setTimeout(function () { cb.onSuccess({ reference: code }); }, 50); });
          };`,
      }),
    );
    try {
      // Guest: the offer price with its "New customers only" label.
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`${CUSTOMER_URL}/data`);
      await page.getByLabel('Phone number').fill('0245556691');
      const one = page.getByRole('radio', { name: /^1GB for .*new customers only$/ });
      await expect(one).toBeVisible();
      await one.click();
      await expect(page.getByTestId('offer-note')).toContainText('new customers only');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();
      await page.getByLabel('Phone number').fill('0245556691');
      await one.scrollIntoViewIfNeeded();

      // A new customer: qualifies (offer price, label).
      await page.setViewportSize({ width: 1280, height: 900 });
      await customerSignup(page, 'Offer Check Ltd');
      await page.goto(`${CUSTOMER_URL}/wallet/add-funds`);
      await page.getByRole('button', { name: /Starter/ }).first().click();
      await expect(page.getByTestId('topup-total')).toContainText('GH₵18.00');

      // They buy once: now a returning customer, and the SMS offer (1 per customer) is used.
      await page.getByRole('button', { name: /^Pay GH₵18\.00/ }).click();
      await page.waitForURL(/add-funds\/complete/, { timeout: 20_000 });
      const reference = new URL(page.url()).searchParams.get('reference')!;
      await expect.poll(async () => ((await adminApi('GET', `/admin/payments/${reference}`)) as { payment: { status: string } }).payment.status, { timeout: 30_000 }).toBe('success');

      await page.goto(`${CUSTOMER_URL}/services/data`);
      await page.getByLabel('Phone number').fill('0245556691');
      const normal = page.getByRole('radio', { name: /^1GB for GH₵4\.60, new customers only$/ });
      await expect(normal).toBeVisible();
      await normal.click();
      await expect(page.getByTestId('data-total')).toContainText('GH₵4.60');
      await expect(page.getByTestId('offer-note')).toContainText('not available to you');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();
      await page.getByLabel('Phone number').fill('0245556691');
      await normal.click();
      await normal.scrollIntoViewIfNeeded();

      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`${CUSTOMER_URL}/wallet/add-funds`);
      await page.getByRole('button', { name: /Starter/ }).first().click();
      await expect(page.getByTestId('topup-total')).toContainText('GH₵20.00');
      await expect(page.getByTestId('offer-note')).toContainText('Limit reached');

      await page.goto(`${CUSTOMER_URL}/services/checkers`);
      const bece = page.getByRole('radio', { name: /BECE/ });
      await expect(bece.getByTestId('offer-label')).toHaveText('New customers only');
    } finally {
      for (const id of ids) await adminApi('POST', `/admin/promotions/${id}/end`);
      await adminApi('PUT', '/admin/settings/checkers', cur);
    }
  });

  test('seasonal theme: in the header, logo and hero only, nothing moves, never at checkout; hide is remembered; still with reduce motion; accessible in light and dark', async ({ browser }) => {
    const appearance = ((await adminApi('GET', '/admin/settings')) as { settings: { appearance: Record<string, unknown> } }).settings.appearance;
    const spots = (q: import('@playwright/test').Page) =>
      q.evaluate(() => {
        const r = (sel: string) => {
          const e = document.querySelector(sel);
          if (!e) return null;
          const b = e.getBoundingClientRect();
          return [Math.round(b.top), Math.round(b.left), Math.round(b.height)];
        };
        return { header: r('header.site'), menu: r('header.site button, header.site nav'), logo: r('header.site .brand'), h1: r('h1') };
      });
    try {
      // The layout without a theme, to compare against.
      await adminApi('PUT', '/admin/settings/appearance', { ...appearance, mode: 'off' });
      const plain = await browser.newContext({ viewport: { width: 375, height: 812 } });
      const pp = await plain.newPage();
      await pp.goto(`${CUSTOMER_URL}/`);
      await expect(pp.getByRole('heading', { level: 1 })).toBeVisible();
      await pp.waitForTimeout(1500);
      const before = await spots(pp);
      await plain.close();

      await adminApi('PUT', '/admin/settings/appearance', { ...appearance, mode: 'always', alwaysTheme: 'christmas' });
      // Phone: the greeting sits in the hero's own label; the header, menu, logo and headline don't move.
      const phone = await browser.newContext({ viewport: { width: 375, height: 812 } });
      const ph = await phone.newPage();
      await ph.goto(`${CUSTOMER_URL}/`);
      await expect(ph.locator('section.hero .pjs-label')).toContainText('Merry Christmas', { timeout: 15_000 });
      await expect(ph.locator('header.site .pjs-lights .pjs-bulb').first()).toBeVisible();
      await ph.waitForTimeout(500);
      expect(await spots(ph)).toEqual(before);
      expect(await ph.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      // The hat is drawn at a real size, over the logo.
      const hat = await ph.locator('header.site .pjs-logo .pjs-hat').boundingBox();
      expect(hat!.width).toBeGreaterThan(24);
      await phone.close();

      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const p = await ctx.newPage();
      await p.goto(`${CUSTOMER_URL}/`);
      await expect(p.locator('section.hero .pjs-label')).toBeVisible({ timeout: 15_000 });
      await expect(p.locator('header.site .pjs-logo .pjs-hat')).toHaveCount(1);
      await expect(p.locator('section.hero .pjs-layer .pjs-snow').first()).toBeAttached();
      expect(await p.locator('section.hero .pjs-layer').evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
      expect(await p.locator('header.site .pjs-edge').evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
      expect(await p.locator('.pjs-bulb').first().evaluate((el) => getComputedStyle(el).animationName)).toBe('pjs-twinkle');
      expect(await axeViolations(p, 'home with theme (light)')).toEqual([]);
      // App pages: lights, hat and the greeting card on sign-in; nothing on checkout.
      await p.goto(`${CUSTOMER_URL}/login`);
      await expect(p.getByRole('region', { name: 'Christmas greeting' })).toBeVisible();
      await expect(p.locator('.pjs-logo .pjs-hat').first()).toBeAttached();
      await expect(p.locator('header .pjs-lights')).toHaveCount(1);
      await p.goto(`${CUSTOMER_URL}/data`);
      await expect(p.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(p.locator('.pjs-toast, .pjs-logo, .pjs-edge')).toHaveCount(0);
      // Hide decorations: gone at once, and still gone after a reload.
      await p.goto(`${CUSTOMER_URL}/`);
      await p.getByRole('button', { name: 'Hide decorations' }).click();
      await expect(p.locator('.pjs-label, .pjs-logo, .pjs-layer, .pjs-edge')).toHaveCount(0);
      await expect(p.locator('section.hero .kicker')).toContainText('Bulk SMS');
      await p.reload();
      await expect(p.getByRole('heading', { level: 1 })).toBeVisible();
      await p.waitForTimeout(1500);
      await expect(p.locator('.pjs-label, .pjs-logo, .pjs-layer, .pjs-edge')).toHaveCount(0);
      await p.goto(`${CUSTOMER_URL}/login`);
      await expect(p.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
      await expect(p.locator('.pjs-toast, .pjs-edge')).toHaveCount(0);
      await ctx.close();

      // Reduce motion: nothing moves. Dark mode: still readable. Phones: no sideways scrolling.
      const still = await browser.newContext({ reducedMotion: 'reduce', colorScheme: 'dark', viewport: { width: 320, height: 720 } });
      const q = await still.newPage();
      await q.goto(`${CUSTOMER_URL}/`);
      await expect(q.locator('section.hero .pjs-label')).toBeVisible({ timeout: 15_000 });
      expect(await q.locator('.pjs-bulb').first().evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
      expect(await q.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(await axeViolations(q, 'home with theme (dark, 320px)')).toEqual([]);
      // A national day: the red, gold and green ribbon with the black star, via the admin preview link.
      await q.goto(`${CUSTOMER_URL}/?theme_preview=independence`);
      await expect(q.locator('section.hero .pjs-label')).toContainText('Independence', { timeout: 15_000 });
      await expect(q.locator('header.site .pjs-ribbon-gh .pjs-medal')).toHaveCount(1);
      // New Year: the year in the label, and the confetti stays still.
      await q.goto(`${CUSTOMER_URL}/?theme_preview=new_year`);
      await expect(q.locator('section.hero .pjs-label')).toContainText(/Happy New Year 20\d\d/, { timeout: 15_000 });
      expect(await q.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await still.close();
    } finally {
      await adminApi('PUT', '/admin/settings/appearance', appearance);
    }
  });
});

test.describe('offers and the customer list', () => {
  test('the offers box starts unticked and an unticked order says no', async ({ page }) => {
    await page.goto(`${CUSTOMER_URL}/data`);
    await page.getByLabel('Phone number').fill('0241238877');
    await page.getByRole('radio', { name: /^1GB for GH₵4\.60/ }).click();
    const box = page.getByRole('checkbox', { name: /^Send me offers and updates/ });
    await expect(box).not.toBeChecked();
    await expect(page.getByText('Send me offers and updates from ProfJero Connect and other ProfJero services.', { exact: true })).toBeVisible();
    // Unticked: the order says no.
    const [unticked] = await Promise.all([
      page.waitForRequest((r) => r.method() === 'POST' && /\/public\/data\/orders$/.test(r.url())),
      page.getByRole('button', { name: 'Pay GH₵4.60' }).click(),
    ]);
    expect(unticked.postDataJSON().marketing).toEqual({ optIn: false });
  });

  test('a guest who ticks the box is asked whether the data number is their own', async ({ page }) => {
    await page.goto(`${CUSTOMER_URL}/data`);
    await page.getByLabel('Phone number').fill('0241238878');
    await page.getByRole('radio', { name: /^1GB for GH₵4\.60/ }).click();
    await page.getByRole('checkbox', { name: /^Send me offers and updates/ }).check();
    const own = page.getByRole('group', { name: /your own number\?/ });
    await expect(own).toBeVisible();
    await own.getByText('Yes', { exact: true }).click();
    const [ticked] = await Promise.all([
      page.waitForRequest((r) => r.method() === 'POST' && /\/public\/data\/orders$/.test(r.url())),
      page.getByRole('button', { name: 'Pay GH₵4.60' }).click(),
    ]);
    expect(ticked.postDataJSON().marketing).toEqual({ optIn: true, ownNumber: true });
  });

  test('a guest who did not tick gets one quiet second chance on the paid order page, then never again', async ({ page }) => {
    const buyOnce = async (number: string) => {
      await page.goto(`${CUSTOMER_URL}/data`);
      await page.getByLabel('Phone number').fill(number);
      await page.getByRole('radio', { name: /^1GB for GH₵4\.60/ }).click();
      const [res] = await Promise.all([
        page.waitForResponse((r) => r.request().method() === 'POST' && /\/public\/data\/orders$/.test(r.url())),
        page.getByRole('button', { name: 'Pay GH₵4.60' }).click(),
      ]);
      const id = ((await res.json()) as { order: { id: string } }).order.id;
      await page.waitForURL(/checkout\.example/);
      await fetch(`${API}/__test/paid`);
      await page.goto(`${CUSTOMER_URL}/data/orders/${id}`);
      return id;
    };
    await buyOnce('0241238879');
    const card = page.getByTestId('offers-second-chance');
    await expect(card).toContainText('Want offers and updates from ProfJero Connect and other ProfJero services?', { timeout: 15_000 });
    await expect(card.getByRole('link', { name: 'Follow our WhatsApp Channel' })).toBeVisible();
    await card.getByRole('button', { name: 'Yes, keep me posted' }).click();
    await expect(card).toContainText('Is 024****879 your own number?');
    await card.getByRole('button', { name: 'Yes, it’s mine' }).click();
    await expect(card.getByRole('status')).toContainText('you’re on the list');
    expect(await axeViolations(page, 'second chance')).toEqual([]);
    // Answered in this browser: the next order shows only the WhatsApp row.
    await buyOnce('0241238880');
    await expect(page.getByRole('link', { name: 'Follow our WhatsApp Channel' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('offers-second-chance')).toHaveCount(0);
  });

  test('the stop page turns offers off and never says whether the number was on the list', async ({ page }) => {
    await page.goto(`${CUSTOMER_URL}/stop`);
    await expect(page.getByRole('heading', { level: 1, name: 'Stop offers' })).toBeVisible();
    await page.getByLabel('Phone number or email').fill('0200000999');
    await page.getByRole('button', { name: 'Stop offers' }).click();
    await expect(page.getByRole('status')).toContainText("You won't get offers from ProfJero Connect any more");
    expect(await axeViolations(page, 'stop page')).toEqual([]);
  });

  test('members choose in Settings; the dashboard asks once', async ({ page }) => {
    await customerSignup(page, 'Offers Choice Ltd');
    await page.goto(`${CUSTOMER_URL}/dashboard`);
    const ask = page.getByRole('region', { name: 'Would you like offers and updates?' });
    await expect(ask).toBeVisible();
    await ask.getByRole('button', { name: 'No thanks', exact: true }).click();
    await expect(ask).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await expect(page.getByRole('region', { name: 'Would you like offers and updates?' })).toHaveCount(0);
    await page.goto(`${CUSTOMER_URL}/settings?tab=notifications`);
    const toggle = page.getByRole('switch', { name: 'Offers and updates' });
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
  });

  test('admin Customers page lists people, shows the groups and the send dialog', async ({ page }) => {
    const email = await customerSignup(page, 'Listed Member Ltd');
    await adminLogin(page);
    await page.goto(`${ADMIN_URL}/customers`);
    await expect(page.getByRole('heading', { level: 1, name: 'Customers' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Groups' })).toBeVisible();
    await expect(page.getByText('Data buyers').first()).toBeVisible();
    // Other tests add many members, so find this one by email.
    await page.getByLabel('Search (exact phone or email)').fill(email);
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page.getByRole('cell', { name: /Listed Member Ltd/ })).toBeVisible();
    await page.getByRole('button', { name: 'Send offer' }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Message').fill('New prices this week.');
    await expect(dialog.getByText(/Stop offers: \S+\/stop/)).toBeVisible();
    await expect(dialog.getByRole('button', { name: /^Send to/ })).toBeDisabled();
    expect(await axeViolations(page, 'admin customers')).toEqual([]);
  });
});
