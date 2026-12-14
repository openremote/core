"""Offline policy guardrails, not an IAM authorization simulator."""
import re
import unittest
from pathlib import Path

import yaml


class TemplateLoader(yaml.SafeLoader):
    pass


def intrinsic(loader, tag, node):
    return {"Ref" if tag == "Ref" else "Fn::" + tag: loader.construct_scalar(node)}


TemplateLoader.add_multi_constructor("!", intrinsic)
TEMPLATE = Path(__file__).resolve().parents[1] / "cloudformation-customer-role.yml"
STACK_ARN = "arn:${AWS::Partition}:cloudformation:${AWS::Region}:${AWS::AccountId}:stack/${NetworkStackName}/*"
VPC_ARN = "arn:${AWS::Partition}:ec2:${AWS::Region}:${AWS::AccountId}:vpc/${CustomerVpcId}"
PEER_ARN = "arn:${AWS::Partition}:ec2:${AWS::Region}:${AWS::AccountId}:vpc-peering-connection/*"


class CustomerRoleTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.template = yaml.load(TEMPLATE.read_text(), Loader=TemplateLoader)
        cls.role = cls.template["Resources"]["CustomerNetworkRole"]["Properties"]
        cls.statements = cls.role["Policies"][0]["PolicyDocument"]["Statement"]
        cls.by_sid = {statement["Sid"]: statement for statement in cls.statements}

    def test_oidc_trust_is_exact_repository_environment_and_audience(self):
        trust = self.role["AssumeRolePolicyDocument"]["Statement"]
        self.assertEqual(len(trust), 1)
        self.assertEqual(trust[0]["Effect"], "Allow")
        self.assertEqual(trust[0]["Action"], "sts:AssumeRoleWithWebIdentity")
        self.assertEqual(trust[0]["Principal"], {"Federated": {"Fn::Sub":
            "arn:${AWS::Partition}:iam::${AWS::AccountId}:oidc-provider/token.actions.githubusercontent.com"}})
        self.assertEqual(trust[0]["Condition"], {"StringEquals": {
            "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
            "token.actions.githubusercontent.com:sub": {"Fn::Sub":
                "repo:${GitHubRepository}:environment:${GitHubEnvironment}"}}})

    def test_only_one_role_and_no_privilege_administration(self):
        self.assertEqual(set(self.template["Resources"]), {"CustomerNetworkRole"})
        self.assertEqual(self.template["Resources"]["CustomerNetworkRole"]["Type"], "AWS::IAM::Role")
        self.assertNotIn("ManagedPolicyArns", self.role)
        self.assertEqual(len(self.role["Policies"]), 1)
        actions = set()
        for statement in self.statements:
            self.assertEqual(statement["Effect"], "Allow")
            self.assertNotIn("NotAction", statement)
            self.assertNotIn("NotResource", statement)
            values = statement["Action"]
            actions.update([values] if isinstance(values, str) else values)
        self.assertFalse(any("*" in action for action in actions))
        self.assertEqual({a for a in actions if not a.startswith(("ec2:", "cloudformation:"))}, {"sts:AssumeRole"})
        ec2_writes = {a for a in actions if a.startswith("ec2:") and not a.startswith("ec2:Describe")}
        self.assertEqual(ec2_writes, {
            "ec2:CreateVpcPeeringConnection", "ec2:DeleteVpcPeeringConnection",
            "ec2:CreateTags", "ec2:DeleteTags", "ec2:CreateRoute", "ec2:ReplaceRoute", "ec2:DeleteRoute"})
        self.assertEqual(self.by_sid["AssumeCentralAcceptanceRole"]["Resource"], {"Ref": "AcceptanceRoleArn"})

    def test_cloudformation_is_one_stack_using_change_sets_without_service_role(self):
        actions = set()
        for statement in self.statements:
            values = statement["Action"]
            values = [values] if isinstance(values, str) else values
            if any(a.startswith("cloudformation:") for a in values):
                if statement["Sid"] == "PreviewLanguageExtensions":
                    self.assertEqual(values, ["cloudformation:CreateChangeSet"])
                    self.assertEqual(statement["Resource"], {"Fn::Sub":
                        "arn:${AWS::Partition}:cloudformation:${AWS::Region}:aws:transform/LanguageExtensions"})
                else:
                    self.assertEqual(statement["Resource"], {"Fn::Sub": STACK_ARN})
                actions.update(values)
        self.assertIn("PreviewLanguageExtensions", self.by_sid)
        self.assertIn("cloudformation:CreateChangeSet", actions)
        self.assertIn("cloudformation:ExecuteChangeSet", actions)
        self.assertIn("cloudformation:DeleteChangeSet", actions)
        self.assertNotIn("cloudformation:DeleteStack", actions)
        self.assertNotIn("cloudformation:CreateStack", actions)
        self.assertNotIn("cloudformation:UpdateStack", actions)
        self.assertEqual(self.by_sid["PreviewDedicatedStack"]["Condition"], {"Null": {"cloudformation:RoleArn": "true"}})

    def test_peering_writes_bind_both_vpcs_and_connection_ownership(self):
        self.assertEqual(self.by_sid["RequestFromCustomerVpc"]["Resource"], {"Fn::Sub": VPC_ARN})
        for sid in ("CreateConfiguredPeering", "DeleteOwnedConfiguredPeering"):
            statement = self.by_sid[sid]
            self.assertEqual(statement["Resource"], {"Fn::Sub": PEER_ARN})
            self.assertEqual(statement["Condition"]["ArnEquals"], {
                "ec2:RequesterVpc": {"Fn::Sub": VPC_ARN},
                "ec2:AccepterVpc": {"Ref": "MonitoringVpcArn"}})
        self.assertEqual(self.by_sid["CreateConfiguredPeering"]["Condition"]["StringEquals"], {
            "aws:RequestTag/openremote:monitoring-network": {"Ref": "NetworkStackName"}})
        self.assertEqual(self.by_sid["DeleteOwnedConfiguredPeering"]["Condition"]["StringEquals"], {
            "ec2:ResourceTag/openremote:monitoring-network": {"Ref": "NetworkStackName"}})
        self.assertEqual(self.by_sid["TagPeeringOnCreation"]["Condition"]["StringEquals"], {
            "ec2:CreateAction": "CreateVpcPeeringConnection",
            "aws:RequestTag/openremote:monitoring-network": {"Ref": "NetworkStackName"}})
        self.assertEqual(self.by_sid["UpdateOwnedPeeringTags"]["Condition"], {
            "StringEquals": {"ec2:ResourceTag/openremote:monitoring-network": {"Ref": "NetworkStackName"}},
            "ForAllValues:StringNotEquals": {"aws:TagKeys": "openremote:monitoring-network"}})

    def test_route_writes_require_vpc_and_explicit_table_list(self):
        routes = self.by_sid["ManageRoutesInApprovedTables"]
        self.assertEqual(routes["Resource"], {"Fn::Sub":
            "arn:${AWS::Partition}:ec2:${AWS::Region}:${AWS::AccountId}:route-table/*"})
        self.assertEqual(routes["Condition"], {
            "ArnEquals": {"ec2:Vpc": {"Fn::Sub": VPC_ARN}},
            "StringEquals": {"ec2:RouteTableID": {"Ref": "CustomerRouteTableIds"}}})
        broad = [s for s in self.statements if s["Resource"] == "*"]
        self.assertEqual(len(broad), 1)
        self.assertTrue(all(a.startswith("ec2:Describe") for a in broad[0]["Action"]))
        self.assertEqual(broad[0]["Condition"], {"StringEquals": {"aws:RequestedRegion": {"Ref": "AWS::Region"}}})

    def test_inputs_reject_wildcards_and_ambiguous_identifiers(self):
        parameters = self.template["Parameters"]
        self.assertEqual({name for name, value in parameters.items() if "Default" in value}, {"GitHubEnvironment"})
        self.assertEqual(parameters["CustomerVpcId"]["Type"], "AWS::EC2::VPC::Id")
        self.assertEqual(parameters["CustomerRouteTableIds"]["Type"], "CommaDelimitedList")
        table_pattern = parameters["CustomerRouteTableIds"]["AllowedPattern"]
        self.assertIsNotNone(re.fullmatch(table_pattern, "rtb-0123456789abcdef0"))
        for table in ("*", "rtb-*", "rtb-xyz", "", "rtb-123"):
            self.assertIsNone(re.fullmatch(table_pattern, table))
        accepted = {
            "RoleName": "monitoring-network-provisioning",
            "GitHubRepository": "openremote@4995595/core@50994619",
            "GitHubEnvironment": "monitoring-network",
            "NetworkStackName": "monitoring-network-primary",
            "MonitoringVpcArn": "arn:aws:ec2:eu-west-1:123456789012:vpc/vpc-0123456789abcdef0",
            "AcceptanceRoleArn": "arn:aws:iam::123456789012:role/monitoring-acceptance",
        }
        for name, value in accepted.items():
            pattern = parameters[name]["AllowedPattern"]
            with self.subTest(parameter=name):
                self.assertIsNotNone(re.fullmatch(pattern, value))
                self.assertIsNone(re.fullmatch(pattern, "*"))
                self.assertIsNone(re.fullmatch(pattern, value + "*"))
                self.assertIsNone(re.fullmatch(pattern, ""))
        for value in ("openremote/core", "openremote@4995595/core", "openremote/core@50994619",
                      "repo:openremote@4995595/core@50994619", "openremote@*/core@50994619",
                      "openremote@4995595/core@50994619:environment:other"):
            self.assertIsNone(re.fullmatch(parameters["GitHubRepository"]["AllowedPattern"], value))
        for value in ("path/role", "role?", "arn:aws:iam::123456789012:role/name"):
            self.assertIsNone(re.fullmatch(parameters["RoleName"]["AllowedPattern"], value))
        self.assertIsNone(re.fullmatch(parameters["GitHubEnvironment"]["AllowedPattern"], "monitoring:production"))


if __name__ == "__main__":
    unittest.main()
