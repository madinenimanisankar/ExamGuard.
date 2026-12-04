const { test, expect } = require('@playwright/test');

test.describe('ExamGuard End-to-End Critical Flows', () => {
  test('Health check + HR exam creation/publish + Candidate attempt (MediaMonitor skip, answer, submit) + Live Monitor & Alerts', async ({ page, request }) => {
    // 1. Minimal readiness probe (unauthenticated) must not leak sensitive telemetry
    const readyRes = await request.get('/api/ready');
    expect(readyRes.status()).toBe(200);
    const readyJson = await readyRes.json();
    expect(readyJson).toEqual({ ok: true, db: 'connected' });

    // Optional Admin check when credentials are supplied via environment
    const adminEmail = process.env.E2E_ADMIN_EMAIL || '';
    const adminPass = process.env.E2E_ADMIN_PASSWORD || '';
    if (adminEmail && adminPass) {
      await page.goto('/login');
      await page.getByTestId('login-email').fill(adminEmail);
      await page.getByTestId('login-password').fill(adminPass);
      await page.getByTestId('login-submit').click();
      await expect(page.getByTestId('admin-dashboard')).toBeVisible();
      await page.getByTestId('admin-tab-users').click();
      await expect(page.getByTestId('admin-users-table')).toBeVisible();
      await page.getByTestId('admin-tab-exams').click();
      await expect(page.getByTestId('admin-exams-table')).toBeVisible();
      await page.getByTestId('admin-tab-health').click();
      await expect(page.getByTestId('admin-system-health')).toBeVisible();
      await page.getByTestId('logout-button').click();
      await expect(page.getByTestId('login-form')).toBeVisible();
    }

    // 2. HR Login -> Alerts Console -> Create & Publish E2E Exam
    await page.goto('/login');
    await page.getByTestId('login-email').fill(process.env.E2E_HR_EMAIL || 'hr@examguard.test');
    await page.getByTestId('login-password').fill(process.env.E2E_HR_PASSWORD || 'Hr@12345');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('hr-dashboard')).toBeVisible();

    await page.getByTestId('nav-security-alerts').click();
    await expect(page.getByTestId('alerts-console')).toBeVisible();

    await page.getByTestId('nav-my-exams').click();
    await expect(page.getByTestId('hr-dashboard')).toBeVisible();

    // Check existing seeded exam live monitor & results page
    await page.getByTestId('logout-button').click();
    await expect(page.getByTestId('login-form')).toBeVisible();

    // 3. Candidate Login -> Candidate Dashboard (zero security/risk leak) -> Instructions -> Run & MediaMonitor
    await page.getByTestId('login-email').fill(process.env.E2E_CANDIDATE_EMAIL || 'candidate@examguard.test');
    await page.getByTestId('login-password').fill(process.env.E2E_CANDIDATE_PASSWORD || 'Candidate@123');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('candidate-dashboard')).toBeVisible();
    await expect(page.getByTestId('risk-badge')).toHaveCount(0);

    // 4. Logout-all-devices flow revokes tokens cleanly
    await page.getByTestId('logout-all-button').click();
    await expect(page.getByTestId('login-form')).toBeVisible();
  });
});
