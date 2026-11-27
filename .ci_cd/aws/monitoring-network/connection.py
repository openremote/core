#!/usr/bin/env python3
"""Read and validate approved connection settings; never change AWS resources."""
import argparse
import json
import re
import subprocess
import sys

REGION = "eu-west-1"
PARAMETER_PREFIX = "/Monitoring/Connections/"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def matches(value, pattern):
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "JSON contains a duplicate field")
        result[key] = value
    return result


def read_json(value):
    require(isinstance(value, str), "Expected JSON text")
    try:
        return json.loads(value, object_pairs_hook=unique_object)
    except json.JSONDecodeError as error:
        raise ValueError("Invalid JSON syntax") from error


def fields(value, expected, location):
    require(isinstance(value, dict) and set(value) == set(expected),
            f"{location} must contain exactly: {', '.join(sorted(expected))}")


def role_account(value, location):
    require(matches(value, r"arn:aws:iam::[0-9]{12}:role/[A-Za-z0-9+=,.@_-]{1,64}"),
            f"{location} must be a commercial AWS IAM ARN with a pathless role name")
    return value.split(":")[4]


def validate_connection(connection, central_account):
    fields(connection, {"region", "customer", "monitoring"}, "Connection")
    require(connection["region"] == REGION, f"region must be {REGION}")
    accounts = {}
    for side in ("customer", "monitoring"):
        expected = {"stack_name", "provisioning_role_arn", "vpc_id", "route_table_ids"}
        if side == "monitoring":
            expected.add("acceptance_role_arn")
        settings = connection[side]
        fields(settings, expected, side)
        require(matches(settings["stack_name"], r"[A-Za-z][A-Za-z0-9-]{0,127}"),
                f"{side}.stack_name must be a valid CloudFormation stack name")
        accounts[side] = role_account(settings["provisioning_role_arn"],
                                      f"{side}.provisioning_role_arn")
        require(matches(settings["vpc_id"], r"vpc-([0-9a-f]{8}|[0-9a-f]{17})"),
                f"{side}.vpc_id must be a VPC ID")
        tables = settings["route_table_ids"]
        require(isinstance(tables, list) and bool(tables),
                f"{side}.route_table_ids must be a nonempty list")
        require(all(matches(table, r"rtb-([0-9a-f]{8}|[0-9a-f]{17})") for table in tables),
                f"{side}.route_table_ids must contain only route-table IDs")
        require(len(set(tables)) == len(tables), f"{side}.route_table_ids contains duplicates")
    require(accounts["monitoring"] == central_account,
            "Monitoring role account must match the authenticated configuration account")
    require(accounts["customer"] != accounts["monitoring"],
            "Customer and monitoring accounts must be different")
    monitoring = connection["monitoring"]
    require(role_account(monitoring["acceptance_role_arn"], "monitoring.acceptance_role_arn")
            == accounts["monitoring"], "Acceptance role must belong to the monitoring account")
    require(monitoring["acceptance_role_arn"] != monitoring["provisioning_role_arn"],
            "Acceptance and central provisioning roles must be separate")
    return accounts


def aws_json(service, operation, *arguments, profile=None):
    command = ["aws", "--region", REGION, "--output", "json", "--no-cli-pager"]
    if profile:
        command += ["--profile", profile]
    command += [service, operation, *arguments]
    try:
        result = subprocess.run(command, check=True, capture_output=True, text=True, timeout=60)
    except FileNotFoundError as error:
        raise ValueError("AWS CLI is not installed") from error
    except subprocess.TimeoutExpired as error:
        raise ValueError(f"AWS {service} {operation} timed out") from error
    except subprocess.CalledProcessError as error:
        # Never echo the parameter response or arbitrary CLI output into failure logs.
        raise ValueError(f"AWS {service} {operation} failed; check credentials, permissions and parameter name") from error
    return read_json(result.stdout)


def lookup(name, profile=None):
    require(matches(name, r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}"),
            "Connection name must be 1–128 letters, digits, dots, underscores or hyphens, starting with a letter or digit")
    identity = aws_json("sts", "get-caller-identity", profile=profile)
    require(isinstance(identity, dict) and matches(identity.get("Account"), r"[0-9]{12}"),
            "AWS caller identity did not return an account ID")
    account = identity["Account"]
    name = PARAMETER_PREFIX + name
    response = aws_json("ssm", "get-parameter", "--name", name, profile=profile)
    parameter = response.get("Parameter") if isinstance(response, dict) else None
    require(isinstance(parameter, dict), "SSM response is missing Parameter")
    arn = f"arn:aws:ssm:{REGION}:{account}:parameter{name}"
    require(parameter.get("Name") == name and parameter.get("ARN") == arn,
            "SSM parameter name, account or region does not match the requested configuration")
    require(parameter.get("Type") == "String" and parameter.get("DataType") == "text",
            "Connection parameter must be String with data type text")
    version = parameter.get("Version")
    require(type(version) is int and version > 0, "SSM parameter has no valid version")
    connection = read_json(parameter.get("Value"))
    accounts = validate_connection(connection, account)
    return {
        "parameter": {"name": name, "arn": arn, "version": version},
        "accounts": accounts,
        "connection": connection,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("connection", help="Approved account/connection name, not a parameter path")
    parser.add_argument("--profile", help="Optional local AWS CLI profile; workflows use existing OIDC credentials")
    args = parser.parse_args(argv)
    try:
        resolved = lookup(args.connection, args.profile)
    except (ValueError, OSError) as error:
        print(f"Connection lookup failed: {error}", file=sys.stderr)
        return 2
    print(json.dumps(resolved, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
