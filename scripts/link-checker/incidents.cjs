const fs = require('node:fs');

async function cancelPendingCleanup({ github, context, env = process.env }) {
  const { owner, repo } = context.repo;
  const repository = `${owner}/${repo}`;
  const reviewCount =
    Number.parseInt(env.PROTECTED_COUNT, 10) +
    Number.parseInt(env.WARN_COUNT, 10) +
    Number.parseInt(env.ERR_COUNT, 10) +
    Number.parseInt(env.UNKNOWN_COUNT, 10);
  const openPrs = await github.paginate(github.rest.pulls.list, {
    owner, repo, state: 'open', per_page: 100
  });
  const pending = openPrs.filter(pr =>
    pr.base?.ref === 'main' &&
    pr.head?.ref?.startsWith('agent-remediation/dead-api-incident-') &&
    pr.head?.repo?.full_name === repository &&
    String(pr.user?.login || '').toLowerCase() === 'thanhnguyxnagent[bot]'
  );

  for (const pr of pending) {
    try {
      await github.graphql(
        'mutation($pullRequestId: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId }) { pullRequest { id } } }',
        { pullRequestId: pr.node_id }
      );
    } catch (error) {
      console.log(`No active native Auto-merge to cancel for #${pr.number}: ${error.message}`);
    }
    try {
      await github.rest.issues.removeLabel({
        owner, repo, issue_number: pr.number, name: 'automerge'
      });
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    if (reviewCount > 0) {
      await github.rest.issues.createComment({
        owner, repo, issue_number: pr.number,
        body: `The latest successful scan found no endpoint that remains confirmed dead, but ${reviewCount} other endpoint result(s) are inconclusive or need review. Auto-merge and the \`automerge\` label have been removed. This PR is left open for maintainer review; no deletion will be merged automatically.`
      });
      console.log(`Disabled automatic deletion for #${pr.number}; inconclusive scan results require manual review.`);
      continue;
    }

    await github.rest.pulls.update({
      owner, repo, pull_number: pr.number, state: 'closed'
    });

    const issueMatch = String(pr.body || '').match(/Closes\s+#(\d+)/i);
    if (issueMatch) {
      const issueNumber = Number(issueMatch[1]);
      const { data: issue } = await github.rest.issues.get({ owner, repo, issue_number: issueNumber });
      if (issue.state === 'open') {
        await github.rest.issues.createComment({
          owner, repo, issue_number: issueNumber,
          body: `The latest successful Link Checker scan found no catalog URLs that remain confirmed dead. The pending deletion PR #${pr.number} has been closed and its \`automerge\` opt-in removed, so a recovered or inconclusive URL is retained.`
        });
        await github.rest.issues.update({
          owner, repo, issue_number: issueNumber, state: 'closed', state_reason: 'completed'
        });
      }
    }
    console.log(`Closed stale remediation PR #${pr.number}; no deletion candidates remain confirmed dead.`);
  }
}

async function createIncident({ github, context, core, env = process.env }) {
  const today = new Date().toISOString().split('T')[0];
  const count = Number.parseInt(env.BROKEN_COUNT || '0', 10) || 0;
  const list = String(env.BROKEN_LIST || '').trim();
  const marker = '<!-- link-checker-incident -->';
  const runUrl = `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`;
  let table = '| # | URL | Reason |\n|---|---|---|\n';
  list.split('\n').filter(line => line.trim()).forEach((line, index) => {
    const parts = line.split(' | ');
    table += `| ${index + 1} | ${parts[0] || line} | ${parts.slice(1).join(' | ') || 'Confirmed dead URL'} |\n`;
  });
  const body = [
    marker, '', `## 🔴 ${count} Confirmed Dead API Endpoint(s)`, '',
    `**Detected**: ${today}`, `**Run**: [#${context.runNumber}](${runUrl})`, '',
    table, '',
    'Only confirmed HTTP 404/410 or dead-DNS URLs from explicit API Endpoint cells are eligible for deletion, with the existing 500-row cap. Documentation URLs, developer portals and company websites are never probed or deleted as API evidence. 401/403/429, 5xx, timeouts, TLS failures, warnings and unknown statuses are never removed.',
    '',
    'A bot pull request will remove these entries. This incident remains open until that PR passes all configured checks and merges.'
  ].join('\n');
  const issues = await github.paginate(github.rest.issues.listForRepo, {
    owner: context.repo.owner, repo: context.repo.repo, state: 'open',
    per_page: 100
  });
  const existing = issues.filter(issue => !issue.pull_request).filter(issue =>
    (issue.body || '').includes(marker) ||
    /^🔴 Incident: \d+ (?:confirmed dead link|broken link)/i.test(issue.title || '')
  ).sort((a, b) => Date.parse(b.updated_at || '') - Date.parse(a.updated_at || ''))[0];
  const title = `🔴 Incident: ${count} confirmed dead API endpoint${count === 1 ? '' : 's'} detected (${today})`;
  const response = existing
    ? await github.rest.issues.update({ owner: context.repo.owner, repo: context.repo.repo, issue_number: existing.number, title, body })
    : await github.rest.issues.create({ owner: context.repo.owner, repo: context.repo.repo, title, body });
  core.setOutput('issue_number', response.data.number);
  core.setOutput('issue_url', response.data.html_url);
}

async function closeIncident({ github, context, env = process.env }) {
  const issueNumber = parseInt(env.ISSUE_NUMBER);
  if (!issueNumber) return;
  let summary = 'The reported API rows were already absent from the latest main branch.';
  try {
    if (fs.existsSync('scripts/removed_summary.md')) summary = fs.readFileSync('scripts/removed_summary.md', 'utf8');
  } catch (error) { console.log('Could not read summary', error); }
  await github.rest.issues.createComment({
    owner: context.repo.owner, repo: context.repo.repo, issue_number: issueNumber,
    body: `### ✅ Incident Resolved\n\nNo matching dead API rows remain in the latest main branch, so no PR was necessary.\n\n${summary}`
  });
  await github.rest.issues.update({
    owner: context.repo.owner, repo: context.repo.repo, issue_number: issueNumber,
    state: 'closed', state_reason: 'completed'
  });
}

module.exports = { cancelPendingCleanup, createIncident, closeIncident };
