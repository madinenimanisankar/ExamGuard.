chrome.storage.local.get(['examActive', 'sessionId']).then((d) => {
  const el = document.getElementById('status');
  if (!el) return;
  if (d.examActive && d.sessionId) {
    el.textContent = 'Monitoring Active Exam';
    el.className = 'pill active';
  }
});
