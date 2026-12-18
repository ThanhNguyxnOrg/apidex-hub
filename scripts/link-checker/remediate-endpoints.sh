#!/usr/bin/env bash
set -euo pipefail
if [ -z "${ISSUE_NUMBER:-}" ]; then
  echo "::error::The incident issue could not be created or found; refusing to create a detached remediation branch."
  exit 1
fi
BRANCH="agent-remediation/dead-api-incident-${ISSUE_NUMBER}"
git config --global user.name "ThanhNguyxnAgent[bot]"
git config --global user.email "296222857+thanhnguyxnagent[bot]@users.noreply.github.com"
git fetch --no-tags origin main
git reset --hard origin/main

python scripts/remove_dead_links.py --report scripts/broken_urls.txt --apply --max-delete 500
REMOVED_COUNT=$(python -c "import json; print(json.load(open('scripts/removed_summary.json', encoding='utf-8')).get('count', 0))")
echo "removed_count=$REMOVED_COUNT" >> "$GITHUB_OUTPUT"
if [ "$REMOVED_COUNT" -eq 0 ]; then
  echo "no_changes=true" >> "$GITHUB_OUTPUT"
  exit 0
fi

python scripts/parse_readme.py --readme apis --output site/src/data/apis.json
git add apis/ README.md site/index.html site/src/data/apis.json
if git diff --cached --quiet; then
  echo "::error::Dead rows were reported but no catalog diff was staged. Incident remains open."
  exit 1
fi
git switch -c "$BRANCH"
git commit -m "fix(apis): auto-remove $REMOVED_COUNT confirmed dead API entries"

EXISTING_SHA=$(git ls-remote --heads origin "refs/heads/$BRANCH" | awk '{print $1}')
if [ -n "$EXISTING_SHA" ]; then
  git push --force-with-lease="refs/heads/$BRANCH:$EXISTING_SHA" origin "HEAD:refs/heads/$BRANCH"
else
  git push --set-upstream origin "$BRANCH"
fi

PR_TITLE="chore(apidex): auto-remove $REMOVED_COUNT confirmed dead API entries"
PR_BODY=$(cat <<EOF
## Automated confirmed-dead API cleanup

ThanhNguyxnAgent removed **$REMOVED_COUNT** catalog rows selected by the Link Checker’s confirmed-dead report.

- Only confirmed HTTP 404/410 or dead-DNS URLs are candidates.
- 401/403/429, 5xx, timeouts, TLS failures, warnings and unknown statuses are not deleted.
- The existing \`--max-delete 500\` safety cap remains in force.
- API Markdown, README and website data are regenerated together.
- Central Auto-merge requires applicable link-check, Markdown lint and website build checks to succeed.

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
