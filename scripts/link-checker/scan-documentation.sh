#!/usr/bin/env bash
set -euo pipefail
python scripts/check_shutdown_signals.py --output scripts/shutdown_signals.json
SIGNAL_COUNT=$(python -c "import json; print(json.load(open('scripts/shutdown_signals.json', encoding='utf-8')).get('shutdown_signal_count', 0))")
INCONCLUSIVE_COUNT=$(python -c "import json; print(json.load(open('scripts/shutdown_signals.json', encoding='utf-8')).get('inconclusive_documentation_links', 0))")
echo "signal_count=$SIGNAL_COUNT" >> "$GITHUB_OUTPUT"
echo "inconclusive_count=$INCONCLUSIVE_COUNT" >> "$GITHUB_OUTPUT"
