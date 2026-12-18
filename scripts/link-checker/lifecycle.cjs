const fs = require('node:fs');

async function closeSupersededReview({ github, context }) {
  const marker = '<!-- apidex-provider-shutdown-review -->';
  const issues = await github.paginate(github.rest.issues.listForRepo, {
    owner: context.repo.owner, repo: context.repo.repo, state: 'open', per_page: 100
  });
  const obsolete = issues.filter(issue =>
    !issue.pull_request && String(issue.body || '').includes(marker)
  );
  for (const issue of obsolete) {
    await github.rest.issues.createComment({
      owner: context.repo.owner, repo: context.repo.repo, issue_number: issue.number,
      body: 'This broad-match provider-shutdown report has been superseded by the scoped lifecycle classifier. Legacy API/version notices and unrelated third-party shutdown references are now tracked separately and no longer create provider-shutdown incidents. Current-provider/current-API notices, when present, are reported in a new lifecycle review issue. No catalog rows were deleted.'
    });
    await github.rest.issues.update({
      owner: context.repo.owner, repo: context.repo.repo, issue_number: issue.number,
      state: 'closed', state_reason: 'completed'
    });
    console.log('Closed superseded provider shutdown issue #' + issue.number);
  }
}

async function upsertReview({ github, context, core, env = process.env }) {
  const report = JSON.parse(fs.readFileSync(env.SHUTDOWN_REPORT_PATH, 'utf8'));
  const signals = report.shutdown_signals || [];
  if (!signals.length) {
    core.setOutput('issue_number', '');
    core.setOutput('issue_url', '');
    return;
  }

  const marker = '<!-- apidex-provider-lifecycle-review-v2 -->';
  const runUrl = context.serverUrl + '/' + context.repo.owner + '/' + context.repo.repo + '/actions/runs/' + context.runId;
  const lines = [
    marker,
    '',
    '## Current-provider / current-API lifecycle notice(s)',
    '',
    'The scoped documentation monitor found explicit retirement or shutdown language for a current catalog API. Eligible one-to-one matches enter automated remediation through a focused bot PR; ambiguous matches remain open for maintainer review.',
    '',
    'Legacy API/version notices and unrelated third-party service references are classified separately. Automatic remediation requires a successful documentation fetch, an explicit current-API signal, and exactly one matching catalog row. Shared documentation pages and inconclusive fetches are never auto-deleted.',
    '',
    '**Workflow run:** [#' + context.runNumber + '](' + runUrl + ')',
    '',
    '**Informational legacy notices:** ' + Number(report.legacy_notice_count || 0),
    '**Unrelated third-party references:** ' + Number(report.out_of_scope_reference_count || 0),
    ''
  ];

  for (const item of signals) {
    const names = (item.apis || []).map(api => api.name).join(', ') || 'Unknown API';
    const signal = item.shutdown_signal || {};
    const evidence = String(signal.matched_text || signal.type || 'shutdown language detected')
      .replace(/[`]/g, "'")
      .replace(/[\r\n]+/g, ' ')
      .slice(0, 220);
    lines.push('- **' + names + '**');
    lines.push('  - Documentation: ' + item.url);
    lines.push('  - HTTP status: ' + (item.status == null ? 'unknown' : item.status));
    lines.push('  - Detected notice: "' + evidence + '"');
    lines.push('');
  }

  lines.push('### Informational legacy API/version notices');
  lines.push('');
  for (const item of (report.legacy_notices || [])) {
    const names = (item.apis || []).map(api => api.name).join(', ') || 'Unknown API';
    const signal = item.shutdown_signal || {};
    lines.push('- **' + names + '** — ' + item.url + ' — ' + String(signal.matched_text || signal.type || 'legacy notice'));
  }
  if (!(report.legacy_notices || []).length) lines.push('- None detected.');
  lines.push('');
  lines.push('### Unrelated third-party references excluded from provider incident count');
  lines.push('');
  for (const item of (report.out_of_scope_references || [])) {
    const names = (item.apis || []).map(api => api.name).join(', ') || 'Unknown API';
    const signal = item.shutdown_signal || {};
    lines.push('- **' + names + '** — ' + item.url + ' — ' + String(signal.subject || signal.matched_text || signal.type || 'external reference'));
  }
  if (!(report.out_of_scope_references || []).length) lines.push('- None detected.');
  lines.push('');
  lines.push('No catalog rows were deleted by this documentation scan. Confirm the provider announcement and exact API lifecycle before changing the catalog; any deletion must use the normal focused cleanup PR and CI validation process.');
  const body = lines.join('\n');
  const title = '🟣 Provider lifecycle review: ' + signals.length + ' current API/provider signal(s)';
  const openIssues = await github.paginate(github.rest.issues.listForRepo, {
    owner: context.repo.owner,
    repo: context.repo.repo,
    state: 'open',
    per_page: 100
  });
  const existing = openIssues.find(issue =>
    !issue.pull_request && String(issue.body || '').includes(marker)
  );

  const response = existing
    ? await github.rest.issues.update({
        owner: context.repo.owner,
        repo: context.repo.repo,
        issue_number: existing.number,
        title,
        body
      })
    : await github.rest.issues.create({
        owner: context.repo.owner,
        repo: context.repo.repo,
        title,
        body,
      });

  core.setOutput('issue_number', String(response.data.number));
  core.setOutput('issue_url', response.data.html_url);
}

async function reportRemediation({ github, context, env = process.env }) {
  const issueNumber = Number.parseInt(env.ISSUE_NUMBER || '0', 10);
  if (!issueNumber) return;
  const marker = '<!-- apidex-lifecycle-remediation-status -->';
  const prUrl = String(env.PR_URL || '').trim();
  const body = prUrl
    ? [
        marker,
        '',
        '### 🤖 Automated remediation PR created',
        '',
        'A focused bot PR is ready: ' + prUrl,
        '',
        'The PR includes a Closes reference. The central Agent will merge it only after all required checks pass; GitHub then closes this issue.'
      ].join('\n')
    : [
        marker,
        '',
        '### ⚠️ Automatic remediation withheld',
        '',
        'No catalog rows were changed. The documentation signal could not be mapped safely to exactly one API row, or its evidence was inconclusive. This issue remains open for maintainer review.'
      ].join('\n');
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner: context.repo.owner,
    repo: context.repo.repo,
    issue_number: issueNumber,
    per_page: 100
  });
  const existing = comments.find(comment =>
    String(comment.body || '').includes(marker) &&
    String(comment.user?.login || '').toLowerCase() === 'thanhnguyxnagent[bot]'
  );
  if (existing) {
    await github.rest.issues.updateComment({
      owner: context.repo.owner,
      repo: context.repo.repo,
      comment_id: existing.id,
      body
    });
  } else {
    await github.rest.issues.createComment({
      owner: context.repo.owner,
      repo: context.repo.repo,
      issue_number: issueNumber,
      body
    });
  }
}

async function closeResolvedReview({ github, context }) {
  const marker = '<!-- apidex-provider-lifecycle-review-v2 -->';
  const issues = await github.paginate(github.rest.issues.listForRepo, {
    owner: context.repo.owner,
    repo: context.repo.repo,
    state: 'open',
    per_page: 100
  });
  const resolved = issues.filter(issue =>
    !issue.pull_request && String(issue.body || '').includes(marker)
  );

  for (const issue of resolved) {
    await github.rest.issues.createComment({
      owner: context.repo.owner,
      repo: context.repo.repo,
      issue_number: issue.number,
      body: [
        '### ✅ Provider lifecycle review resolved',
        '',
        'A successful documentation scan found no remaining current-provider/current-API lifecycle signals. Historical API notices and unrelated third-party references remain informational. No automatic catalog deletion was performed by the scan.'
      ].join('\n')
    });
    await github.rest.issues.update({
      owner: context.repo.owner,
      repo: context.repo.repo,
      issue_number: issue.number,
      state: 'closed',
      state_reason: 'completed'
    });
    console.log('Closed resolved provider lifecycle review issue #' + issue.number);
  }
}

module.exports = { closeSupersededReview, upsertReview, reportRemediation, closeResolvedReview };
