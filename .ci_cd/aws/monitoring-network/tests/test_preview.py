"""Run real preview scripts with an allowlisted fake AWS CLI; never contact AWS."""
import json
import shutil
import subprocess
import unittest

import yaml
import test_inspection

ROOT = test_inspection.ROOT


class PreviewTest(unittest.TestCase):
    def setUp(self):
        self.fixture = test_inspection.InspectionTest()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.directory = self.fixture.directory
        for tool in ("dirname", "cat", "sleep", "bash"):
            (self.fixture.bin / tool).symlink_to(shutil.which(tool))
        self.change_status = "CREATE_COMPLETE"
        self.reason = ""
        self.changes = [{"ResourceChange": {"Action": "Add", "LogicalResourceId": "MonitoringPeering",
                                          "ResourceType": "AWS::EC2::VPCPeeringConnection"}}]
        # Extend only the fake CLI: a write other than CreateChangeSet is rejected.
        aws = self.fixture.bin / "aws"
        source = aws.read_text()
        start = 'if args == ["sts", "get-caller-identity"]:'
        source = source.replace(start, '''if args[:2] == ["cloudformation", "create-change-set"]:
    def option(name): return args[args.index(name) + 1]
    assert option("--stack-name") == settings["stack_name"]
    assert "--role-arn" not in args and "--use-previous-template" not in args
    assert "--no-include-nested-stacks" in args
    parameters = json.loads(Path(option("--parameters").removeprefix("file://")).read_text())
    template = Path(option("--template-body").removeprefix("file://")).read_text()
    assert "AWS::LanguageExtensions" in template
    (root / "submitted.json").write_text(json.dumps({"parameters": parameters, "template": template,
                                                    "type": option("--change-set-type")}))
    output = {"Id": record["change"]["ChangeSetId"], "StackId": record["change"]["StackId"]}
elif args[:2] == ["cloudformation", "describe-change-set"]:
    assert args == ["cloudformation", "describe-change-set", "--stack-name", record["change"]["StackId"],
                    "--change-set-name", record["change"]["ChangeSetId"]]
    output = record["change"]
elif args == ["sts", "get-caller-identity"]:''')
        aws.write_text(source)

    def managed(self):
        self.fixture.connect(managed=True)
        self.fixture.inventory["customer"]["stack"]["Outputs"] = [
            {"OutputKey": "PeeringConnectionId", "OutputValue": "pcx-12345678"}]

    def run_preview(self, side="customer"):
        self.fixture.write_inputs()
        record = dict(self.fixture.inventory[side])
        stack = record["settings"]["stack_name"]
        account = record["identity"]["Account"]
        record["change"] = {"StackId": f"arn:aws:cloudformation:eu-west-1:{account}:stack/{stack}/uuid",
                            "ChangeSetId": f"arn:aws:cloudformation:eu-west-1:{account}:changeSet/monitoring-preview-test/uuid",
                            "Status": self.change_status, "StatusReason": self.reason,
                            "ExecutionStatus": "AVAILABLE", "Changes": self.changes}
        (self.directory / "aws.json").write_text(json.dumps(record))
        (self.directory / "calls.jsonl").write_text("")
        return subprocess.run(["/bin/bash", str(ROOT / "preview.sh"), side, str(self.directory), "monitoring-preview-test"],
                              env=self.fixture.env, text=True, capture_output=True, timeout=15)

    def output(self, side="customer"):
        return json.loads((self.directory / f"{side}-preview.json").read_text())

    def calls(self):
        return [json.loads(line) for line in (self.directory / "calls.jsonl").read_text().splitlines()]

    def test_create_proposes_source_template_and_exact_parameters_without_execution(self):
        result = self.run_preview()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.output()["status"], "changes_available")
        self.assertFalse(self.output()["executed"])
        submitted = json.loads((self.directory / "submitted.json").read_text())
        self.assertEqual(submitted["type"], "CREATE")
        values = {p["ParameterKey"]: p["ParameterValue"] for p in submitted["parameters"]}
        connection = self.fixture.config["connection"]
        self.assertEqual(values, {
            "CustomerVpcId": connection["customer"]["vpc_id"],
            "CustomerRouteTableIds": ",".join(connection["customer"]["route_table_ids"]),
            "MonitoringAccountId": "222222222222", "MonitoringVpcId": connection["monitoring"]["vpc_id"],
            "MonitoringVpcCidr": "10.13.0.0/16", "AcceptanceRoleArn": connection["monitoring"]["acceptance_role_arn"],
        })
        self.assertEqual(sum("create-change-set" in call for call in self.calls()), 1)

    def test_fresh_connection_defers_central_preview_without_inventing_peering_id(self):
        self.assertEqual(self.run_preview().returncode, 0)
        result = self.run_preview("monitoring")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.output("monitoring")["status"], "pending_customer_peering")
        self.assertFalse(any("create-change-set" in call for call in self.calls()))
        intent = json.loads((self.directory / "monitoring-route-intent.json").read_text())
        self.assertEqual(intent["destination"], "10.20.0.0/20")
        self.assertEqual(intent["tables"], self.fixture.config["connection"]["monitoring"]["route_table_ids"])

    def test_manual_connection_and_review_placeholder_block_before_create(self):
        self.fixture.connect(reverse=True)
        self.assertEqual(self.run_preview().returncode, 2)
        self.assertFalse(any("create-change-set" in call for call in self.calls()))
        self.fixture.inventory["customer"]["peerings"] = []
        self.fixture.inventory["monitoring"]["peerings"] = []
        for side in self.fixture.inventory.values():
            for table in side["route_tables"]:
                table["Routes"].pop()
        side = self.fixture.inventory["customer"]
        stack = side["settings"]["stack_name"]
        side["stack"] = {"StackName": stack, "StackId": f"arn:aws:cloudformation:eu-west-1:111111111111:stack/{stack}/uuid",
                         "StackStatus": "REVIEW_IN_PROGRESS"}
        self.assertEqual(self.run_preview().returncode, 2)
        self.assertFalse(any("create-change-set" in call for call in self.calls()))

    def test_update_no_changes_and_central_preview_use_verified_stack_output(self):
        self.managed()
        self.change_status = "FAILED"
        self.reason = "The submitted information didn't contain changes. Submit different information to create a change set."
        self.changes = []
        result = self.run_preview()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.output()["status"], "no_changes")
        self.assertEqual(self.output()["change_set_type"], "UPDATE")
        result = self.run_preview("monitoring")
        self.assertEqual(result.returncode, 0, result.stderr)
        parameters = json.loads((self.directory / "submitted.json").read_text())["parameters"]
        self.assertEqual(next(p["ParameterValue"] for p in parameters if p["ParameterKey"] == "PeeringConnectionId"), "pcx-12345678")

    def test_peering_modification_defers_central_and_wrong_output_blocks_it(self):
        self.managed()
        self.changes[0]["ResourceChange"].update(Action="Modify", Replacement="Conditional")
        self.assertEqual(self.run_preview().returncode, 0)
        self.assertEqual(self.run_preview("monitoring").returncode, 0)
        self.assertEqual(self.output("monitoring")["status"], "pending_customer_peering")
        self.changes = []
        self.assertEqual(self.run_preview().returncode, 0)
        self.fixture.inventory["customer"]["stack"]["Outputs"][0]["OutputValue"] = "pcx-aaaaaaaa"
        self.assertEqual(self.run_preview("monitoring").returncode, 2)
        self.assertFalse(any("create-change-set" in call for call in self.calls()))

    def test_transform_failure_is_not_noop_and_retains_cloudformation_reason(self):
        self.managed()
        self.change_status = "FAILED"
        self.reason = "Transform failed: example validation failure"
        self.changes = []
        result = self.run_preview()
        self.assertEqual(result.returncode, 2)
        self.assertEqual(self.output()["status"], "preview_incomplete")
        self.assertEqual(json.loads((self.directory / "customer-change-set.json").read_text())["StatusReason"], self.reason)

    def test_wrong_role_stops_before_proposal(self):
        self.fixture.inventory["customer"]["identity"]["Arn"] = "arn:aws:sts::111111111111:assumed-role/other/test"
        self.assertEqual(self.run_preview().returncode, 2)
        self.assertEqual(len(self.calls()), 1)

    def test_workflow_summary_distinguishes_pending_central_preview(self):
        self.assertEqual(self.run_preview().returncode, 0)
        self.assertEqual(self.run_preview("monitoring").returncode, 0)
        workflow = yaml.safe_load((ROOT.parents[2] / ".github/workflows/monitoring-network.yml").read_text())
        step = next(s for s in workflow["jobs"]["configuration"]["steps"] if s["name"] == "Summarize preview")
        summary = self.directory / "summary"
        result = subprocess.run(["/bin/bash", "-euo", "pipefail", "-c", step["run"]],
                                env=dict(self.fixture.env, RUNNER_TEMP=str(self.directory), GITHUB_STEP_SUMMARY=str(summary)),
                                text=True, capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("pending_customer_peering", summary.read_text())
        self.assertIn("No change set was executed", summary.read_text())


if __name__ == "__main__":
    unittest.main()
