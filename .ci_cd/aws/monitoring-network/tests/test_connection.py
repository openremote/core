"""Read-only lookup and input validation, with no AWS access."""
import copy
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]


class ConnectionTest(unittest.TestCase):
    def setUp(self):
        self.settings = json.loads((ROOT / "monitoring-network.example.json").read_text())
        self.account = "222222222222"
        self.name = "/Monitoring/Connections/example-customer"
        self.parameter = {
            "Name": self.name,
            "ARN": f"arn:aws:ssm:eu-west-1:{self.account}:parameter{self.name}",
            "Type": "String", "DataType": "text", "Version": 7,
            "Value": json.dumps(self.settings),
        }

        self.temp = tempfile.TemporaryDirectory(prefix="monitoring-connection-test-")
        self.addCleanup(self.temp.cleanup)
        self.fixture = Path(self.temp.name)
        self.bin = self.fixture / "bin"
        self.bin.mkdir()
        # Isolate PATH: tests can never fall through to a real AWS executable.
        for tool in ("jq", "timeout"):
            executable = shutil.which(tool)
            if not executable:
                self.fail(f"Tests require {tool} on PATH")
            (self.bin / tool).symlink_to(executable)
        aws = self.bin / "aws"
        aws.write_text(f"#!{sys.executable}\n" + r'''import json, os, sys
from pathlib import Path
root = Path(os.environ["AWS_TEST_FIXTURE"])
args = sys.argv[1:]
with (root / "calls.jsonl").open("a") as log:
    log.write(json.dumps(args) + "\n")
if "sts" in args and args[-2:] == ["sts", "get-caller-identity"]:
    operation = "identity"
elif "ssm" in args and args[-4:-1] == ["ssm", "get-parameter", "--name"]:
    operation = "parameter"
else:
    sys.exit("Unexpected AWS operation")
if os.environ.get("AWS_TEST_FAIL") == operation:
    print("do-not-print-this", file=sys.stderr)
    sys.exit(254)
sys.stdout.write((root / (operation + ".json")).read_text())
''')
        aws.chmod(0o700)
        self.env = dict(os.environ, PATH=str(self.bin), AWS_TEST_FIXTURE=str(self.fixture))
        self.env.pop("AWS_TEST_FAIL", None)
        self.identity = json.dumps({"Account": self.account})

    def run_lookup(self, *args, raw_response=None):
        (self.fixture / "identity.json").write_text(self.identity)
        (self.fixture / "parameter.json").write_text(
            raw_response if raw_response is not None else json.dumps({"Parameter": self.parameter}))
        (self.fixture / "calls.jsonl").write_text("")
        return subprocess.run(
            ["/bin/bash", str(ROOT / "connection.sh"), *(args or ["example-customer"])],
            env=self.env, text=True, capture_output=True, timeout=10,
        )

    def calls(self):
        return [json.loads(line) for line in (self.fixture / "calls.jsonl").read_text().splitlines()]

    def assert_rejected(self, result):
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertIn("Connection lookup failed:", result.stderr)
        self.assertNotIn("do-not-print-this", result.stderr)

    def reject_settings(self, settings):
        self.parameter["Value"] = json.dumps(settings)
        self.assert_rejected(self.run_lookup())

    def test_lookup_reads_one_parameter_and_records_exact_version_without_mutation(self):
        result = self.run_lookup("example-customer", "--profile", "central profile")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, "")
        result = json.loads(result.stdout)
        self.assertEqual(result["connection"], self.settings)
        self.assertEqual(result["parameter"], {
            "name": self.name, "arn": self.parameter["ARN"], "version": 7,
        })
        self.assertEqual(result["accounts"], {"customer": "111111111111", "monitoring": self.account})
        prefix = ["--region", "eu-west-1", "--output", "json", "--no-cli-pager", "--profile", "central profile"]
        self.assertEqual(self.calls(), [
            prefix + ["sts", "get-caller-identity"],
            prefix + ["ssm", "get-parameter", "--name", self.name],
        ])

    def test_workflow_summary_uses_the_resolved_artifact(self):
        result = self.run_lookup()
        self.assertEqual(result.returncode, 0, result.stderr)
        (self.fixture / "monitoring-connection.json").write_text(result.stdout)
        workflow = yaml.safe_load((ROOT.parents[2] / ".github/workflows/monitoring-network.yml").read_text())
        step = next(step for step in workflow["jobs"]["configuration"]["steps"]
                    if step["name"] == "Summarize configuration check")
        summary = self.fixture / "summary.md"
        revision = "a" * 40
        result = subprocess.run(
            ["/bin/bash", "-euo", "pipefail", "-c", step["run"]],
            env=dict(self.env, RUNNER_TEMP=str(self.fixture), GITHUB_SHA=revision,
                     GITHUB_STEP_SUMMARY=str(summary)), text=True, capture_output=True, timeout=10,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(summary.read_text(),
                         "## Monitoring connection settings\n\n"
                         f"Parameter: `{self.name}` (version 7)\n\n"
                         f"Core revision: `{revision}`\n\n"
                         "Customer account: `111111111111`\n\n"
                         "Monitoring account: `222222222222`\n\n"
                         "Configuration lookup passed. No network preview or changes were performed.\n")

    def test_invalid_connection_names_make_no_aws_calls(self):
        for name in ("", "../other", "/other", "customer:1", "*", "--name", "bad\nname", "x" * 129):
            with self.subTest(name=name):
                self.assert_rejected(self.run_lookup(name))
                self.assertEqual(self.calls(), [])

    def test_rejects_bad_structure_identifiers_and_duplicate_tables(self):
        cases = [
            ((), []), (("region",), "us-east-1"), (("customer",), None),
            (("customer", "stack_name"), "bad/stack"),
            (("customer", "vpc_id"), "vpc-*"),
            (("customer", "provisioning_role_arn"), "arn:aws:sts::111111111111:assumed-role/name/session"),
            (("customer", "route_table_ids"), []),
            (("customer", "route_table_ids"), [False]),
            (("customer", "route_table_ids"), ["rtb-11111111", "rtb-11111111"]),
            (("customer", "route_table_ids"), "rtb-11111111"),
            (("monitoring", "route_table_ids"), ["rtb-*"]),
        ]
        for path, value in cases:
            settings = copy.deepcopy(self.settings)
            if path:
                parent = settings
                for key in path[:-1]:
                    parent = parent[key]
                parent[path[-1]] = value
            else:
                settings = value
            with self.subTest(path=path, value=value):
                self.reject_settings(settings)
        for side in ("customer", "monitoring"):
            settings = copy.deepcopy(self.settings)
            del settings[side]["vpc_id"]
            self.reject_settings(settings)

    def test_rejects_mismatched_accounts_and_combined_acceptance_role(self):
        cases = [
            ("monitoring", "provisioning_role_arn", "arn:aws:iam::333333333333:role/routes"),
            ("customer", "provisioning_role_arn", "arn:aws:iam::222222222222:role/customer"),
            ("monitoring", "acceptance_role_arn", "arn:aws:iam::111111111111:role/accept"),
            ("monitoring", "acceptance_role_arn", self.settings["monitoring"]["provisioning_role_arn"]),
        ]
        for side, field, value in cases:
            settings = copy.deepcopy(self.settings)
            settings[side][field] = value
            with self.subTest(field=field, value=value):
                self.reject_settings(settings)

    def test_rejects_wrong_parameter_envelope(self):
        original = self.parameter.copy()
        for field, value in (("Name", "/other"), ("ARN", "arn:aws:ssm:us-east-1:222222222222:parameter/other"),
                             ("Type", "SecureString"), ("DataType", "aws:ec2:image"),
                             ("Version", True), ("Version", 0), ("Version", 1.5),
                             ("Value", "not JSON"), ("Value", None)):
            self.parameter = dict(original, **{field: value})
            with self.subTest(field=field, value=value):
                self.assert_rejected(self.run_lookup())

    def test_rejects_ambiguous_or_malformed_json_before_normalizing_it(self):
        valid = json.dumps(self.settings)
        for value in (
            valid.replace('"region":', '"region":"eu-west-1","region":'),
            valid.replace('"vpc_id":', '"vpc_id":"vpc-12345678","vpc_id":', 1),
            valid.replace('"customer":', '"customer":{"other":1},"customer":'),
            valid.replace('"customer":', '"customer":{},"customer":'),
            valid.replace('"route_table_ids":', '"route_table_ids":[],"route_table_ids":', 1),
            valid.replace('"region":', r'"regio\u006e":"eu-west-1","region":'),
            valid + valid, "", valid[:-1],
        ):
            with self.subTest(value=value):
                self.parameter["Value"] = value
                self.assert_rejected(self.run_lookup())
        self.parameter["Value"] = valid
        for response in (
            '{"Parameter":{},' + json.dumps({"Parameter": self.parameter})[1:],
            json.dumps({"Parameter": self.parameter}) * 2,
            "", '{"Parameter":',
        ):
            with self.subTest(response=response):
                self.assert_rejected(self.run_lookup(raw_response=response))

    def test_failure_produces_no_resolved_output_or_unknown_field_values(self):
        for target in (None, "customer", "monitoring"):
            settings = copy.deepcopy(self.settings)
            (settings if target is None else settings[target])["password"] = "do-not-print-this"
            self.reject_settings(settings)

    def test_identifiers_must_match_in_full_including_control_characters(self):
        for side in ("customer", "monitoring"):
            for field in ("stack_name", "provisioning_role_arn", "vpc_id", "route_table_ids"):
                for suffix in ("\n", "\u0000"):
                    settings = copy.deepcopy(self.settings)
                    if field == "route_table_ids":
                        settings[side][field][0] += suffix
                    else:
                        settings[side][field] += suffix
                    with self.subTest(side=side, field=field, suffix=suffix):
                        self.reject_settings(settings)

    def test_invalid_identity_stops_before_reading_parameter(self):
        for value in ('{}', '{"Account":222222222222}', '{"Account":"222222222222\\n"}',
                      '{"Account":"111111111111","Account":"222222222222"}', 'null', 'not JSON'):
            self.identity = value
            with self.subTest(value=value):
                self.assert_rejected(self.run_lookup())
                self.assertEqual(len(self.calls()), 1)

    def test_aws_failure_stops_without_fallback(self):
        for operation, count in (("identity", 1), ("parameter", 2)):
            self.env["AWS_TEST_FAIL"] = operation
            with self.subTest(operation=operation):
                self.assert_rejected(self.run_lookup())
                self.assertEqual(len(self.calls()), count)

    def test_timeout_is_bounded_and_reported_without_partial_output(self):
        (self.bin / "timeout").unlink()
        (self.bin / "timeout").write_text(
            '#!/bin/sh\n[ "$1 $2 $3" = "-k 5 60" ] || exit 99\nexit 124\n')
        (self.bin / "timeout").chmod(0o700)
        result = self.run_lookup()
        self.assert_rejected(result)
        self.assertIn("timed out", result.stderr)
        self.assertEqual(self.calls(), [])

    def test_missing_dependency_is_reported_before_any_aws_call(self):
        for tool in ("aws", "jq", "timeout"):
            path = self.bin / tool
            saved = self.fixture / tool
            path.rename(saved)
            try:
                with self.subTest(tool=tool):
                    result = self.run_lookup()
                    self.assert_rejected(result)
                    self.assertIn("Required command is not installed: " + tool, result.stderr)
                    self.assertEqual(self.calls(), [])
            finally:
                saved.rename(path)


if __name__ == "__main__":
    unittest.main()
