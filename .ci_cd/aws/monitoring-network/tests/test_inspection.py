"""Exercise the Bash reader and jq report against isolated AWS responses."""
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


class InspectionTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="monitoring-inspection-test-")
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.bin = self.directory / "bin"
        self.bin.mkdir()
        for tool in ("jq", "timeout", "mktemp", "rm"):
            executable = shutil.which(tool)
            self.assertIsNotNone(executable, f"Tests require {tool}")
            (self.bin / tool).symlink_to(executable)
        self.env = dict(os.environ, PATH=str(self.bin), INSPECTION_FIXTURE=str(self.directory))
        self.config = {
            "connection": json.loads((ROOT / "monitoring-network.example.json").read_text()),
            "accounts": {"customer": "111111111111", "monitoring": "222222222222"},
            "parameter": {"name": "/Monitoring/Connections/example", "version": 1},
        }
        self.inventory = {}
        for side, block in (("customer", "10.20.0.0/20"), ("monitoring", "10.13.0.0/16")):
            settings = self.config["connection"][side]
            account = self.config["accounts"][side]
            role = settings["provisioning_role_arn"].split("/")[-1]
            self.inventory[side] = {
                "side": side, "settings": settings, "observed_at": "2026-01-01T00:00:00Z",
                "identity": {"Account": account, "Arn": f"arn:aws:sts::{account}:assumed-role/{role}/test"},
                "vpc": {"VpcId": settings["vpc_id"], "OwnerId": account, "State": "available",
                        "CidrBlock": block, "CidrBlockAssociationSet": [
                            {"CidrBlock": block, "CidrBlockState": {"State": "associated"}}]},
                "route_tables": [{"RouteTableId": table, "VpcId": settings["vpc_id"], "OwnerId": account,
                                  "Routes": [{"DestinationCidrBlock": block, "GatewayId": "local", "State": "active"},
                                             {"DestinationCidrBlock": "0.0.0.0/0", "GatewayId": "igw-12345678", "State": "active"}]}
                                 for table in settings["route_table_ids"]],
                "peerings": [], "stack": None, "stack_resources": [],
            }
        aws = self.bin / "aws"
        aws.write_text(f"#!{sys.executable}\n" + r'''import json, os, sys
from pathlib import Path
root = Path(os.environ["INSPECTION_FIXTURE"])
args = sys.argv[1:]
with (root / "calls.jsonl").open("a") as log:
    log.write(json.dumps(args) + "\n")
prefix = ["--region", "eu-west-1", "--output", "json", "--no-cli-pager", "--cli-connect-timeout", "5", "--cli-read-timeout", "30"]
assert args[:len(prefix)] == prefix
args = args[len(prefix):]
record = json.loads((root / "aws.json").read_text())
settings = record["settings"]
operation = args[1]
if record.get("fail") == operation:
    print("AccessDenied: internal error detail", file=sys.stderr)
    sys.exit(254)
if args == ["sts", "get-caller-identity"]:
    output = record["identity"]
elif args == ["ec2", "describe-vpcs", "--vpc-ids", settings["vpc_id"]]:
    output = {"Vpcs": [record["vpc"]]}
elif args == ["ec2", "describe-route-tables", "--route-table-ids", *settings["route_table_ids"]]:
    output = {"RouteTables": record["route_tables"]}
elif args[:3] == ["ec2", "describe-vpc-peering-connections", "--filters"]:
    assert len(args) == 4
    assert args[3] in [f"Name={side}-vpc-info.vpc-id,Values={settings['vpc_id']}" for side in ("requester", "accepter")]
    output = {"VpcPeeringConnections": record["peerings"]}
elif args == ["cloudformation", "describe-stacks", "--stack-name", settings["stack_name"]]:
    if record["stack"] is None:
        print(f"An error occurred (ValidationError) when calling the DescribeStacks operation: Stack with id {settings['stack_name']} does not exist", file=sys.stderr)
        sys.exit(254)
    output = {"Stacks": [record["stack"]]}
elif args == ["cloudformation", "list-stack-resources", "--stack-name", settings["stack_name"]]:
    output = {"StackResourceSummaries": record["stack_resources"]}
else:
    sys.exit("Unexpected AWS operation: " + repr(args))
print(json.dumps(output))
''')
        aws.chmod(0o700)

    def write_inputs(self):
        for name, value in (("connection", self.config), ("customer", self.inventory["customer"]),
                            ("central", self.inventory["monitoring"])):
            (self.directory / f"monitoring-{name}.json").write_text(json.dumps(value))

    def inspect(self, side="customer"):
        self.write_inputs()
        (self.directory / "aws.json").write_text(json.dumps(self.inventory[side]))
        (self.directory / "calls.jsonl").write_text("")
        return subprocess.run(["/bin/bash", str(ROOT / "inspect.sh"), side,
                               str(self.directory / "monitoring-connection.json")],
                              env=self.env, text=True, capture_output=True, timeout=15)

    def report(self):
        self.write_inputs()
        result = subprocess.run([str(self.bin / "jq"), "-n", "--slurpfile", "config",
                                 str(self.directory / "monitoring-connection.json"),
                                 "--slurpfile", "customer", str(self.directory / "monitoring-customer.json"),
                                 "--slurpfile", "monitoring", str(self.directory / "monitoring-central.json"),
                                 "-f", str(ROOT / "inspection-report.jq")],
                                env=self.env, text=True, capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def connect(self, managed=False, reverse=False):
        customer, central = self.inventory.values()
        requester, accepter = (central, customer) if reverse else (customer, central)
        peer = {"VpcPeeringConnectionId": "pcx-12345678", "Status": {"Code": "active"}}
        for key, side in (("RequesterVpcInfo", requester), ("AccepterVpcInfo", accepter)):
            peer[key] = {"VpcId": side["vpc"]["VpcId"], "OwnerId": side["identity"]["Account"], "Region": "eu-west-1"}
        for side, other in ((customer, central), (central, customer)):
            side["peerings"] = [copy.deepcopy(peer)]
            for table in side["route_tables"]:
                table["Routes"].append({"DestinationCidrBlock": other["vpc"]["CidrBlock"],
                                        "VpcPeeringConnectionId": peer["VpcPeeringConnectionId"], "State": "active"})
                if managed:
                    side["stack_resources"].append({"ResourceType": "AWS::EC2::Route", "ResourceStatus": "CREATE_COMPLETE",
                                                    "PhysicalResourceId": table["RouteTableId"] + "|" + other["vpc"]["CidrBlock"]})
            if managed:
                name = side["settings"]["stack_name"]
                side["stack"] = {"StackName": name, "StackId": f"arn:aws:cloudformation:eu-west-1:{side['identity']['Account']}:stack/{name}/uuid",
                                 "StackStatus": "CREATE_COMPLETE"}
        if managed:
            customer["stack_resources"].append({"ResourceType": "AWS::EC2::VPCPeeringConnection", "ResourceStatus": "CREATE_COMPLETE",
                                                "PhysicalResourceId": peer["VpcPeeringConnectionId"]})

    def test_reads_only_approved_resources_in_each_account_and_handles_absent_stack(self):
        for side in self.inventory:
            with self.subTest(side=side):
                result = self.inspect(side)
                self.assertEqual(result.returncode, 0, result.stderr)
                output = json.loads(result.stdout)
                self.assertIsNone(output["stack"])
                self.assertEqual(output["route_tables"], self.inventory[side]["route_tables"])
                calls = (self.directory / "calls.jsonl").read_text().splitlines()
                self.assertEqual(len(calls), 6)
                self.assertEqual(json.loads(calls[0])[-2:], ["sts", "get-caller-identity"])

    def test_wrong_role_stops_before_ec2_and_denied_stack_read_is_not_absence(self):
        self.inventory["customer"]["identity"]["Arn"] = "arn:aws:sts::111111111111:assumed-role/other/session"
        result = self.inspect()
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, "")
        self.assertEqual(len((self.directory / "calls.jsonl").read_text().splitlines()), 1)
        self.inventory["customer"]["identity"]["Arn"] = "arn:aws:sts::111111111111:assumed-role/monitoring-network-provisioning/test"
        self.inventory["customer"]["fail"] = "describe-stacks"
        result = self.inspect()
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, "")
        self.assertIn("describe-stacks failed", result.stderr)

    def test_timeout_stops_without_partial_inventory_or_further_reads(self):
        (self.bin / "timeout").unlink()
        (self.bin / "timeout").write_text('#!/bin/sh\n[ "$1 $2 $3" = "-k 5 60" ] || exit 99\nexit 124\n')
        (self.bin / "timeout").chmod(0o700)
        result = self.inspect()
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, "")
        self.assertIn("exit 124", result.stderr)
        self.assertEqual((self.directory / "calls.jsonl").read_text(), "")

    def test_pending_duplicate_peering_requires_review(self):
        self.connect(managed=True)
        for side in self.inventory.values():
            peer = copy.deepcopy(side["peerings"][0])
            peer["VpcPeeringConnectionId"] = "pcx-aaaaaaaa"
            peer["Status"]["Code"] = "pending-acceptance"
            side["peerings"].append(peer)
        blockers = self.report()["blockers"]
        self.assertIn("multiple_live_peerings", blockers)
        self.assertIn("peering_not_active", blockers)

    def test_wrong_vpc_or_route_table_ownership_is_rejected(self):
        for target in (self.inventory["customer"]["vpc"], self.inventory["customer"]["route_tables"][0]):
            original = target.copy()
            for field, value in (("OwnerId", "333333333333"), ("VpcId", "vpc-aaaaaaaaaaaaaaaaa")):
                with self.subTest(field=field):
                    target[field] = value
                    result = self.inspect()
                    self.assertEqual(result.returncode, 2)
                    self.assertEqual(result.stdout, "")
                    target.update(original)

    def test_clean_network_is_inspected_without_claiming_connectivity(self):
        report = self.report()
        self.assertEqual(report["status"], "inspection_passed")
        self.assertFalse(report["network_changed"])
        self.assertFalse(report["preview_created"])
        self.assertEqual(report["connectivity"], "not_tested")
        self.assertEqual(report["relevant_routes"], [])

    def test_manual_reverse_peering_requires_migration_review(self):
        self.connect(reverse=True)
        report = self.report()
        self.assertEqual(report["status"], "review_required")
        self.assertEqual(set(report["blockers"]), {"peering_outside_configured_stack", "route_outside_configured_stack",
                                                   "peering_direction_or_identity_mismatch"})
        self.assertEqual(len(report["relevant_routes"]), 4)

    def test_owned_connection_reads_stack_membership_and_ignores_unrelated_routes(self):
        self.connect(managed=True)
        self.inventory["monitoring"]["route_tables"][0]["Routes"].append(
            {"DestinationCidrBlock": "192.168.0.0/16", "State": "blackhole", "VpcPeeringConnectionId": "pcx-aaaaaaaa"})
        result = self.inspect()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["stack_resources"], self.inventory["customer"]["stack_resources"])
        self.assertEqual(self.report()["blockers"], [])

    def test_drift_busy_stack_service_role_and_route_conflicts_require_review(self):
        self.connect(managed=True)
        self.inventory["customer"]["route_tables"][0]["Routes"].pop()
        self.inventory["customer"]["stack"]["StackStatus"] = "UPDATE_IN_PROGRESS"
        self.inventory["customer"]["stack"]["RoleARN"] = "arn:aws:iam::111111111111:role/other"
        route = self.inventory["monitoring"]["route_tables"][0]["Routes"][-1]
        route.update(State="blackhole", VpcPeeringConnectionId="pcx-aaaaaaaa", DestinationCidrBlock="10.20.0.0/24")
        blockers = self.report()["blockers"]
        for expected in ("stack_resource_missing_or_outside_scope", "stack_requires_review", "stack_has_service_role",
                         "route_not_active", "route_target_mismatch", "overlapping_route_requires_review"):
            self.assertIn(expected, blockers)

    def test_inconsistent_peering_reads_secondary_cidr_and_overlapping_vpcs(self):
        self.connect(managed=True)
        self.inventory["monitoring"]["peerings"] = []
        self.inventory["customer"]["vpc"]["CidrBlockAssociationSet"].append(
            {"CidrBlock": "10.13.0.0/16", "CidrBlockState": {"State": "associated"}})
        self.inventory["customer"]["vpc"]["CidrBlock"] = "10.13.0.0/16"
        blockers = self.report()["blockers"]
        for expected in ("peering_inventory_changed_or_inconsistent", "unsupported_ipv4_cidr_layout", "overlapping_vpc_cidrs"):
            self.assertIn(expected, blockers)

    def test_workflow_reports_review_reasons_and_retains_report_on_failure(self):
        self.connect(reverse=True)
        self.write_inputs()
        workflow = yaml.safe_load((ROOT.parents[2] / ".github/workflows/monitoring-network.yml").read_text())
        step = next(step for step in workflow["jobs"]["configuration"]["steps"] if step.get("id") == "inspection")
        summary, outputs = self.directory / "summary", self.directory / "outputs"
        result = subprocess.run(["/bin/bash", "-euo", "pipefail", "-c", step["run"]], cwd=ROOT.parents[2],
                                env=dict(self.env, RUNNER_TEMP=str(self.directory), GITHUB_STEP_SUMMARY=str(summary),
                                         GITHUB_OUTPUT=str(outputs)), text=True, capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("review_required", summary.read_text())
        self.assertIn("peering_direction_or_identity_mismatch", summary.read_text())
        self.assertIn("report_created=true", outputs.read_text())
        self.assertEqual(json.loads((self.directory / "monitoring-inspection.json").read_text())["status"], "review_required")


if __name__ == "__main__":
    unittest.main()
