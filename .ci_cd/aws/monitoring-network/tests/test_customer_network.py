"""Offline resource boundaries; live peering acceptance is validated separately."""
import re
import unittest
from pathlib import Path

import yaml

from test_customer_role import TemplateLoader


class CustomerNetworkTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        path = Path(__file__).resolve().parents[1] / "cloudformation-customer-network.yml"
        cls.template = yaml.load(path.read_text(), Loader=TemplateLoader)

    def test_only_customer_peering_and_explicit_destination_routes(self):
        resources = self.template["Resources"]
        self.assertEqual(set(resources), {"MonitoringPeering", "Fn::ForEach::CustomerRoutes"})
        self.assertEqual(resources["MonitoringPeering"]["Type"], "AWS::EC2::VPCPeeringConnection")
        self.assertEqual(resources["MonitoringPeering"]["Properties"], {
            "VpcId": {"Ref": "CustomerVpcId"},
            "PeerOwnerId": {"Ref": "MonitoringAccountId"},
            "PeerVpcId": {"Ref": "MonitoringVpcId"},
            "PeerRegion": {"Ref": "AWS::Region"},
            "PeerRoleArn": {"Ref": "AcceptanceRoleArn"},
            "Tags": [
                {"Key": "openremote:monitoring-network", "Value": {"Ref": "AWS::StackName"}},
                {"Key": "Name", "Value": {"Ref": "AWS::StackName"}},
            ],
        })
        self.assertEqual(self.template["Transform"], "AWS::LanguageExtensions")
        identifier, collection, fragment = resources["Fn::ForEach::CustomerRoutes"]
        self.assertEqual(identifier, "RouteTableId")
        self.assertEqual(collection, {"Ref": "CustomerRouteTableIds"})
        self.assertEqual(fragment, {"MonitoringRoute&{RouteTableId}": {
            "Type": "AWS::EC2::Route",
            "Properties": {
                "RouteTableId": {"Ref": "RouteTableId"},
                "DestinationCidrBlock": {"Ref": "MonitoringVpcCidr"},
                "VpcPeeringConnectionId": {"Ref": "MonitoringPeering"},
            },
        }})
        self.assertEqual(self.template["Outputs"]["PeeringConnectionId"]["Value"], {"Ref": "MonitoringPeering"})

    def test_required_inputs_match_role_boundaries(self):
        parameters = self.template["Parameters"]
        self.assertFalse(any("Default" in p for p in parameters.values()))
        self.assertEqual(parameters["CustomerVpcId"]["Type"], "AWS::EC2::VPC::Id")
        self.assertEqual(parameters["CustomerRouteTableIds"]["Type"], "CommaDelimitedList")
        role_path = Path(__file__).resolve().parents[1] / "cloudformation-customer-role.yml"
        role_parameters = yaml.load(role_path.read_text(), Loader=TemplateLoader)["Parameters"]
        for key in ("CustomerRouteTableIds", "AcceptanceRoleArn"):
            self.assertEqual(parameters[key]["AllowedPattern"], role_parameters[key]["AllowedPattern"])
        patterns = {name: p["AllowedPattern"] for name, p in parameters.items() if "AllowedPattern" in p}
        for name, pattern in patterns.items():
            with self.subTest(parameter=name):
                self.assertIsNone(re.fullmatch(pattern, ""))
                self.assertIsNone(re.fullmatch(pattern, "*"))
        cidr = patterns["MonitoringVpcCidr"]
        for value in ("10.20.0.0/16", "172.20.0.0/20", "192.168.0.0/28"):
            self.assertIsNotNone(re.fullmatch(cidr, value))
        for value in ("0.0.0.0/0", "10.20.0.0/8", "10.20.0.0/33", "999.1.1.1/16", "::/0"):
            self.assertIsNone(re.fullmatch(cidr, value))


if __name__ == "__main__":
    unittest.main()
