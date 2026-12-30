'use strict';

const { appendFile } = require('node:fs/promises');

const title = '[automation] Production synthetic checks failing';
const marker = '<!-- nowtrades-production-synthetics -->';
const legacyMarker = '<!-- eventflow-production-synthetics -->';

// Emit a step-local GitHub Actions output only after the caller persists the complete report.
// No output (setup failure, interruption or reporting error) is unknown, never recovered.
async function publishProbeOutcome(report, outputFile) {
  const { total, passed, failed } = report;
  if (
    ![total, passed, failed].every(value => Number.isSafeInteger(value) && value >= 0) ||
    !total ||
    passed + failed !== total
  ) {
    throw new Error('Incomplete production synthetic report');
  }
  const outcome = failed ? 'failed' : 'passed';
  if (outputFile) {
    await appendFile(outputFile, `probe_outcome=${outcome}\n`, 'utf8');
  }
  return outcome;
}

function isOwnedIncident(issue) {
  if (issue.state !== 'open' || issue.pull_request || issue.user?.login !== 'github-actions[bot]') {
    return false;
  }
  const firstLine = String(issue.body || '').split(/\r?\n/, 1)[0];
  // Preserve issues opened by the previous monitor; never claim a ticket by title alone.
  return firstLine === marker || (firstLine === legacyMarker && issue.title === title);
}

async function updateProductionIncident(github, context, outcome) {
  if (outcome !== 'passed' && outcome !== 'failed') {
    return 'no-sample';
  }

  const { owner, repo } = context.repo;
  const api = github.rest.issues;
  const issues = await github.paginate(api.listForRepo, {
    owner,
    repo,
    state: 'open',
    per_page: 100,
  });
  const existing = issues.find(isOwnedIncident);
  const runUrl = `${context.serverUrl}/${owner}/${repo}/actions/runs/${context.runId}`;

  if (outcome === 'failed') {
    const body = `${marker}\nOne or more read-only NowTrades production checks failed. [Inspect the probe summary](${runUrl}) and the production-synthetics report if available.`;
    if (!existing) {
      await api.create({ owner, repo, title, body });
      return 'opened';
    }
    await api.createComment({ owner, repo, issue_number: existing.number, body });
    return 'updated';
  }

  if (!existing) {
    return 'healthy';
  }
  const target = { owner, repo, issue_number: existing.number };
  await api.createComment({
    ...target,
    body: `${marker}\n[All production checks passed](${runUrl}). Closing this incident.`,
  });
  await api.update({ ...target, state: 'closed', state_reason: 'completed' });
  return 'closed';
}

module.exports = { publishProbeOutcome, updateProductionIncident };
