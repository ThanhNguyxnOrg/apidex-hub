const fs = require('node:fs');

function classifyCoverage(shutdownReport) {
  const shutdownInconclusive = Number(shutdownReport.inconclusive_documentation_links);
  const docsTotal = Number(shutdownReport.total_documentation_links);
  const docsReachable = Number(shutdownReport.reachable_documentation_links);
  const catalogTotal = Number(shutdownReport.catalog_api_count);
  const catalogEndpoints = Number(shutdownReport.catalog_endpoint_count);
  const docsStates = shutdownReport.documentation_status_counts;
  if (![shutdownInconclusive, docsTotal, docsReachable, catalogTotal, catalogEndpoints].every(
    n => Number.isSafeInteger(n) && n >= 0
  ) || !docsTotal || !catalogTotal || catalogEndpoints > catalogTotal ||
      docsReachable + shutdownInconclusive !== docsTotal ||
      !docsStates || Object.values(docsStates).some(n => !Number.isSafeInteger(n) || n < 0) ||
      Object.values(docsStates).reduce((a, b) => a + b, 0) !== docsTotal ||
      (docsStates.reachable || 0) !== docsReachable) {
    throw new Error('Incomplete or inconsistent documentation/coverage report; refusing to publish.');
  }
  return { shutdownInconclusive, docsTotal, docsReachable, catalogTotal, catalogEndpoints, docsStates };
}

