#!/usr/bin/env bash
set -euo pipefail
echo "=== STAGE 1: Fast CLI Check ==="
python scripts/check_links.py > scripts/output.txt 2>&1 || {
  cat scripts/output.txt
  echo "::error::Stage 1 link check failed; refusing to publish a healthy report."
  exit 1
}
cat scripts/output.txt

echo "=== STAGE 2: Playwright Verification ==="
python scripts/verify_links_playwright.py > scripts/verify_output.txt 2>&1 || {
  cat scripts/verify_output.txt
  echo "::error::Stage 2 verification failed; refusing to publish a healthy report."
  exit 1
}
cat scripts/verify_output.txt

if [ ! -s scripts/link_check_report.txt ] || [ ! -s scripts/results.json ]; then
  echo "::error::Link checker did not produce the final report and results.json."
  exit 1
fi

python scripts/export_health_outputs.py \
  --results scripts/results.json \
  --reports-dir scripts \
  --output "$GITHUB_OUTPUT"
