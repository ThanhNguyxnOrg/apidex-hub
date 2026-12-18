import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS_DIR))

from pr_validation import (
    classify_link_result,
    find_duplicate_urls,
    normalize_url,
    removal_validation_key,
    parse_api_diff,
    read_pr_diff,
    select_pr_urls_to_validate,
)


class ApiDiffParsingTests(unittest.TestCase):
    def test_extracts_only_official_link_column(self):
        diff = """diff --git a/apis/example.md b/apis/example.md
--- a/apis/example.md
+++ b/apis/example.md
@@ -1,0 +2 @@
+| **Example API** | Supports links like https://description.example | No | ✅ | [Link](https://docs.example.com/api) |
"""
        added, removed, malformed = parse_api_diff(diff)
        self.assertEqual(added, ["https://docs.example.com/api"])
        self.assertEqual(removed, [])
        self.assertEqual(malformed, [])


    def test_canonical_row_validates_api_endpoint_instead_of_documentation_page(self):
        diff = """diff --git a/apis/example.md b/apis/example.md
--- a/apis/example.md
+++ b/apis/example.md
@@ -1,0 +2 @@
+| **Example API** | Example | OAuth | ✅ | [Endpoint](https://api.example.com/v1/items) | [Docs](https://docs.example.com/api) |
"""
        added, removed, malformed = parse_api_diff(diff)
        self.assertEqual(added, ["https://api.example.com/v1/items"])
        self.assertEqual(removed, [])
        self.assertEqual(malformed, [])

    def test_legacy_documentation_row_cannot_be_removed_by_automated_remediation(self):
        diff = """diff --git a/apis/example.md b/apis/example.md
--- a/apis/example.md
+++ b/apis/example.md
@@ -1 +0,0 @@
-| **Example API** | Example | OAuth | ✅ | [Link](https://docs.example.com/api) |
"""
        added, removed, malformed = parse_api_diff(diff, validate_removals=True)
        self.assertEqual(added, [])
        self.assertEqual(removed, [])
        self.assertEqual(len(malformed), 1)
        self.assertIn("documentation-only row", malformed[0])

    def test_canonical_docs_only_row_cannot_be_removed_as_a_dead_api(self):
        diff = """diff --git a/apis/example.md b/apis/example.md
--- a/apis/example.md
+++ b/apis/example.md
@@ -1 +0,0 @@
-| **Example API** | Example | OAuth | ✅ |  | [Docs](https://docs.example.com/api) |
"""
        added, removed, malformed = parse_api_diff(diff, validate_removals=True)
        self.assertEqual(added, [])
        self.assertEqual(removed, [])
        self.assertEqual(len(malformed), 1)
        self.assertIn("explicit API Endpoint", malformed[0])

    def test_canonical_endpoint_removal_validates_only_the_endpoint(self):
        diff = """diff --git a/apis/example.md b/apis/example.md
--- a/apis/example.md
+++ b/apis/example.md
@@ -1 +0,0 @@
-| **Example API** | Example | OAuth | ✅ | [Endpoint](https://api.example.com/v1/items) | [Docs](https://docs.example.com/api) |
"""
        added, removed, malformed = parse_api_diff(diff, validate_removals=True)
        self.assertEqual(added, [])
        self.assertEqual(removed, ["https://api.example.com/v1/items"])
        self.assertEqual(malformed, [])

    def test_rejects_added_data_row_without_official_link(self):
        diff = """diff --git a/apis/example.md b/apis/example.md
--- a/apis/example.md
+++ b/apis/example.md
@@ -1,0 +2 @@
+| **Broken Entry** | Has no official link | No | ✅ | N/A |
"""
        added, removed, malformed = parse_api_diff(diff)
        self.assertEqual(added, [])
        self.assertEqual(removed, [])
        self.assertEqual(len(malformed), 1)

    def test_ignores_markdown_header_and_separator(self):
        diff = """diff --git a/apis/example.md b/apis/example.md
--- a/apis/example.md
+++ b/apis/example.md
@@ -1,0 +2,2 @@
+| API Name | Description | Auth | HTTPS | Link |
+| :--- | :--- | :---: | :---: | :---: |
"""
        added, removed, malformed = parse_api_diff(diff)
        self.assertEqual((added, removed, malformed), ([], [], []))

    def test_ordinary_edit_or_move_accounts_for_removed_row_in_deduplication(self):
        old = "| **Example** | Before | No | ✅ | [Link](https://docs.example.com/api) |"
        new = "| **Example** | After | No | ✅ | [Link](https://docs.example.com/api) |"
        added, removed, malformed = parse_api_diff("-" + old + "\n+" + new)
        self.assertEqual(added, ["https://docs.example.com/api"])
        self.assertEqual(removed, added)
        self.assertEqual(malformed, [])
        self.assertEqual(find_duplicate_urls(added, removed, added), [])
        self.assertEqual(select_pr_urls_to_validate(added, removed), (added, []))

    def test_removed_url_is_not_reported_as_duplicate_when_moved(self):
        duplicates = find_duplicate_urls(
            added_urls=["https://docs.example.com/api"],
            removed_urls=["https://docs.example.com/api/"],
            existing_urls=["https://docs.example.com/api"],
        )
        self.assertEqual(duplicates, [])

    def test_detects_duplicate_against_existing_service_url(self):
        duplicates = find_duplicate_urls(
            added_urls=["https://docs.example.com/api/"],
            removed_urls=[],
            existing_urls=["https://docs.example.com/api"],
        )
        self.assertEqual(duplicates, ["https://docs.example.com/api/"])

    def test_still_detects_duplicate_when_only_one_of_two_existing_rows_is_removed(self):
        duplicates = find_duplicate_urls(
            added_urls=["https://docs.example.com/api"],
            removed_urls=["https://docs.example.com/api"],
            existing_urls=["https://docs.example.com/api", "https://docs.example.com/api/"],
        )
        self.assertEqual(duplicates, ["https://docs.example.com/api"])

    def test_detects_duplicate_added_twice_in_same_pr(self):
        duplicates = find_duplicate_urls(
            added_urls=[
                "https://docs.example.com/api",
                "https://docs.example.com/api/",
            ],
            removed_urls=[],
            existing_urls=[],
        )
        self.assertEqual(len(duplicates), 1)

    def test_normalizes_host_case_and_trailing_slash_but_preserves_query(self):
        self.assertEqual(
            normalize_url("HTTPS://Docs.Example.com/API/?version=2#overview"),
            "https://docs.example.com/API?version=2",
        )
        self.assertNotEqual(
            normalize_url("https://docs.example.com/api?v=1"),
            normalize_url("https://docs.example.com/api?v=2"),
        )

    def test_only_confirmed_not_found_and_dns_are_broken(self):
        self.assertEqual(classify_link_result(404), "broken")
        self.assertEqual(classify_link_result(410), "broken")
        self.assertEqual(classify_link_result(None, "net::ERR_NAME_NOT_RESOLVED"), "broken")

    def test_provider_shutdown_notice_is_not_endpoint_death(self):
        self.assertEqual(
            classify_link_result(200, "Explicit provider shutdown notice (manual review only): no longer accepting new requests"),
            "shutdown_signal",
        )
        self.assertEqual(classify_link_result(200), "working")
        self.assertEqual(classify_link_result(404), "broken")

    def test_provider_shutdown_notice_is_not_endpoint_death(self):
        self.assertEqual(
            classify_link_result(200, "Explicit provider shutdown notice (manual review only): no longer accepting new requests"),
            "shutdown_signal",
        )
        self.assertEqual(classify_link_result(200), "working")
        self.assertEqual(classify_link_result(404), "broken")

    def test_confirmed_dns_nxdomain_is_broken(self):
        self.assertEqual(
            classify_link_result(None, "Playwright exception: DNSResolutionError: hostname does not exist"),
            "broken",
        )

    def test_http_200_and_404_waf_challenges_are_inconclusive(self):
        self.assertEqual(
            classify_link_result(200, "Just a moment... verify you are human"),
            "inconclusive",
        )
        self.assertEqual(
            classify_link_result(404, "Cloudflare WAF challenge page"),
            "inconclusive",
        )

    def test_access_controls_and_transient_responses_are_inconclusive(self):
        for status in (401, 403, 418, 429, 500, 502, 503, 504, None):
            with self.subTest(status=status):
                self.assertEqual(classify_link_result(status, "temporary failure"), "inconclusive")

    def test_successful_http_status_is_working(self):
        self.assertEqual(classify_link_result(200), "working")
        self.assertEqual(classify_link_result(302), "working")


