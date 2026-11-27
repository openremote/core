"""Read-only lookup and input validation, with no AWS access."""
import copy
import importlib.util
import io
import json
import subprocess
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("connection", ROOT / "connection.py")
connection = importlib.util.module_from_spec(spec)
spec.loader.exec_module(connection)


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

    def test_lookup_reads_one_parameter_and_records_exact_version_without_mutation(self):
        def run(command, **kwargs):
            if "get-caller-identity" in command:
                payload = {"Account": self.account}
            else:
                self.assertIn("get-parameter", command)
                payload = {"Parameter": self.parameter}
            return subprocess.CompletedProcess(command, 0, json.dumps(payload))

        with patch.object(connection.subprocess, "run", side_effect=run) as aws:
            result = connection.lookup("example-customer", "central")
        self.assertEqual(result["connection"], self.settings)
        self.assertEqual(result["parameter"], {
            "name": self.name, "arn": self.parameter["ARN"], "version": 7,
        })
        self.assertEqual(result["accounts"], {"customer": "111111111111", "monitoring": self.account})
        prefix = ["aws", "--region", "eu-west-1", "--output", "json", "--no-cli-pager", "--profile", "central"]
        self.assertEqual([call.args[0] for call in aws.call_args_list], [
            prefix + ["sts", "get-caller-identity"],
            prefix + ["ssm", "get-parameter", "--name", self.name],
        ])

    def test_invalid_connection_names_make_no_aws_calls(self):
        with patch.object(connection, "aws_json") as aws:
            for name in ("", "../other", "/other", "customer:1", "*", "--name", "bad\nname", "x" * 129):
                with self.subTest(name=name), self.assertRaises(ValueError):
                    connection.lookup(name)
            aws.assert_not_called()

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
            with self.subTest(path=path, value=value), self.assertRaises(ValueError):
                connection.validate_connection(settings, self.account)
        for side in ("customer", "monitoring"):
            settings = copy.deepcopy(self.settings)
            del settings[side]["vpc_id"]
            with self.assertRaises(ValueError):
                connection.validate_connection(settings, self.account)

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
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                connection.validate_connection(settings, self.account)

    def test_rejects_wrong_parameter_envelope(self):
        for field, value in (("Name", "/other"), ("ARN", "arn:aws:ssm:us-east-1:222222222222:parameter/other"),
                             ("Type", "SecureString"), ("DataType", "aws:ec2:image"),
                             ("Version", True), ("Version", 0), ("Value", "not JSON")):
            parameter = dict(self.parameter, **{field: value})
            with self.subTest(field=field), patch.object(connection, "aws_json", side_effect=[
                    {"Account": self.account}, {"Parameter": parameter}]), self.assertRaises(ValueError):
                connection.lookup("example-customer")

    def test_rejects_duplicate_json_fields(self):
        for value in ('{"region":"eu-west-1","region":"eu-west-1"}', '{"customer":{"vpc_id":"a","vpc_id":"b"}}'):
            with self.assertRaisesRegex(ValueError, "duplicate field"):
                connection.read_json(value)

    def test_failure_produces_no_resolved_output_or_unknown_field_values(self):
        for target in (None, "customer", "monitoring"):
            settings = copy.deepcopy(self.settings)
            (settings if target is None else settings[target])["password"] = "do-not-print-this"
            parameter = dict(self.parameter, Value=json.dumps(settings))
            output, errors = io.StringIO(), io.StringIO()
            with patch.object(connection, "aws_json", side_effect=[
                    {"Account": self.account}, {"Parameter": parameter}]), redirect_stdout(output), redirect_stderr(errors):
                self.assertEqual(connection.main(["example-customer"]), 2)
            self.assertEqual(output.getvalue(), "")
            self.assertNotIn("do-not-print-this", errors.getvalue())
            self.assertIn("must contain exactly", errors.getvalue())

    def test_aws_failure_or_timeout_stops_without_fallback(self):
        for error in (FileNotFoundError(), subprocess.TimeoutExpired("aws", 60),
                      subprocess.CalledProcessError(254, "aws", stderr="do-not-print-this")):
            with self.subTest(error=type(error)), patch.object(connection.subprocess, "run", side_effect=error) as aws:
                with self.assertRaises(ValueError) as caught:
                    connection.lookup("example-customer")
                self.assertNotIn("do-not-print-this", str(caught.exception))
                self.assertEqual(aws.call_count, 1)
        with patch.object(connection, "aws_json", side_effect=[
                {"Account": self.account}, ValueError("Parameter not found")]) as aws:
            with self.assertRaisesRegex(ValueError, "Parameter not found"):
                connection.lookup("example-customer")
            self.assertEqual(aws.call_count, 2)


if __name__ == "__main__":
    unittest.main()
