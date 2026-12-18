#!/usr/bin/env bash
set -euo pipefail
if [ -z "${ISSUE_NUMBER:-}" ]; then
  echo "::error::The lifecycle issue could not be created; refusing a detached remediation PR."
  exit 1
fi

BRANCH="agent-remediation/provider-lifecycle-incident-${ISSUE_NUMBER}"
git config --global user.name "ThanhNguyxnAgent[bot]"
git config --global user.email "296222857+thanhnguyxnagent[bot]@users.noreply.github.com"
git fetch --no-tags origin main
git reset --hard origin/main

if ! python scripts/remove_retired_apis.py --report scripts/shutdown_signals.json --apply --max-delete 25; then
  echo "no_changes=true" >> "$GITHUB_OUTPUT"
  echo "pr_url=" >> "$GITHUB_OUTPUT"
  echo "Automatic lifecycle remediation was withheld; the issue remains open for review."
  exit 0
fi

REMOVED_COUNT=$(python -c "import json; print(json.load(open('scripts/retired_api_summary.json', encoding='utf-8')).get('count', 0))")
echo "removed_count=$REMOVED_COUNT" >> "$GITHUB_OUTPUT"
if [ "$REMOVED_COUNT" -eq 0 ]; then
  echo "no_changes=true" >> "$GITHUB_OUTPUT"
  echo "pr_url=" >> "$GITHUB_OUTPUT"
  exit 0
fi

python scripts/parse_readme.py --readme apis --output site/src/data/apis.json
git add apis/ README.md site/index.html site/src/data/apis.json
if git diff --cached --quiet; then
  echo "::error::Retired API rows were selected but no catalog diff was staged."
  exit 1
fi

git switch -c "$BRANCH"
git commit -m "fix(apis): remove $REMOVED_COUNT explicitly retired API entries"

EXISTING_SHA=$(git ls-remote --heads origin "refs/heads/$BRANCH" | awk '{print $1}')
if [ -n "$EXISTING_SHA" ]; then
  git push --force-with-lease="refs/heads/$BRANCH:$EXISTING_SHA" origin "HEAD:refs/heads/$BRANCH"
else
  git push --set-upstream origin "$BRANCH"
fi

PR_TITLE="fix(apidex): remove $REMOVED_COUNT explicitly retired API entries"
PR_BODY=$(cat <<EOF
## Automated provider-lifecycle remediation

ThanhNguyxnAgent removed **$REMOVED_COUNT** catalog row(s) selected by the successful documentation lifecycle scan.

- Each source returned HTTP 2xx/3xx and contained an explicit current-provider/current-API retirement signal.
- Each documentation URL mapped to exactly one catalog row by API name and canonical documentation URL.
- Shared documentation links, ambiguous rows, legacy notices, external references and inconclusive fetches are not auto-removed.
- The 25-row safety cap applies; API Markdown and generated catalog counts are synchronized.

Workflow run: $GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID

Closes #$ISSUE_NUMBER
EOF
)

ALL_PRS=$(gh pr list --repo "$GITHUB_REPOSITORY" --head "$BRANCH" --state all --json number,state,mergedAt --limit 50)
PR_NUMBER=$(printf '%s' "$ALL_PRS" | jq -r '[.[] | select(.mergedAt == null)][0].number // empty')
if [ -n "$PR_NUMBER" ]; then
  PR_STATE=$(printf '%s' "$ALL_PRS" | jq -r --argjson number "$PR_NUMBER" '.[] | select(.number == $number) | .state')
  if [ "$PR_STATE" = "CLOSED" ]; then gh pr reopen "$PR_NUMBER" --repo "$GITHUB_REPOSITORY"; fi
  gh pr edit "$PR_NUMBER" --repo "$GITHUB_REPOSITORY" --title "$PR_TITLE" --body "$PR_BODY"
else
  gh pr create --repo "$GITHUB_REPOSITORY" --base main --head "$BRANCH" --title "$PR_TITLE" --body "$PR_BODY"
  PR_NUMBER=$(gh pr list --repo "$GITHUB_REPOSITORY" --head "$BRANCH" --state open --json number --jq '.[0].number')
fi

gh label create automated --repo "$GITHUB_REPOSITORY" --color EDEDED --description "Created by automation; assessed by the central Agent" --force
gh label create automerge --repo "$GITHUB_REPOSITORY" --color 0E8A16 --description "Explicitly authorized for Auto-merge after all configured checks pass" --force
gh pr edit "$PR_NUMBER" --repo "$GITHUB_REPOSITORY" --add-label automated --add-label automerge
PR_URL=$(gh pr view "$PR_NUMBER" --repo "$GITHUB_REPOSITORY" --json url --jq .url)
echo "pr_number=$PR_NUMBER" >> "$GITHUB_OUTPUT"
echo "pr_url=$PR_URL" >> "$GITHUB_OUTPUT"
echo "no_changes=false" >> "$GITHUB_OUTPUT"
