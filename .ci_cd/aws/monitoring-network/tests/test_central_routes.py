"""Keep the central stack limited to explicit return-route entries."""
import re
import unittest
from pathlib import Path

import yaml

from test_customer_role import TemplateLoader


class CentralRoutesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        root = Path(__file__).resolve().parents[1]
        cls.template = yaml.load((root / "cloudformation-central-routes.yml").read_text(), Loader=TemplateLoader)
        cls.customer = yaml.load((root / "cloudformation-customer-network.yml").read_text(), Loader=TemplateLoader)

    def test_only_return_routes_with_external_peering(self):
        self.assertEqual(self.template["Transform"], "AWS::LanguageExtensions")
        self.assertEqual(self.template["Resources"], {
            "Fn::ForEach::MonitoringRoutes": [
                "RouteTableId",
                {"Ref": "MonitoringRouteTableIds"},
                {"CustomerRoute&{RouteTableId}": {
                    "Type": "AWS::EC2::Route",
                    "Properties": {
                        "RouteTableId": {"Ref": "RouteTableId"},
                        "DestinationCidrBlock": {"Ref": "CustomerVpcCidr"},
                        "VpcPeeringConnectionId": {"Ref": "PeeringConnectionId"},
                    },
                }},
            ],
        })
        self.assertEqual(self.template["Outputs"]["PeeringConnectionId"]["Value"], {"Ref": "PeeringConnectionId"})

    def test_required_inputs_share_customer_validation(self):
        parameters = self.template["Parameters"]
        self.assertEqual(set(parameters), {"MonitoringRouteTableIds", "CustomerVpcCidr", "PeeringConnectionId"})
        self.assertFalse(any("Default" in p for p in parameters.values()))
        self.assertEqual(parameters["MonitoringRouteTableIds"]["Type"], "CommaDelimitedList")
        for central, customer in (("MonitoringRouteTableIds", "CustomerRouteTableIds"), ("CustomerVpcCidr", "MonitoringVpcCidr")):
            self.assertEqual(parameters[central]["AllowedPattern"], self.customer["Parameters"][customer]["AllowedPattern"])
        pattern = parameters["PeeringConnectionId"]["AllowedPattern"]
        for value in ("pcx-12345678", "pcx-0123456789abcdef0"):
            self.assertIsNotNone(re.fullmatch(pattern, value))
        for value in ("", "*", "pcx-*", "pcx-xyz", "vpc-0123456789abcdef0"):
            self.assertIsNone(re.fullmatch(pattern, value))


if __name__ == "__main__":
    unittest.main()
