"""Pure helpers for safe validation of APIDex API catalog pull requests."""

from __future__ import annotations

import re
import subprocess
from collections import Counter
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

_API_LINK_RE = re.compile(r"\[[^\]]+\]\((https?://[^)]+)\)", re.IGNORECASE)


def find_repository_root(start: Path) -> Path:
    """Find the Git repository root from a file or nested working directory."""
    current = Path(start).resolve()
    if current.is_file():
        current = current.parent
    for candidate in (current, *current.parents):
        if (candidate / ".git").exists():
            return candidate
    raise RuntimeError(f"Could not locate a Git repository above {start}")


def _git(root: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", *args],
        cwd=root,
        check=False,
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        detail = result.stderr.strip() or result.stdout.strip() or "unknown Git error"
        raise RuntimeError(f"Git command failed ({' '.join(args)}): {detail}")
    return result.stdout


def read_pr_diff(base_ref: str, head_ref: str, repo_root: Path) -> tuple[list[str], str]:
    """Read changed API files and their diff, independent of the caller's CWD."""
    if not base_ref or not head_ref:
        raise RuntimeError("Both base and head commit refs are required for PR validation")
    root = find_repository_root(Path(repo_root))
    for ref_name, ref in (("base", base_ref), ("head", head_ref)):
        resolved = _git(root, "rev-parse", "--verify", f"{ref}^{{commit}}").strip()
        if not re.fullmatch(r"[0-9a-fA-F]{40,64}", resolved):
            raise RuntimeError(f"The PR {ref_name} ref did not resolve to a commit: {ref}")

    merge_base = _git(root, "merge-base", base_ref, head_ref).strip()
    if not re.fullmatch(r"[0-9a-fA-F]{40,64}", merge_base):
        raise RuntimeError('The PR base and head do not have a valid merge base')
    # Match GitHub's PR diff semantics: ignore base-only commits added after the head forked.
    paths_text = _git(root, "diff", "--name-only", merge_base, head_ref, "--", "apis/")
    paths = sorted(path for path in paths_text.splitlines() if path.startswith("apis/"))
    diff = _git(root, "diff", "--no-ext-diff", "--unified=0", merge_base, head_ref, "--", "apis/")
    return paths, diff


def normalize_url(url: str) -> str:
    """Normalize URL host and trailing slash without discarding meaningful queries."""
    try:
        parts = urlsplit(url.strip())
        if parts.scheme.lower() not in {"http", "https"} or not parts.hostname:
            return url.strip()
        host = parts.hostname.lower()
        port = parts.port
        if port and not ((parts.scheme.lower() == "https" and port == 443) or (parts.scheme.lower() == "http" and port == 80)):
            host = f"{host}:{port}"
        if parts.username or parts.password:
            return url.strip()
        path = parts.path.rstrip("/")
        normalized_path = path or "/"
        if normalized_path != "/":
            normalized_path = normalized_path.rstrip("/")
        return urlunsplit((parts.scheme.lower(), host, normalized_path, parts.query, ""))
    except ValueError:
        return url.strip()


def removal_validation_key(url: str) -> str:
    """Normalize host identity while preserving non-root path trailing slashes.

    Removal candidates are fetched independently. `/api` and `/api/` may
    have different server behavior, so both variants must be revalidated.
    """
    try:
        parts = urlsplit(url.strip())
        scheme = parts.scheme.lower()
        if scheme not in {"http", "https"} or not parts.hostname:
            return url.strip()
        if parts.username or parts.password:
            return url.strip()
        host = parts.hostname.lower()
        port = parts.port
        if port and not ((scheme == "https" and port == 443) or (scheme == "http" and port == 80)):
            host = f"{host}:{port}"
        return urlunsplit((scheme, host, parts.path or "/", parts.query, ""))
    except ValueError:
        return url.strip()



def select_pr_urls_to_validate(
    added_urls: list[str],
    removed_urls: list[str],
    *,
    validate_removals: bool = False,
) -> tuple[list[str], list[str]]:
    """Select unique added URLs and, for automated cleanup PRs, unique removed URLs.

    A URL that is also added in the same PR is validated as an addition, not
    treated as a deletion candidate. This keeps moves/replacements fail-closed.
    """
    selected_added: list[str] = []
    added_keys: set[str] = set()
    for url in added_urls:
        key = normalize_url(url)
        if key and key not in added_keys:
            selected_added.append(url)
            added_keys.add(key)

    if not validate_removals:
        return selected_added, []

    # Exclude only the exact URL path variant added by this PR. A trailing
    # slash is retained here because each removed variant must be rechecked.
    added_removal_keys = {removal_validation_key(url) for url in added_urls}
    selected_removed: list[str] = []
    seen_removed: set[str] = set()
    for url in removed_urls:
        key = removal_validation_key(url)
        if key and key not in added_removal_keys and key not in seen_removed:
            selected_removed.append(url)
            seen_removed.add(key)
    return selected_added, selected_removed


def _split_table_row(line: str) -> list[str] | None:
    stripped = line.strip()
    if not (stripped.startswith("|") and stripped.endswith("|")):
        return None
    return [cell.strip() for cell in re.split(r"(?<!\\)\|", stripped[1:-1])]


def _is_separator_row(cells: list[str]) -> bool:
    return bool(cells) and all(re.fullmatch(r":?-{3,}:?", cell.replace(" ", "")) for cell in cells)


def _parse_data_row(line: str) -> tuple[str | None, str | None]:
    """Return API Endpoint when present; otherwise return the documentation URL."""
    cells = _split_table_row(line)
    if cells is None:
        return None, None
    if cells and cells[0].strip("* ").lower() in {"api name", "name"}:
        return None, None
    if _is_separator_row(cells):
        return None, None
    if not cells or not cells[0] or cells[0].startswith("---"):
        return None, None
    if len(cells) not in (5, 6):
        return None, f"Expected 5 legacy or 6 canonical table columns, found {len(cells)}: {line.strip()}"

    if len(cells) == 5:
        link_cell = cells[4]
    else:
        link_cell = cells[4] if _API_LINK_RE.search(cells[4]) else cells[5]

    match = _API_LINK_RE.search(link_cell)
    if not match:
        column = "the fifth documentation cell" if len(cells) == 5 else "the endpoint or documentation cell"
        return None, f"Missing official HTTPS link in {column}: {line.strip()}"
    return match.group(1).strip(), None


def parse_api_diff(
    diff_text: str,
    *,
    validate_removals: bool = False,
) -> tuple[list[str], list[str], list[str]]:
    """Extract added catalog URLs and validate only explicit API endpoint removals."""
    added: list[str] = []
    removed: list[str] = []
    malformed: list[str] = []

    for line in diff_text.splitlines():
        if len(line) < 2 or line[0] not in "+-" or line[1] != "|":
            continue
        row = line[1:]
        row_cells = _split_table_row(row)
        url, error = _parse_data_row(row)

        if line[0] == "+":
            if error:
                malformed.append(error)
            elif url:
                added.append(url)
            continue

        if row_cells is None:
            continue
        if not validate_removals:
            # Ordinary edits and category moves remove the old row before adding
            # the new row. Account for that in deduplication without probing it
            # as a dead endpoint (select_pr_urls_to_validate still gates that).
            if url:
                removed.append(url)
            continue

        # Headers/separators are structural, not endpoint removal candidates.
        if not url and not error:
            continue

        # Automated remediation may delete only canonical rows with a concrete API Endpoint.
        if len(row_cells) == 6:
            endpoint_match = _API_LINK_RE.search(row_cells[4])
            if endpoint_match:
                removed.append(endpoint_match.group(1).strip())
            else:
                malformed.append(
                    "Refusing automated removal of a row without an explicit API Endpoint; "
                    "documentation links cannot prove API death: " + row.strip()
                )
        elif len(row_cells) == 5:
            malformed.append(
                "Refusing automated removal of a legacy documentation-only row; "
                "migrate and verify its API Endpoint first: " + row.strip()
            )
        else:
            malformed.append(
                f"Refusing automated removal of a malformed catalog row with {len(row_cells)} columns: {row.strip()}"
            )

    return added, removed, malformed


def parse_api_document(content: str) -> list[str]:
    """Extract official docs links from the standard five-column catalog rows."""
    urls: list[str] = []
    for line in content.splitlines():
        url, _error = _parse_data_row(line)
        if url:
            urls.append(url)
    return urls


def find_duplicate_urls(
    added_urls: list[str], removed_urls: list[str], existing_urls: list[str]
) -> list[str]:
    """Detect URL duplicates, accounting for entries removed in the same PR."""
    existing_counts = Counter(normalize_url(url) for url in existing_urls)
    removed_counts = Counter(normalize_url(url) for url in removed_urls)
    remaining_existing = existing_counts - removed_counts
    seen_added: Counter[str] = Counter()
    duplicates: list[str] = []
    reported: set[str] = set()
    for url in added_urls:
        normalized = normalize_url(url)
        if (remaining_existing[normalized] > 0 or seen_added[normalized] > 0) and normalized not in reported:
            duplicates.append(url)
            reported.add(normalized)
        seen_added[normalized] += 1
    return duplicates


def read_existing_api_urls(base_ref: str, repo_root: Path) -> list[str]:
    """Read API URLs on the PR base revision, never the working-tree contents."""
    root = find_repository_root(Path(repo_root))
    tracked = _git(root, "ls-tree", "-r", "--name-only", base_ref, "--", "apis/")
    urls: list[str] = []
    for path in tracked.splitlines():
        if not path.startswith("apis/") or not path.endswith(".md"):
            continue
        content = _git(root, "show", f"{base_ref}:{path}")
        urls.extend(parse_api_document(content))
    return urls


def classify_link_result(status: int | None, note: str = "") -> str:
    """Classify URL health conservatively: only clear 404/410 or NXDOMAIN are broken."""
    lowered = note.lower()
    if any(marker in lowered for marker in (
        "err_name_not_resolved", "dns_probe_finished_nxdomain", "nxdomain",
        "name resolution failed", "dnsresolutionerror",
        "name or service not known", "nodename nor servname",
    )):
        return "broken"
    if "explicit provider shutdown notice" in lowered or "provider shutdown signal" in lowered:
        return "shutdown_signal"
    if any(marker in lowered for marker in (
        "just a moment", "attention required", "checking your browser",
        "verify you are human", "challenge-platform", "cf-chl-",
        "captcha challenge", "waf challenge", "bot-challenge",
    )):
        return "inconclusive"
    if status is not None and 200 <= status < 400:
        return "working"
    if status in {404, 410}:
        return "broken"
    return "inconclusive"