class RepositoryDiffTests(unittest.TestCase):
    def test_requires_both_commit_refs(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            subprocess.run(["git", "init", "-q", str(root)], check=True)
            with self.assertRaisesRegex(RuntimeError, "Both base and head"):
                read_pr_diff("", "HEAD", root)

    def test_reads_apis_diff_when_called_from_scripts_directory(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            scripts = root / "scripts"
            apis = root / "apis"
            scripts.mkdir()
            apis.mkdir()
            (apis / "example.md").write_text(
                "| API Name | Description | Auth | HTTPS | Link |\n"
                "| --- | --- | --- | --- | --- |\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init", "-q", str(root)], check=True)
            subprocess.run(["git", "-C", str(root), "config", "user.name", "Test"], check=True)
            subprocess.run(["git", "-C", str(root), "config", "user.email", "test@example.com"], check=True)
            subprocess.run(["git", "-C", str(root), "add", "apis"], check=True)
            subprocess.run(["git", "-C", str(root), "commit", "-qm", "base"], check=True)
            base = subprocess.check_output(
                ["git", "-C", str(root), "rev-parse", "HEAD"], text=True
            ).strip()

            with (apis / "example.md").open("a", encoding="utf-8") as file:
                file.write(
                    "| **Example API** | Example | No | ✅ | "
                    "[Link](https://docs.example.com/api) |\n"
                )
            subprocess.run(["git", "-C", str(root), "add", "apis"], check=True)
            subprocess.run(["git", "-C", str(root), "commit", "-qm", "add API"], check=True)
            head = subprocess.check_output(
                ["git", "-C", str(root), "rev-parse", "HEAD"], text=True
            ).strip()

            paths, diff = read_pr_diff(base, head, scripts)
            self.assertEqual(paths, ["apis/example.md"])
            self.assertIn("https://docs.example.com/api", diff)


class AutomatedRemovalValidationTests(unittest.TestCase):
    def test_removed_urls_are_revalidated_only_for_agent_remediation_prs(self):
        added, removed = select_pr_urls_to_validate(
            ["https://docs.example.com/new"],
            ["https://docs.example.com/dead"],
            validate_removals=False,
        )
        self.assertEqual(added, ["https://docs.example.com/new"])
        self.assertEqual(removed, [])

        added, removed = select_pr_urls_to_validate(
            ["https://docs.example.com/new"],
            ["https://docs.example.com/dead"],
            validate_removals=True,
        )
        self.assertEqual(added, ["https://docs.example.com/new"])
        self.assertEqual(removed, ["https://docs.example.com/dead"])

    def test_a_url_moved_in_the_same_pr_is_validated_as_an_addition(self):
        added, removed = select_pr_urls_to_validate(
            ["https://docs.example.com/api/"],
            ["https://docs.example.com/api/"],
            validate_removals=True,
        )
        self.assertEqual(added, ["https://docs.example.com/api/"])
        self.assertEqual(removed, [])

    def test_removal_validation_key_keeps_non_root_trailing_slashes_distinct(self):
        self.assertEqual(
            removal_validation_key("HTTPS://Docs.Example.com:443/api"),
            "https://docs.example.com/api",
        )
        self.assertEqual(
            removal_validation_key("https://docs.example.com/api/"),
            "https://docs.example.com/api/",
        )
        self.assertNotEqual(
            removal_validation_key("https://docs.example.com/api"),
            removal_validation_key("https://docs.example.com/api/"),
        )

    def test_both_removed_trailing_slash_variants_are_revalidated(self):
        added, removed = select_pr_urls_to_validate(
            [],
            ["https://docs.example.com/api", "https://docs.example.com/api/"],
            validate_removals=True,
        )
        self.assertEqual(added, [])
        self.assertEqual(removed, ["https://docs.example.com/api", "https://docs.example.com/api/"])

    def test_added_url_only_exempts_the_exact_removed_path_variant(self):
        _, removed = select_pr_urls_to_validate(
            ["https://docs.example.com/api"],
            ["https://docs.example.com/api", "https://docs.example.com/api/"],
            validate_removals=True,
        )
        self.assertEqual(removed, ["https://docs.example.com/api/"])


class LinkCheckerWorkflowSafetyTests(unittest.TestCase):
    def setUp(self):
        root = Path(__file__).resolve().parents[2]
        self.workflow = (root / ".github" / "workflows" / "link-checker.yml").read_text(encoding="utf-8")
        scripts = root / "scripts" / "link-checker"
        self.incidents = (scripts / "incidents.cjs").read_text(encoding="utf-8")
        self.dashboard = (scripts / "dashboard.cjs").read_text(encoding="utf-8")
        self.remediation = (scripts / "remediate-endpoints.sh").read_text(encoding="utf-8")

    def test_untrusted_report_values_are_passed_through_environment(self):
        self.assertIn("BROKEN_LIST: ${{ steps.check.outputs.broken_list }}", self.workflow)
        self.assertIn("env = process.env", self.incidents)
        self.assertIn("env = process.env", self.dashboard)
        self.assertIn("const list = String(env.BROKEN_LIST || '').trim();", self.incidents)
        self.assertIn("const currentBrokenList = String(env.BROKEN_LIST || '').trim();", self.dashboard)
        self.assertNotIn("const list = `${{ steps.check.outputs.broken_list }}`.trim();", self.workflow)
        self.assertNotIn("const currentBrokenList = `${{ steps.check.outputs.broken_list }}`.trim();", self.workflow)


    def test_removed_url_status_uses_path_sensitive_validation_keys(self):
        checker = (
            Path(__file__).resolve().parents[2] / "scripts" / "check_pr_links.py"
        ).read_text(encoding="utf-8")
        self.assertIn("removed_keys = {removal_validation_key(url) for url in removed_to_check}", checker)
        self.assertIn("if removal_validation_key(url) in removed_keys:", checker)

    def test_bot_cleanup_prs_revalidate_removals_and_refresh_from_latest_main_scan(self):
        checker = (
            Path(__file__).resolve().parents[2] / "scripts" / "check_pr_links.py"
        ).read_text(encoding="utf-8")
        self.assertIn("APIDEX_VALIDATE_REMOVALS: ${{ startsWith(github.head_ref, 'agent-remediation/dead-api-incident-') }}", self.workflow)
        self.assertIn('validate_removals = os.environ.get("APIDEX_VALIDATE_REMOVALS", "").strip().lower() == "true"', checker)
        self.assertIn('urls_to_check = added_to_check + removed_to_check', checker)
        self.assertIn('if state == "broken":', checker)
        self.assertIn('git reset --hard origin/main', self.remediation)
        self.assertIn('git push --force-with-lease=', self.remediation)
        self.assertNotIn('git push origin main', self.remediation + self.workflow)
    def test_incident_reference_and_safety_cap_survive_pr_body_rendering(self):
        self.assertIn(r"match(/Closes\s+#(\d+)/i)", self.incidents)
        self.assertIn(r"\`--max-delete 500\`", self.remediation)

    def test_github_script_report_variables_are_at_step_scope_not_action_inputs(self):
        lines = self.workflow.splitlines()
        for key in ("BROKEN_COUNT", "HAS_BROKEN"):
            index = next(i for i, line in enumerate(lines) if line.startswith("          " + key + ":"))
            self.assertEqual(lines[index - 1], "        env:", key + " must begin a step-level environment block")
        for key in ("BROKEN_LIST", "ALREADY_RESOLVED", "REMEDIATION_PR", "INCIDENT_ISSUE_NUMBER", "ERROR_LIST", "WARNING_LIST", "UNKNOWN_LIST", "PROTECTED_LIST"):
            self.assertTrue(any(line.startswith("          " + key + ":") for line in lines), key + " must be passed to the step environment")
        self.assertNotIn("          env:", self.workflow)


class DivergentHistoryTests(unittest.TestCase):
    def test_main_only_api_additions_are_not_misread_as_cleanup_deletions(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            apis = root / "apis"
            apis.mkdir()
            catalog = apis / "catalog.md"
            catalog.write_text(
                "| API Name | Description | Auth | HTTPS | API Endpoint | Documentation |\n"
                "| :--- | :--- | :--- | :--- | :--- | :--- |\n"
                "| Dead API | Example | No | ✅ | [Endpoint](https://dead.example.com) | [Docs](https://docs.example.com/dead) |\n"
                "| Stable API | Example | No | ✅ | [Endpoint](https://stable.example.com) | [Docs](https://docs.example.com/stable) |\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init", "-q", "-b", "main", str(root)], check=True)
            subprocess.run(["git", "-C", str(root), "config", "user.name", "Test"], check=True)
            subprocess.run(["git", "-C", str(root), "config", "user.email", "test@example.com"], check=True)
            subprocess.run(["git", "-C", str(root), "add", "apis"], check=True)
            subprocess.run(["git", "-C", str(root), "commit", "-qm", "base"], check=True)

            subprocess.run(["git", "-C", str(root), "checkout", "-qb", "cleanup"], check=True)
            catalog.write_text(
                "| API Name | Description | Auth | HTTPS | API Endpoint | Documentation |\n"
                "| :--- | :--- | :--- | :--- | :--- | :--- |\n"
                "| Stable API | Example | No | ✅ | [Endpoint](https://stable.example.com) | [Docs](https://docs.example.com/stable) |\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "-C", str(root), "add", "apis"], check=True)
            subprocess.run(["git", "-C", str(root), "commit", "-qm", "remove dead API"], check=True)

            subprocess.run(["git", "-C", str(root), "checkout", "main"], check=True)
            with catalog.open("a", encoding="utf-8") as file:
                file.write("| Healthy New API | Example | No | ✅ | [Endpoint](https://healthy.example.com) | [Docs](https://docs.example.com/healthy) |\n")
            subprocess.run(["git", "-C", str(root), "add", "apis"], check=True)
            subprocess.run(["git", "-C", str(root), "commit", "-qm", "add healthy API on main"], check=True)

            paths, diff = read_pr_diff("main", "cleanup", root)
            added, removed, malformed = parse_api_diff(diff, validate_removals=True)
            self.assertEqual(paths, ["apis/catalog.md"])
            self.assertEqual(added, [])
            self.assertEqual(removed, ["https://dead.example.com"])
            self.assertNotIn("https://healthy.example.com", removed)
            self.assertEqual(malformed, [])


if __name__ == "__main__":
    unittest.main()
