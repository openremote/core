"""Exercise Apply with an allowlisted stateful AWS fake; no AWS credentials used."""
import copy
import json
import shutil
import subprocess
import unittest

import yaml
import test_inspection

ROOT = test_inspection.ROOT
RUN = "monitoring-apply-test-1"


class ApplyTest(unittest.TestCase):
    def setUp(self):
        self.fixture = test_inspection.InspectionTest()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.directory = self.fixture.directory
        for tool in ("dirname", "cat", "cp", "bash"):
            (self.fixture.bin / tool).symlink_to(shutil.which(tool))
        # Never spend ten minutes waiting in a unit test. An unexpected poll is a
        # failure, and lets the stale-event test verify that success is not claimed.
        sleep = self.fixture.bin / "sleep"
        sleep.write_text("#!/bin/sh\nexit 124\n")
        sleep.chmod(0o700)
        before = copy.deepcopy(self.fixture.inventory)
        self.fixture.connect(managed=True)
        self.after = copy.deepcopy(self.fixture.inventory)
        for record in self.after.values():
            record["stack"]["Outputs"] = [{"OutputKey": "PeeringConnectionId", "OutputValue": "pcx-12345678"}]
        self.fixture.inventory = before
        aws = self.fixture.bin / "aws"
        source = aws.read_text()
        source = source.replace('if args == ["sts", "get-caller-identity"]:', '''def option(name): return args[args.index(name) + 1]
def save(): (root / "aws.json").write_text(json.dumps(record))
if args[:2] == ["cloudformation", "create-change-set"]:
    assert option("--stack-name") == settings["stack_name"]
    assert option("--change-set-name") == "monitoring-apply-test-1"
    assert "--role-arn" not in args and "--no-include-nested-stacks" in args
    record["change"]["Parameters"] = json.loads(Path(option("--parameters").removeprefix("file://")).read_text())
    if option("--change-set-type") == "CREATE":
        record["stack"] = {"StackName": settings["stack_name"], "StackId": record["change"]["StackId"],
                           "StackStatus": "REVIEW_IN_PROGRESS"}
    if record.get("drift"):
        record["route_tables"][0]["Routes"].append({"DestinationCidrBlock": "192.168.10.0/24",
                                                   "VpcPeeringConnectionId": "pcx-aaaaaaaa", "State": "active"})
    save()
    output = {"Id": record["change"]["ChangeSetId"], "StackId": record["change"]["StackId"]}
elif args[:2] == ["cloudformation", "describe-change-set"]:
    assert option("--stack-name") == record["change"]["StackId"]
    assert option("--change-set-name") == record["change"]["ChangeSetId"]
    record["descriptions"] = record.get("descriptions", 0) + 1
    if record.get("invalidate") and record["descriptions"] > 1:
        record["change"]["ExecutionStatus"] = "OBSOLETE"
    save()
    output = record["change"]
elif args[:2] == ["cloudformation", "execute-change-set"]:
    assert args == ["cloudformation", "execute-change-set", "--stack-name", record["change"]["StackId"],
                    "--change-set-name", record["change"]["ChangeSetId"], "--client-request-token",
                    "monitoring-apply-test-1", "--no-disable-rollback"]
    if record.get("execute_error"):
        sys.exit(124)
    record.update(record["after"])
    record["executed"] = True
    if record.get("failure_state"):
        record["stack"]["StackStatus"] = record["failure_state"]
    save()
    output = {}
elif args[:2] == ["cloudformation", "describe-stack-events"]:
    assert args == ["cloudformation", "describe-stack-events", "--stack-name", record["change"]["StackId"], "--max-items", "30"]
    output = {"StackEvents": [{"ResourceType": "AWS::CloudFormation::Stack",
                              "PhysicalResourceId": record["change"]["StackId"],
                              "ClientRequestToken": "old-run" if record.get("stale_event") else "monitoring-apply-test-1",
                              "ResourceStatus": record["stack"]["StackStatus"]}]}
elif args == ["cloudformation", "describe-stacks", "--stack-name", record["change"]["StackId"]]:
    output = {"Stacks": [record["stack"]]}
elif args == ["sts", "get-caller-identity"]:''')
        aws.write_text(source)

    def run_apply(self, side="customer", changes=None, noop=False, **controls):
        self.fixture.write_inputs()
        record = copy.deepcopy(self.fixture.inventory[side])
        stack = record["settings"]["stack_name"]
        account = record["identity"]["Account"]
        if changes is None:
            types = {("MonitoringRoute" if side == "customer" else "CustomerRoute") + table.replace("-", ""): "AWS::EC2::Route"
                     for table in record["settings"]["route_table_ids"]}
            if side == "customer":
                types["MonitoringPeering"] = "AWS::EC2::VPCPeeringConnection"
            changes = [{"Type": "Resource", "ResourceChange": {"Action": "Add", "LogicalResourceId": key, "ResourceType": value}}
                       for key, value in types.items()]
        record["change"] = {"StackId": f"arn:aws:cloudformation:eu-west-1:{account}:stack/{stack}/uuid",
                            "ChangeSetId": f"arn:aws:cloudformation:eu-west-1:{account}:changeSet/{RUN}/uuid",
                            "Status": "FAILED" if noop else "CREATE_COMPLETE", "ExecutionStatus": "AVAILABLE",
                            "StatusReason": "No updates are to be performed." if noop else "", "Changes": [] if noop else changes}
        record["after"] = self.after[side]
        record.update(controls)
        (self.directory / "aws.json").write_text(json.dumps(record))
        (self.directory / "calls.jsonl").write_text("")
        return subprocess.run(["/bin/bash", str(ROOT / "apply.sh"), side, str(self.directory), RUN],
                              env=self.fixture.env, text=True, capture_output=True, timeout=20)

    def output(self, side="customer"):
        return json.loads((self.directory / f"{side}-apply.json").read_text())

    def calls(self):
        return [json.loads(line) for line in (self.directory / "calls.jsonl").read_text().splitlines()]

    def assert_no_execution(self):
        self.assertFalse(any("execute-change-set" in call for call in self.calls()))

    def customer_completed(self):
        result = self.run_apply()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.fixture.inventory["customer"] = copy.deepcopy(self.after["customer"])
        self.fixture.inventory["monitoring"]["peerings"] = copy.deepcopy(self.after["monitoring"]["peerings"])

    def test_customer_then_central_create_verifies_output_and_routes(self):
        self.customer_completed()
        self.assertEqual(self.output()["status"], "applied")
        self.assertTrue(self.output()["execution_attempted"])
        result = self.run_apply("monitoring")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.output("monitoring")["status"], "applied")
        params = json.loads((self.directory / "monitoring-preview-parameters.json").read_text())
        self.assertEqual(next(p["ParameterValue"] for p in params if p["ParameterKey"] == "PeeringConnectionId"), "pcx-12345678")
        self.assertTrue((self.directory / "monitoring-stack-events.json").exists())
        self.assertEqual(self.output("monitoring")["connectivity"], "not_tested")
        workflow = yaml.safe_load((ROOT.parents[2] / ".github/workflows/monitoring-network.yml").read_text())
        step = next(s for s in workflow["jobs"]["configuration"]["steps"] if s["name"] == "Verify completed connection")
        verified = subprocess.run(["/bin/bash", "-euo", "pipefail", "-c", step["run"]], cwd=ROOT.parents[2],
                                  env=dict(self.fixture.env, RUNNER_TEMP=str(self.directory)),
                                  text=True, capture_output=True, timeout=10)
        self.assertEqual(verified.returncode, 0, verified.stderr)
        self.assertEqual(json.loads((self.directory / "monitoring-applied-inspection.json").read_text())["status"], "inspection_passed")

    def test_noop_rerun_checks_existing_resources_without_execution(self):
        self.fixture.inventory = copy.deepcopy(self.after)
        for side in ("customer", "monitoring"):
            result = self.run_apply(side, noop=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(self.output(side)["status"], "unchanged")
            self.assert_no_execution()

    def test_added_route_on_existing_stack(self):
        self.fixture.inventory = copy.deepcopy(self.after)
        customer = self.fixture.inventory["customer"]
        table = customer["route_tables"][-1]
        table["Routes"].pop()
        customer["stack_resources"] = [r for r in customer["stack_resources"] if not r["PhysicalResourceId"].startswith(table["RouteTableId"])]
        self.after["customer"]["stack"]["StackStatus"] = "UPDATE_COMPLETE"
        change = {"Type": "Resource", "ResourceChange": {"Action": "Add", "ResourceType": "AWS::EC2::Route",
                  "LogicalResourceId": "MonitoringRoute" + table["RouteTableId"].replace("-", "")}}
        result = self.run_apply(changes=[change])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.output()["status"], "applied")

    def test_central_requires_completed_customer_in_same_run(self):
        result = self.run_apply("monitoring")
        self.assertNotEqual(result.returncode, 0)
        self.assert_no_execution()
        self.assertFalse(any("create-change-set" in c for c in self.calls()))

    def test_manual_connection_blocks_without_proposal_or_execution(self):
        self.fixture.connect(reverse=True)
        result = self.run_apply()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.output()["phase"], "proposal")
        self.assert_no_execution()
        self.assertFalse(any("create-change-set" in c for c in self.calls()))

    def test_removal_modification_wrong_scope_and_incomplete_create_block(self):
        for action, logical, resource in (("Remove", "MonitoringPeering", "AWS::EC2::VPCPeeringConnection"),
                                          ("Modify", "MonitoringPeering", "AWS::EC2::VPCPeeringConnection"),
                                          ("Add", "Unrelated", "AWS::EC2::SecurityGroup"),
                                          ("Add", "MonitoringPeering", "AWS::EC2::VPCPeeringConnection")):
            with self.subTest(action=action, logical=logical):
                (self.directory / "customer-apply.json").unlink(missing_ok=True)
                result = self.run_apply(changes=[{"Type": "Resource", "ResourceChange": {
                    "Action": action, "LogicalResourceId": logical, "ResourceType": resource}}])
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.output()["phase"], "review_proposal")
                self.assert_no_execution()

    def test_drift_and_invalidated_proposal_stop_before_execute(self):
        for controls in ({"drift": True}, {"invalidate": True}):
            with self.subTest(controls=controls):
                (self.directory / "customer-apply.json").unlink(missing_ok=True)
                result = self.run_apply(**controls)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.output()["phase"], "recheck")
                self.assert_no_execution()

    def test_available_empty_update_is_not_executed(self):
        self.fixture.inventory = copy.deepcopy(self.after)
        result = self.run_apply(changes=[])
        self.assertNotEqual(result.returncode, 0)
        self.assert_no_execution()

    def test_recheck_ignores_inventory_array_order(self):
        # AWS list ordering is not drift. Reverse a route table's Routes in the
        # returned data after change-set creation, keeping its contents unchanged.
        aws = self.fixture.bin / "aws"
        source = aws.read_text().replace('    if record.get("drift"):',
                                        '    record["route_tables"].reverse()\n    if record.get("drift"):')
        aws.write_text(source)
        result = self.run_apply()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_execution_timeout_retains_uncertain_outcome_and_no_replay(self):
        result = self.run_apply(execute_error=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.output()["status"], "apply_incomplete")
        self.assertEqual(self.output()["phase"], "execute")
        self.assertTrue(self.output()["execution_attempted"])
        saved = (self.directory / "customer-apply.json").read_bytes()
        result = self.run_apply()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.directory / "customer-apply.json").read_bytes(), saved)
        self.assertEqual(self.calls(), [])

    def test_stack_rollback_and_stale_completion_event_are_not_success(self):
        for controls in ({"failure_state": "ROLLBACK_COMPLETE"}, {"stale_event": True}):
            with self.subTest(controls=controls):
                (self.directory / "customer-apply.json").unlink(missing_ok=True)
                result = self.run_apply(**controls)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(self.output()["status"], "apply_incomplete")
                self.assertEqual(self.output()["phase"], "wait")
                self.assertTrue((self.directory / "customer-stack-events.json").exists())

    def test_missing_route_after_complete_is_not_success(self):
        self.after["customer"]["route_tables"][0]["Routes"].pop()
        result = self.run_apply()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.output()["status"], "apply_incomplete")
        self.assertEqual(self.output()["phase"], "verify")

    def test_central_failure_preserves_successful_customer_result(self):
        self.customer_completed()
        saved = (self.directory / "customer-apply.json").read_bytes()
        result = self.run_apply("monitoring", execute_error=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.directory / "customer-apply.json").read_bytes(), saved)
        self.assertEqual(self.output("monitoring")["phase"], "execute")
        self.assertFalse(any(any(operation in c for operation in ("delete-stack", "delete-route", "delete-vpc-peering-connection"))
                             for c in self.calls()))

    def test_workflow_summary_distinguishes_partial_failure(self):
        self.customer_completed()
        self.run_apply("monitoring", execute_error=True)
        workflow = yaml.safe_load((ROOT.parents[2] / ".github/workflows/monitoring-network.yml").read_text())
        steps = workflow["jobs"]["configuration"]["steps"]
        step = next(s for s in steps if s["name"] == "Summarize Apply")
        summary = self.directory / "summary"
        result = subprocess.run(["/bin/bash", "-euo", "pipefail", "-c", step["run"]],
                                env=dict(self.fixture.env, RUNNER_TEMP=str(self.directory), GITHUB_STEP_SUMMARY=str(summary)),
                                text=True, capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("customer: **applied**", summary.read_text())
        self.assertIn("monitoring: **apply_incomplete**", summary.read_text())
        self.assertIn("verification is incomplete", summary.read_text())
        for step in steps:
            if step["name"] in ("Apply customer peering and routes", "Apply central return routes"):
                self.assertEqual(step["if"], "${{ inputs.ACTION == 'apply' }}")
                self.assertNotIn("continue-on-error", step)


if __name__ == "__main__":
    unittest.main()
