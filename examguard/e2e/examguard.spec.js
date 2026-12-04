const { test, expect } = require('@playwright/test');

test.describe('ExamGuard End-to-End Critical Flows', () => {
  test('Health check + Admin governance + HR exam config persistence & alerts + Candidate isolation & logout-all', async ({ page, request }) => {
    // 1. Minimal readiness probe (unauthenticated) must not leak sensitive telemetry
    const readyRes = await request.get('/api/ready');
    expect(readyRes.status()).toBe(200);
    const readyJson = await readyRes.json();
    expect(readyJson).toEqual({ ok: true, db: 'connected' });

    // 2. Admin Governance verification across tabs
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

    // 3. HR Login -> Alerts Console -> Create Exam (verify negativeMarking, sections, resultVisibility persist) -> Cleanup
    await page.goto('/login');
    await page.getByTestId('login-email').fill(process.env.E2E_HR_EMAIL || 'hr@examguard.test');
    await page.getByTestId('login-password').fill(process.env.E2E_HR_PASSWORD || 'Hr@12345');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('hr-dashboard')).toBeVisible();

    await page.getByTestId('nav-security-alerts').click();
    await expect(page.getByTestId('alerts-console')).toBeVisible();

    await page.getByTestId('nav-my-exams').click();
    await page.getByTestId('create-exam-button').click();
    await expect(page.getByTestId('create-exam-form')).toBeVisible();

    const uniqueTitle = `E2E Config Verify ${Date.now()}`;
    await page.getByTestId('exam-title-input').fill(uniqueTitle);
    await page.getByTestId('exam-role-input').fill('QA Automation');
    await page.getByTestId('question-type-mcq').click();
    await page.getByTestId('exam-visibility-select').selectOption('immediate');
    await page.getByTestId('negative-marking-switch').click();
    await page.getByTestId('negative-marks-input').fill('1.5');
    await page.getByTestId('add-section-button').click();
    await page.getByTestId('section-name-0').fill('Core Concepts');
    await page.getByTestId('section-time-0').fill('15');
    await page.getByTestId('create-exam-submit').click();

    await expect(page.getByTestId('exam-questions-page')).toBeVisible();
    const createdExamId = page.url().match(/\/hr\/exams\/([^/]+)\/questions/)?.[1];
    expect(createdExamId).toBeTruthy();

    // Reload edit screen to confirm DB persistence of negativeMarking, sections & resultVisibility
    await page.goto(`/hr/exams/${createdExamId}/edit`);
    await expect(page.getByTestId('exam-visibility-select')).toHaveValue('immediate');
    await expect(page.getByTestId('negative-marks-input')).toHaveValue('1.5');
    await expect(page.getByTestId('section-name-0')).toHaveValue('Core Concepts');
    await expect(page.getByTestId('section-time-0')).toHaveValue('15');

    // Clean up temporary draft exam via authenticated API session
    const delRes = await page.request.delete(`/api/exams/${createdExamId}`);
    expect(delRes.status()).toBe(200);

    await page.getByTestId('logout-button').click();
    await expect(page.getByTestId('login-form')).toBeVisible();

    // 4. Candidate Login -> Dashboard (zero security/risk leak) -> Log out all devices
    await page.getByTestId('login-email').fill(process.env.E2E_CANDIDATE_EMAIL || 'candidate@examguard.test');
    await page.getByTestId('login-password').fill(process.env.E2E_CANDIDATE_PASSWORD || 'Candidate@123');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('candidate-dashboard')).toBeVisible();
    await expect(page.getByTestId('risk-badge')).toHaveCount(0);

    await page.getByTestId('logout-all-button').click();
    await expect(page.getByTestId('login-form')).toBeVisible();
  });
});
