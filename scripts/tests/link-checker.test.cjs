const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { renderDashboard, updateDashboard } = require('../link-checker/dashboard.cjs');
const { cancelPendingCleanup, createIncident } = require('../link-checker/incidents.cjs');
const { upsertReview, reportRemediation } = require('../link-checker/lifecycle.cjs');

const context = {
  repo: { owner: 'example', repo: 'catalog' },
  serverUrl: 'https://github.com',
  runId: 123,
  runNumber: 4,
  eventName: 'schedule'
};
const completeReport = {
  shutdown_signals: [],
  inconclusive_documentation_links: 0,
  total_documentation_links: 1,
  reachable_documentation_links: 1,
  catalog_api_count: 1,
  catalog_endpoint_count: 1,
  documentation_status_counts: { reachable: 1 }
};

function writeReport(t, report) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apidex-link-checker-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'report.json');
  fs.writeFileSync(file, JSON.stringify(report));
  return file;
}

test('dashboard distinguishes healthy, incomplete coverage, and pending cleanup', () => {
  const render = (shutdownReport, env) => renderDashboard({ shutdownReport, context, env, today: '2026-01-01' });
  const healthy = render(completeReport, { OK_COUNT: '1' });
  assert.match(healthy.title, /^🟢 .*2026-01-01/);
  assert.match(healthy.body, /Confirmed successful responses\*\*: 1 \/ 1/);
  assert.match(render({ ...completeReport, catalog_api_count: 2 }, { OK_COUNT: '1' }).title, /^🟡/);

  const pending = render(completeReport, {
    HAS_BROKEN: 'true', BROKEN_COUNT: '1',
    BROKEN_LIST: 'https://example.org/api | 410',
    REMEDIATION_PR: 'https://github.com/example/catalog/pull/2'
  });
  assert.match(pending.title, /^🟠/);
  assert.match(pending.body, /https:\/\/example.org\/api \| 410/);
  assert.match(pending.body, /pull\/2/);
});

test('dashboard refuses to publish inconsistent documentation counts', async (t) => {
  const file = writeReport(t, { ...completeReport, documentation_status_counts: { reachable: 0 } });
  const graphql = t.mock.fn();
  await assert.rejects(
    updateDashboard({ github: { graphql }, context, env: { SHUTDOWN_REPORT_PATH: file } }),
    /Incomplete or inconsistent documentation/
  );
  assert.equal(graphql.mock.callCount(), 0);
});

test('incident reuses an open issue and exposes its number and URL', async (t) => {
  const update = t.mock.fn(async () => ({ data: { number: 10, html_url: 'https://example.org/10' } }));
  const create = t.mock.fn();
  const setOutput = t.mock.fn();
  await createIncident({
    context, core: { setOutput }, env: { BROKEN_COUNT: '1', BROKEN_LIST: 'https://example.org/api | 404' },
    github: {
      paginate: async () => [{ number: 10, body: '<!-- link-checker-incident -->' }],
      rest: { issues: { update, create } }
    }
  });
  assert.equal(create.mock.callCount(), 0);
  assert.equal(update.mock.calls[0].arguments[0].issue_number, 10);
  assert.match(update.mock.calls[0].arguments[0].body, /https:\/\/example.org\/api \| 404/);
  assert.deepEqual(setOutput.mock.calls.map(call => call.arguments), [
    ['issue_number', 10], ['issue_url', 'https://example.org/10']
  ]);
});

test('inconclusive results disable only the same-repository bot cleanup without closing it', async (t) => {
  const cleanup = {
    number: 7, node_id: 'pr7', base: { ref: 'main' },
    head: { ref: 'agent-remediation/dead-api-incident-1', repo: { full_name: 'example/catalog' } },
    user: { login: 'thanhnguyxnagent[bot]' }
  };
  const graphql = t.mock.fn();
  const removeLabel = t.mock.fn();
  const createComment = t.mock.fn();
  const update = t.mock.fn();
  await cancelPendingCleanup({
    context, env: { PROTECTED_COUNT: '1', WARN_COUNT: '0', ERR_COUNT: '0', UNKNOWN_COUNT: '0' },
    github: {
      graphql,
      paginate: async () => [cleanup, { ...cleanup, number: 8, user: { login: 'someone-else' } }],
      rest: { pulls: { update }, issues: { removeLabel, createComment } }
    }
  });
  assert.deepEqual(graphql.mock.calls[0].arguments[1], { pullRequestId: 'pr7' });
  assert.deepEqual(removeLabel.mock.calls.map(call => call.arguments[0].issue_number), [7]);
  assert.match(createComment.mock.calls[0].arguments[0].body, /left open for maintainer review/);
  assert.equal(update.mock.callCount(), 0);
});

test('lifecycle review separates current signals from informational notices and reports withheld cleanup', async (t) => {
  const file = writeReport(t, {
    shutdown_signals: [{
      apis: [{ name: 'Current API' }], url: 'https://example.org/docs', status: 200,
      shutdown_signal: { matched_text: 'Retiring the current API' }
    }],
    legacy_notice_count: 1,
    legacy_notices: [{ apis: [{ name: 'Legacy API' }], url: 'https://example.org/legacy' }]
  });
  const create = t.mock.fn(async () => ({ data: { number: 21, html_url: 'https://example.org/21' } }));
  const setOutput = t.mock.fn();
  const createComment = t.mock.fn();
  const github = { paginate: async () => [], rest: { issues: { create, createComment } } };
  await upsertReview({ github, context, core: { setOutput }, env: { SHUTDOWN_REPORT_PATH: file } });
  const issue = create.mock.calls[0].arguments[0];
  assert.match(issue.title, /1 current API\/provider signal/);
  assert.match(issue.body, /Retiring the current API/);
  assert.match(issue.body, /Informational legacy API\/version notices[\s\S]+Legacy API/);
  assert.deepEqual(setOutput.mock.calls[0].arguments, ['issue_number', '21']);

  await reportRemediation({ github, context, env: { ISSUE_NUMBER: '21' } });
  assert.match(createComment.mock.calls[0].arguments[0].body, /Automatic remediation withheld/);
  assert.equal(createComment.mock.calls[0].arguments[0].issue_number, 21);
});