function renderDashboard({ shutdownReport, context, env, today = new Date().toISOString().split('T')[0] }) {
  const shutdownSignals = shutdownReport.shutdown_signals || [];
  const shutdownCount = shutdownSignals.length;
  const { shutdownInconclusive, docsTotal, docsReachable, catalogTotal, catalogEndpoints, docsStates } = classifyCoverage(shutdownReport);
  const coverage = (100 * catalogEndpoints / catalogTotal).toFixed(2);
  const legacyNoticeCount = Number(shutdownReport.legacy_notice_count || 0);
  const externalReferenceCount = Number(shutdownReport.out_of_scope_reference_count || 0);
  const shutdownIssueUrl = String(env.SHUTDOWN_ISSUE_URL || '');
  const lifecycleRemediationPr = String(env.LIFECYCLE_REMEDIATION_PR || '');
  const hasBroken = env.HAS_BROKEN === 'true';
  const alreadyResolved = env.ALREADY_RESOLVED === 'true';
  const remediationPr = String(env.REMEDIATION_PR || '');
  const incidentIssueNum = String(env.INCIDENT_ISSUE_NUMBER || '');
  const brokenCount = Number.parseInt(env.BROKEN_COUNT || '0', 10) || 0;
  const okCount = Number.parseInt(env.OK_COUNT || '0', 10) || 0;
  const protectedCount = Number.parseInt(env.PROTECTED_COUNT || '0', 10) || 0;
  const warnCount = Number.parseInt(env.WARN_COUNT || '0', 10) || 0;
  const errCount = Number.parseInt(env.ERR_COUNT || '0', 10) || 0;
  const unknownCount = Number.parseInt(env.UNKNOWN_COUNT || '0', 10) || 0;
  const currentBrokenList = String(env.BROKEN_LIST || '').trim();
  const currentErrorList = String(env.ERROR_LIST || '').trim();
  const currentWarningList = String(env.WARNING_LIST || '').trim();
  const currentUnknownList = String(env.UNKNOWN_LIST || '').trim();
  const currentProtectedList = String(env.PROTECTED_LIST || '').trim();
  const runUrl = `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`;
  const incidentIssueUrl = incidentIssueNum
    ? `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/issues/${incidentIssueNum}`
    : '';

  const reviewCount = protectedCount + warnCount + errCount + unknownCount;
  const checkedEndpoints = okCount + protectedCount + warnCount + errCount + unknownCount + brokenCount;
  const limitedCoverage = catalogEndpoints < catalogTotal || checkedEndpoints !== catalogEndpoints;
  const needsMonitoring = reviewCount > 0 || shutdownInconclusive > 0 || limitedCoverage;
  let dynamicTitle = `🟢 Link Health Status: all recorded API endpoints and documentation links responded successfully (${today})`;
  if (hasBroken && !alreadyResolved && remediationPr) {
    dynamicTitle = `🟠 Link Health Status: API endpoint cleanup PR awaiting checks (${today})`;
  } else if (hasBroken && !alreadyResolved) {
    dynamicTitle = `🔴 Link Health Status: ${brokenCount} confirmed dead API endpoint${brokenCount > 1 ? 's' : ''} detected (${today})`;
  } else if (shutdownCount > 0 && lifecycleRemediationPr) {
    dynamicTitle = '🟠 Link Health Status: provider lifecycle cleanup PR awaiting checks (' + today + ')';
  } else if (shutdownCount > 0) {
    dynamicTitle = '🟣 Link Health Status: ' + shutdownCount + ' provider lifecycle notice(s) need review (' + today + ')';
  } else if (needsMonitoring) {
    dynamicTitle = `🟡 Link Health Status: no confirmed dead endpoints; partial coverage / monitoring (${today})`;
  }

  let shutdownSection = '';
  if (shutdownCount > 0) {
    const signalLines = [];
    shutdownSignals.forEach((item, index) => {
      const names = (item.apis || []).map(api => api.name).join(', ') || 'Unknown API';
      const signal = item.shutdown_signal || {};
      const evidence = String(signal.matched_text || signal.type || 'shutdown language detected')
        .replace(/[`]/g, "'")
        .replace(/[\r\n]+/g, ' ')
        .slice(0, 220);
      signalLines.push((index + 1) + '. **' + names + '** — ' + item.url);
      signalLines.push('   - HTTP ' + (item.status == null ? 'unknown' : item.status) + '; evidence: ' + evidence);
    });
    shutdownSection = '### 🟣 Current-provider/current-API lifecycle notices (' + shutdownCount + ')\n\n' +
      'These signals appear to apply to the catalog provider or its current API. They require maintainer review and are never automatic deletion evidence.\n\n' +
      signalLines.join('\n') + '\n';
    if (shutdownIssueUrl) shutdownSection += '\n**Review issue:** ' + shutdownIssueUrl + '\n';
    if (lifecycleRemediationPr) shutdownSection += '\n**Automated cleanup PR:** ' + lifecycleRemediationPr + ' — waiting for required checks and central Auto-merge.\n';
  } else {
    shutdownSection = '### 🟣 Current-provider/current-API lifecycle notices\n\nNo current-provider/current-API shutdown or retirement notices were detected.\n';
  }
  shutdownSection += '\nInformational legacy API/version notices: **' + legacyNoticeCount + '**. These do not create provider-shutdown incidents.\n';
  shutdownSection += 'Unrelated third-party shutdown references: **' + externalReferenceCount + '**. These are excluded from provider incident counts.\n';
  if (shutdownInconclusive > 0) {
    shutdownSection += '\nDocumentation links with inconclusive fetch results: **' + shutdownInconclusive + '**. These are not treated as shutdown evidence.\n';
  }

  let brokenSection = '';
  if (hasBroken) {
    const brokenLines = currentBrokenList.split('\n').filter(l => l.trim());
    let brokenTable = '| # | URL | Reason |\n|---|---|---|\n';
    brokenLines.forEach((line, i) => {
      const parts = line.split(' | ');
      const url = parts[0] || line;
      const reason = parts.slice(1).join(' | ') || '404';
      brokenTable += `| ${i + 1} | ${url} | ${reason} |\n`;
    });
    if (alreadyResolved) {
      brokenSection += `### ✅ Incident already resolved\n\nThe reported API rows were already absent from main.\n\n<details>\n<summary>🧹 Previously detected ${brokenCount} dead link(s)</summary>\n\n${brokenTable}\n</details>\n`;
    } else if (remediationPr) {
      brokenSection = `### 🧹 Automatic cleanup queued\n\n[Remediation PR](${remediationPr}) removes these confirmed-dead entries. It remains pending until the configured CI checks pass and the central Agent merges it.\n\n${brokenTable}\n`;
    } else {
      brokenSection = `### 💀 Broken Links (${brokenCount})\n\n${brokenTable}\n\n**Action needed:** Check the remediation workflow and incident issue.\n`;
    }
    if (incidentIssueUrl) {
      brokenSection = `**Incident issue:** [#${incidentIssueNum}](${incidentIssueUrl})\n\n` + brokenSection;
    }
  } else {
    brokenSection = `### ✅ No Confirmed Dead API Endpoints\n\nNo endpoint was confirmed dead in this scan. Successful responses: ${okCount}; protected/inconclusive responses: ${protectedCount}; other responses needing review: ${warnCount + errCount + unknownCount}. A protected response does not confirm availability. Documentation URLs are excluded from endpoint health checks.\n`;
  }

  let errorSection = '';
  if (errCount > 0 && currentErrorList) {
    const errorLines = currentErrorList.split('\n').filter(l => l.trim());
    let errorTable = '| # | URL | Status | Note |\n|---|---|---|---|\n';
    errorLines.forEach((line, i) => {
      const parts = line.split(' | ');
      const note = parts.slice(2).join(' | ');
      errorTable += `| ${i + 1} | ${parts[0] || ''} | ${parts[1] || ''} | ${note || ''} |\n`;
    });
    errorSection = `\n### ❌ Server Errors (${errCount})\n\n${errorTable}\n`;
  }

  let warningSection = '';
  if (warnCount > 0 && currentWarningList) {
    const warningLines = currentWarningList.split('\n').filter(l => l.trim());
    let warningTable = '| # | URL | Status | Note |\n|---|---|---|---|\n';
    warningLines.forEach((line, i) => {
      const parts = line.split(' | ');
      const note = parts.slice(2).join(' | ');
      warningTable += `| ${i + 1} | ${parts[0] || ''} | ${parts[1] || ''} | ${note || ''} |\n`;
    });
    warningSection = `\n<details>\n<summary>⚠️ Warnings (${warnCount}) — click to expand</summary>\n\n${warningTable}\n</details>\n`;
  }

  let unknownSection = '';
  if (unknownCount > 0 && currentUnknownList) {
    const unknownLines = currentUnknownList.split('\n').filter(l => l.trim());
    let unknownTable = '| # | URL | Status | Note |\n|---|---|---|---|\n';
    unknownLines.forEach((line, i) => {
      const parts = line.split(' | ');
      const note = parts.slice(2).join(' | ');
      unknownTable += `| ${i + 1} | ${parts[0] || ''} | ${parts[1] || ''} | ${note || ''} |\n`;
    });
    unknownSection = `\n<details>\n<summary>❓ Unknown (${unknownCount}) — click to expand</summary>\n\n${unknownTable}\n</details>\n`;
  }

  let protectedSection = '';
  if (protectedCount > 0 && currentProtectedList) {
    const protectedLines = currentProtectedList.split('\n').filter(l => l.trim());
    let protectedTable = '| # | URL | Status | Note |\n|---|---|---|---|\n';
    protectedLines.forEach((line, i) => {
      const parts = line.split(' | ');
      const note = parts.slice(2).join(' | ');
      protectedTable += `| ${i + 1} | ${parts[0] || ''} | ${parts[1] || ''} | ${note || ''} |\n`;
    });
    protectedSection = `\n<details>\n<summary>🛡️ Protected (${protectedCount}) — click to expand</summary>\n\n${protectedTable}\n</details>\n`;
  }

  const statusIcon = hasBroken && !alreadyResolved
    ? (remediationPr ? '🟠' : '🔴')
    : shutdownCount > 0 ? (lifecycleRemediationPr ? '🟠' : '🟣') : needsMonitoring ? '🟡' : '🟢';
  const statusText = hasBroken && !alreadyResolved
    ? (remediationPr ? 'automatic endpoint cleanup PR awaiting checks' : `${brokenCount} confirmed dead API endpoint${brokenCount > 1 ? 's' : ''} detected`)
    : shutdownCount > 0
      ? (lifecycleRemediationPr ? 'provider lifecycle cleanup PR awaiting checks' : shutdownCount + ' provider lifecycle notice(s) need review')
      : needsMonitoring
        ? 'no confirmed dead endpoints; incomplete coverage or inconclusive results are monitored, not automatic review requests'
        : 'all recorded API endpoints and documentation links responded successfully';

  const lines = [
    '<!-- apidex-link-health-dashboard -->',
    '',
    `## ${statusIcon} Link Health Status: ${statusText}`,
    '',
    `**Last checked**: ${today}`,
    `**Workflow run**: [#${context.runNumber}](${runUrl})`,
    `**Trigger**: \`${context.eventName}\``,
    '',
    '---',
    '',
    '### 📊 Catalog coverage (scan snapshot)',
    '',
    `**Catalog:** ${catalogTotal.toLocaleString('en-US')} entries; ${catalogEndpoints.toLocaleString('en-US')} with a recorded endpoint (${coverage}%).`,
    `**Without a recorded endpoint:** ${(catalogTotal - catalogEndpoints).toLocaleString('en-US')} — endpoint health not verified.`,
    '',
    '### API endpoint health',
    '',
    '| Category | Count | Description |',
    '|---|---|---|',
    `| ✅ Successful HTTP response | ${okCount} | 2xx response; not an authenticated functional test |`,
    `| 🛡️ Protected | ${protectedCount} | HTTP 401/403/418/429 or WAF; availability not confirmed |`,
    `| ⚠️ Warning | ${warnCount} | Timeout/DNS/SSL issues (may be temporary) |`,
    `| ❌ Error | ${errCount} | Server errors (5xx) |`,
    `| ❓ Unknown | ${unknownCount} | Unrecognized status codes (needs review) |`,
    `| 💀 Confirmed dead at scan time | ${brokenCount} | Confirmed 404/410/DNS or parked; resolved incidents are noted below |`,
    '',
    `**Confirmed successful responses**: ${okCount} / ${checkedEndpoints} checked endpoint entries`,
    '',
    '### Documentation reachability (unique URLs)',
    '',
    '| Result | Count |',
    '|---|---:|',
    `| Total documentation URLs checked | ${docsTotal} |`,
    `| Reachable (2xx, no detected challenge) | ${docsReachable} |`,
    `| Access restricted / WAF | ${docsStates.access_restricted || 0} |`,
    `| Not found (404/410) | ${docsStates.not_found || 0} |`,
    `| Server error | ${docsStates.server_error || 0} |`,
    `| Network / timeout / TLS / DNS | ${docsStates.network_error || 0} |`,
    `| Parked / suspended page | ${docsStates.parked_or_suspended || 0} |`,
    `| Unsafe URL (blocked) | ${docsStates.unsafe_url || 0} |`,
    `| Other HTTP result | ${docsStates.other_http || 0} |`,
    `| Total inconclusive or unsuccessful | ${shutdownInconclusive} |`,
    '',
    'Documentation results are not API availability or deletion evidence; the scheduled scan retries these URLs. Only scoped lifecycle notices or confirmed endpoint incidents enter remediation.',
    '',
    '### Lifecycle signals',
    '',
    '| Signal | Count |',
    '|---|---:|',
    `| Current-provider / current-API | ${shutdownCount} |`,
    `| Legacy version (informational) | ${legacyNoticeCount} |`,
    `| Unrelated third-party reference | ${externalReferenceCount} |`,
    `**Protected / inconclusive endpoints**: ${protectedCount} endpoint(s); these do not count as confirmed healthy`,
    '',
    '---',
    '',
    shutdownSection,
    brokenSection,
    errorSection,
    warningSection,
    unknownSection,
    protectedSection,
    '',
    '---',
    '',
    '### 📋 How This Works',
    '',
    '- 🔄 This report is **automatically updated daily** at 00:00 UTC in GitHub Discussions',
    '- 🛡️ API endpoints with access protection (401/403/429) are reported as protected/inconclusive, never as dead.',
    '- 💀 Only confirmed 404/410 and dead-DNS URLs in the explicit API Endpoint column can enter the automated cleanup PR; documentation URLs never trigger API removal.',
    '- 🟣 Current-provider/current-API retirement signals create a focused bot PR only when a successful documentation fetch maps unambiguously to one catalog row. The central Agent merges after required checks; the linked issue closes on merge. Ambiguous/shared docs remain open for review.',
    '- ❌ Server errors (5xx) may be temporary outages',
    '- ⚠️ Warnings include SSL/timeout issues that are often transient',
    `- 📦 Full report available as [workflow artifact](${runUrl})`,
    '',
    `> *Last updated by [Link Checker workflow](${runUrl}) on ${today}*`
  ];
  const body = lines.join('\n');
  return { title: dynamicTitle, body };
}

async function updateDashboard({ github, context, env = process.env }) {
  let shutdownReport;
  try {
    shutdownReport = JSON.parse(fs.readFileSync(env.SHUTDOWN_REPORT_PATH, 'utf8'));
  } catch (error) {
    throw new Error('The documentation shutdown report is missing or invalid: ' + error.message);
  }
  const { title, body } = renderDashboard({ shutdownReport, context, env });

  const ANNOUNCEMENTS_CAT_ID = 'DIC_kwDOSWlqhM4C8fwq';
  const findQuery = `
    query($owner: String!, $name: String!, $catId: ID!) {
      repository(owner: $owner, name: $name) {
        id
        discussions(last: 100, categoryId: $catId) {
          nodes {
            id
            number
            title
            url
            body
          }
        }
      }
    }
  `;
  const result = await github.graphql(findQuery, {
    owner: context.repo.owner,
    name: context.repo.repo,
    catId: ANNOUNCEMENTS_CAT_ID
  });

  const discussions = result.repository.discussions.nodes || [];
  const targetDiscussion = discussions.find(d => String(d.body || '').includes('<!-- apidex-link-health-dashboard -->')) || discussions.find(d =>
    d.title.includes('Link Health Status') || d.title.includes('Live Dashboard')
  );

  if (targetDiscussion) {
    const updateMutation = `
      mutation($id: ID!, $title: String!, $body: String!) {
        updateDiscussion(input: { discussionId: $id, title: $title, body: $body }) {
          discussion {
            id
            url
          }
        }
      }
    `;
    await github.graphql(updateMutation, {
      id: targetDiscussion.id,
      title,
      body: body
    });
    console.log(`Updated Discussion #${targetDiscussion.number}: ${targetDiscussion.url}`);
  } else {
    const createMutation = `
      mutation($repoId: ID!, $catId: ID!, $title: String!, $body: String!) {
        createDiscussion(input: { repositoryId: $repoId, categoryId: $catId, title: $title, body: $body }) {
          discussion {
            id
            number
            url
          }
        }
      }
    `;
    const createRes = await github.graphql(createMutation, {
      repoId: result.repository.id,
      catId: ANNOUNCEMENTS_CAT_ID,
      title,
      body: body
    });
    console.log(`Created Discussion #${createRes.createDiscussion.discussion.number}: ${createRes.createDiscussion.discussion.url}`);
  }
}

module.exports = { updateDashboard, renderDashboard };
