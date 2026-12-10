const { test, expect } = require('@playwright/test');

test.describe('ExamGuard End-to-End Critical Flows', () => {
  test('Health check + Admin governance + HR config/coding authoring/Monitor + Candidate Run Code/Custom Stdin/Submit + Results', async ({ page, request }) => {
    const readyRes = await request.get('/api/ready');
    expect(readyRes.status()).toBe(200);
    const readyJson = await readyRes.json();
    expect(readyJson).toEqual({ ok: true, db: 'connected' });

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

    await page.goto('/login');
    await page.getByTestId('login-email').fill(process.env.E2E_HR_EMAIL || 'hr@examguard.test');
    await page.getByTestId('login-password').fill(process.env.E2E_HR_PASSWORD || 'Hr@12345');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('hr-dashboard')).toBeVisible();

    await page.getByTestId('nav-security-alerts').click();
    await expect(page.getByTestId('alerts-console')).toBeVisible();

    await page.getByTestId('nav-my-exams').click();
    await expect(page.getByTestId('hr-dashboard')).toBeVisible();

    await page.getByTestId('create-exam-button').click();
    await expect(page.getByTestId('exam-title-input')).toBeVisible();
    const uniqueTitle = `E2E Full Flow ${Date.now()}`;
    await page.getByTestId('exam-title-input').fill(uniqueTitle);
    await page.getByTestId('exam-role-input').fill('Backend QA');
    await page.getByTestId('type-checkbox-mcq').click();
    await page.getByTestId('type-checkbox-coding').click();
    await page.getByTestId('visibility-select').selectOption('immediate');
    await page.getByTestId('create-exam-submit').click();
    await expect(page.getByTestId('exam-questions-page')).toBeVisible();
    await expect(page.getByTestId('edit-exam-details-button')).toBeVisible();
    await expect(page.getByTestId('delete-draft-button')).toBeVisible();

    // Author MCQ (5 marks)
    await page.getByTestId('add-question-mcq').click();
    await page.getByTestId('question-text-input').fill('Which HTTP status confirms queued event ingestion?');
    await page.getByTestId('question-marks-input').fill('5');
    await page.getByTestId('option-input-0').fill('202 Accepted');
    await page.getByTestId('option-input-1').fill('500 Server Error');
    await page.getByTestId('question-save-button').click();

    // Author Coding question (10 marks)
    await page.getByTestId('tab-coding').click();
    await page.getByTestId('add-question-coding').click();
    await page.getByTestId('question-text-input').fill('Sum array elements');
    await page.getByTestId('question-marks-input').fill('10');
    await page.getByTestId('problem-statement-input').fill('Read N then N integers and print sum.');
    await page.getByTestId('example-input-0').fill('3\n1 2 3');
    await page.getByTestId('example-output-0').fill('6');
    await page.getByTestId('testcase-input-0').fill('3\n1 2 3');
    await page.getByTestId('testcase-output-0').fill('6');
    await page.getByTestId('question-save-button').click();

    const examUrl = page.url();
    const examIdMatch = examUrl.match(/\/exams\/([^/]+)\/questions/);
    const createdExamId = examIdMatch?.[1];
    expect(createdExamId).toBeTruthy();

    await page.getByTestId('publish-exam-button').click();
    await expect(page.getByTestId('close-exam-button')).toBeVisible();

    await page.getByTestId('go-invite-button').click();
    await expect(page.getByTestId('invitations-page')).toBeVisible();
    const candEmail = process.env.E2E_CANDIDATE_EMAIL || 'candidate@examguard.test';
    await page.getByTestId('invite-emails-input').fill(candEmail);
    await page.getByTestId('send-invitations-button').click();
    const inviteLinkHref = await page.getByTestId(`invite-link-${candEmail}`).getAttribute('href').catch(() => null);

    await page.goto(`/hr/exams/${createdExamId}/monitor`);
    await expect(page.getByTestId('exam-monitor-page')).toBeVisible();

    await page.getByTestId('logout-button').click();
    await expect(page.getByTestId('login-form')).toBeVisible();

    // Candidate accepts & takes the exam
    await page.getByTestId('login-email').fill(candEmail);
    await page.getByTestId('login-password').fill(process.env.E2E_CANDIDATE_PASSWORD || 'Candidate@123');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('candidate-dashboard')).toBeVisible();
    await expect(page.getByTestId('risk-badge')).toHaveCount(0);

    if (inviteLinkHref) {
      await page.goto(inviteLinkHref);
      await page.getByTestId('accept-invite-button').click();
    } else {
      await page.goto(`/candidate/exam/${createdExamId}/run`);
    }

    await expect(page.getByTestId('exam-runner')).toBeVisible();
    await expect(page.getByTestId('agent-gate-overlay')).toHaveCount(0);
    await page.getByTestId('media-skip-button').click();
    await page.getByTestId('runner-option-0').click();
    await page.getByTestId('runner-next-button').click();

    await page.getByTestId('runner-code-editor').locator('textarea').fill(
      "const fs = require('fs'); const nums = fs.readFileSync(0,'utf8').trim().split(/\\s+/).slice(1).map(Number); console.log(nums.reduce((a,b)=>a+b,0));"
    );
    await page.getByTestId('run-code-button').click();
    await expect(page.getByTestId('code-run-results')).toContainText('Passed 1 / 1');
    await expect(page.getByTestId('code-run-results')).toContainText('PASS');

    await page.getByTestId('submit-exam-button').click();
    await page.getByTestId('submit-confirm-button').click();
    await expect(page.getByTestId('submitted-page')).toBeVisible();
    await expect(page.getByTestId('submitted-summary')).toContainText('15');

    await page.getByTestId('logout-all-button').click();
    await expect(page.getByTestId('login-form')).toBeVisible();
  });
});
