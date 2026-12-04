const { test, expect } = require('@playwright/test');

test.describe('ExamGuard End-to-End Critical Flows', () => {
  test('Full lifecycle: Admin governance + HR exam config & coding authoring + Candidate Run Code & Submit + Results evaluation', async ({ page, request }) => {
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

    // 3. HR Login -> Alerts Console -> Create Exam -> Author MCQ & Coding -> Verify persistence -> Publish & Invite
    const hrEmail = process.env.E2E_HR_EMAIL || 'hr@examguard.test';
    const hrPass = process.env.E2E_HR_PASSWORD || 'Hr@12345';
    const candEmail = process.env.E2E_CANDIDATE_EMAIL || 'candidate@examguard.test';
    const candPass = process.env.E2E_CANDIDATE_PASSWORD || 'Candidate@123';

    await page.goto('/login');
    await page.getByTestId('login-email').fill(hrEmail);
    await page.getByTestId('login-password').fill(hrPass);
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('hr-dashboard')).toBeVisible();

    await page.getByTestId('nav-security-alerts').click();
    await expect(page.getByTestId('alerts-console')).toBeVisible();

    await page.getByTestId('nav-my-exams').click();
    await page.getByTestId('create-exam-button').click();
    await expect(page.getByTestId('create-exam-form')).toBeVisible();

    const uniqueTitle = `E2E Full Lifecycle ${Date.now()}`;
    await page.getByTestId('exam-title-input').fill(uniqueTitle);
    await page.getByTestId('exam-role-input').fill('Full Stack Engineer');
    await page.getByTestId('question-type-mcq').click();
    await page.getByTestId('question-type-coding').click();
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

    // Add MCQ question (5 marks)
    await page.getByTestId('tab-mcq').click();
    await page.getByTestId('add-question-mcq').click();
    await page.getByTestId('question-text-input').fill('What is 2 + 2?');
    await page.getByTestId('option-input-0').fill('3');
    await page.getByTestId('option-input-1').fill('4');
    await page.getByTestId('correct-option-radio-1').click();
    await page.getByTestId('question-save-button').click();
    await expect(page.getByText('1. What is 2 + 2?')).toBeVisible();

    // Add multi-line Coding question (10 marks)
    await page.getByTestId('tab-coding').click();
    await page.getByTestId('add-question-coding').click();
    await page.getByTestId('question-text-input').fill('Sum of integers');
    await page.getByTestId('question-marks-input').fill('10');
    await page.getByTestId('problem-statement-input').fill('Read N then N integers. Print their sum.');
    await page.getByTestId('example-input-0').fill('5\n1 2 3 4 5');
    await page.getByTestId('example-output-0').fill('15');
    await page.getByTestId('testcase-input-0').fill('3\n10 20 30');
    await page.getByTestId('testcase-output-0').fill('60');
    await page.getByTestId('question-save-button').click();
    await expect(page.getByText('1. Sum of integers')).toBeVisible();

    // Reload edit screen to confirm DB persistence of negativeMarking, sections & resultVisibility
    await page.goto(`/hr/exams/${createdExamId}/edit`);
    await expect(page.getByTestId('exam-visibility-select')).toHaveValue('immediate');
    await expect(page.getByTestId('negative-marks-input')).toHaveValue('1.5');
    await expect(page.getByTestId('section-name-0')).toHaveValue('Core Concepts');
    await expect(page.getByTestId('section-time-0')).toHaveValue('15');

    // Back to questions -> Verify ExamQuestions action buttons + Publish
    await page.goto(`/hr/exams/${createdExamId}/questions`);
    await expect(page.getByTestId('edit-exam-details-button')).toBeVisible();
    await expect(page.getByTestId('delete-draft-button')).toBeVisible();
    await page.getByTestId('publish-exam-button').click();
    await expect(page.getByTestId('go-invite-button')).toBeVisible();
    await expect(page.getByTestId('close-exam-button')).toBeVisible();

    // Verify ExamMonitor rules card cleanly renders without demo simulator
    await page.goto(`/hr/exams/${createdExamId}/monitor`);
    await expect(page.getByTestId('rules-card')).toBeVisible();
    await expect(page.getByTestId('simulator-card')).toHaveCount(0);

    // Invite existing candidate and mint direct invitation token
    const invSend = await page.request.post(`/api/exams/${createdExamId}/invitations`, {
      data: { emails: [candEmail] },
    });
    expect(invSend.status()).toBe(201);
    const invList = await page.request.get(`/api/exams/${createdExamId}/invitations`);
    const invId = (await invList.json()).invitations[0]._id;
    const mintRes = await page.request.post(`/api/exams/${createdExamId}/invitations/${invId}/link`);
    expect(mintRes.status()).toBe(200);
    const invUrl = new URL((await mintRes.json()).link).pathname;

    await page.getByTestId('logout-button').click();
    await expect(page.getByTestId('login-form')).toBeVisible();

    // 4. Candidate Login -> Accept Invite -> Start Exam -> Answer MCQ -> Run Code PASS -> Submit -> Verify Auto Score (15)
    await page.getByTestId('login-email').fill(candEmail);
    await page.getByTestId('login-password').fill(candPass);
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('candidate-dashboard')).toBeVisible();
    await expect(page.getByTestId('risk-badge')).toHaveCount(0);

    await page.goto(invUrl);
    await page.getByTestId('accept-invitation-button').click();
    await expect(page.getByTestId('candidate-dashboard')).toBeVisible();

    const examCard = page.getByTestId(`candidate-exam-card-${createdExamId}`);
    await expect(examCard).toBeVisible();
    await examCard.getByTestId('start-exam-button').click();
    await expect(page.getByTestId('exam-instructions-page')).toBeVisible();
    await page.getByTestId('instructions-start-button').click();

    await expect(page.getByTestId('exam-runner')).toBeVisible();
    await page.getByTestId('media-skip-button').click();
    await page.getByTestId('runner-option-1').click(); // Correct MCQ (5 marks)
    await page.getByTestId('runner-next-button').click();

    await expect(page.getByTestId('runner-code-editor')).toBeVisible();
    const jsSolution = "const fs = require('fs'); const nums = fs.readFileSync(0, 'utf8').trim().split(/\\s+/).slice(1).map(Number); console.log(nums.reduce((a, b) => a + b, 0));";
    await page.locator('[data-testid="runner-code-editor"] textarea').fill(jsSolution);
    await page.getByTestId('run-code-button').click();
    await expect(page.getByTestId('code-run-results')).toContainText('Passed 1 / 1');
    await expect(page.getByTestId('code-run-results')).toContainText('PASS');

    await page.getByTestId('submit-exam-button').click();
    await page.getByTestId('submit-confirm-button').click();
    await expect(page.getByTestId('submitted-page')).toBeVisible();
    await expect(page.getByTestId('submitted-summary')).toContainText('15');

    // Logout all devices
    await page.getByTestId('logout-all-button').click();
    await expect(page.getByTestId('login-form')).toBeVisible();

    // 5. HR verifies Results & Coding Comparison Feedback
    await page.getByTestId('login-email').fill(hrEmail);
    await page.getByTestId('login-password').fill(hrPass);
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('hr-dashboard')).toBeVisible();

    await page.goto(`/hr/exams/${createdExamId}/results`);
    await expect(page.getByTestId('exam-results-page')).toBeVisible();
    await page.getByTestId(`result-row-${candEmail}`).click();
    await expect(page.getByTestId('coding-feedback')).toContainText('Passed 1/1 hidden test cases');
  });
});
