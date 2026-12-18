#!/usr/bin/env bash
# Read and validate approved connection settings; never change AWS resources.
set -euo pipefail
export LC_ALL=C

fail() {
  printf 'Connection lookup failed: %s\n' "$1" >&2
  exit 2
}

usage() {
  printf '%s\n' 'Usage: connection.sh [--profile PROFILE] CONNECTION' \
    'Read one approved connection from central SSM using existing AWS credentials.'
}

connection_name=''
profile=''
while (($#)); do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --profile)
      (($# >= 2)) && [[ -n "$2" ]] || fail '--profile requires a value'
      profile=$2
      shift 2
      ;;
    --profile=*)
      profile=${1#--profile=}
      [[ -n "$profile" ]] || fail '--profile requires a value'
      shift
      ;;
    -*) fail 'Unknown option; use --help for usage' ;;
    *)
      [[ -z "$connection_name" ]] || fail 'Expected only one connection name'
      connection_name=$1
      shift
      ;;
  esac
done
[[ "$connection_name" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]] ||
  fail 'Connection name must be 1-128 letters, digits, dots, underscores or hyphens, starting with a letter or digit'
for tool in aws jq timeout; do
  command -v "$tool" >/dev/null 2>&1 || fail "Required command is not installed: $tool"
done

region=eu-west-1
parameter_name="/Monitoring/Connections/$connection_name"
aws_command=(aws --region "$region" --output json --no-cli-pager)
if [[ -n "$profile" ]]; then
  aws_command+=(--profile "$profile")
fi

# jq normally keeps the last duplicate key. Streaming preserves every occurrence.
# A scalar/empty container completes at its path; a nonempty container completes
# at the parent of the closing event's path. Each completed path must be unique.
# Multiple JSON documents repeat the root path; empty input has no paths.
unique_json() {
  jq -e --stream --slurp '
    map(if length == 1 then .[0][:-1] else .[0] end)
    | length > 0 and (length == (unique | length))
  ' >/dev/null 2>&1
}

aws_json() {
  local response status
  if response=$(timeout -k 5 60 "${aws_command[@]}" "$@" 2>/dev/null); then
    printf '%s\n' "$response" | unique_json || fail "AWS $1 $2 returned invalid or ambiguous JSON"
    printf '%s\n' "$response"
  else
    status=$?
    if [[ "$status" == 124 || "$status" == 137 ]]; then
      fail "AWS $1 $2 timed out"
    fi
    fail "AWS $1 $2 failed; check credentials, permissions and parameter name"
  fi
}

identity=$(aws_json sts get-caller-identity)
account=$(printf '%s\n' "$identity" | jq -er '
  .Account | select(type == "string") | select(test("^[0-9]{12}\\z"))
' 2>/dev/null) || fail 'AWS caller identity did not return an account ID'
response=$(aws_json ssm get-parameter --name "$parameter_name")
parameter_arn="arn:aws:ssm:$region:$account:parameter$parameter_name"
printf '%s\n' "$response" | jq -e --arg name "$parameter_name" --arg arn "$parameter_arn" '
  .Parameter | type == "object" and .Name == $name and .ARN == $arn
' >/dev/null 2>&1 || fail 'SSM parameter name, account or region does not match the requested configuration'
printf '%s\n' "$response" | jq -e '
  .Parameter | .Type == "String" and .DataType == "text" and (.Value | type == "string")
' >/dev/null 2>&1 || fail 'Connection parameter must be String with data type text'
printf '%s\n' "$response" | jq -e '
  .Parameter.Version | type == "number" and . > 0 and . == floor
' >/dev/null 2>&1 || fail 'SSM parameter has no valid version'

# Validate the raw parameter value before fromjson can collapse duplicate fields.
printf '%s\n' "$response" | jq -r '.Parameter.Value' | unique_json ||
  fail 'Connection value must be one JSON document without duplicate fields'
config=$(printf '%s\n' "$response" | jq -ce '.Parameter.Value | fromjson' 2>/dev/null) ||
  fail 'Invalid connection JSON'
printf '%s\n' "$config" | jq -e 'type == "object" and keys == ["customer", "monitoring", "region"]' >/dev/null 2>&1 ||
  fail 'Connection must contain exactly: customer, monitoring, region'
printf '%s\n' "$config" | jq -e --arg region "$region" '.region == $region' >/dev/null ||
  fail "region must be $region"

role_pattern='^arn:aws:iam::[0-9]{12}:role/[A-Za-z0-9+=,.@_-]{1,64}\z'
for side in customer monitoring; do
  settings=$(printf '%s\n' "$config" | jq -c --arg side "$side" '.[$side]')
  printf '%s\n' "$settings" | jq -e --arg side "$side" '
    type == "object" and keys ==
      ((["stack_name", "provisioning_role_arn", "vpc_id", "route_table_ids"]
        + if $side == "monitoring" then ["acceptance_role_arn"] else [] end) | sort)
  ' >/dev/null 2>&1 || fail "$side has missing or unknown fields"
  printf '%s\n' "$settings" | jq -e '
    .stack_name | type == "string" and test("^[A-Za-z][A-Za-z0-9-]{0,127}\\z")
  ' >/dev/null 2>&1 || fail "$side.stack_name must be a valid CloudFormation stack name"
  printf '%s\n' "$settings" | jq -e --arg pattern "$role_pattern" '
    .provisioning_role_arn | type == "string" and test($pattern)
  ' >/dev/null 2>&1 || fail "$side.provisioning_role_arn must be a commercial AWS IAM ARN with a pathless role name"
  printf '%s\n' "$settings" | jq -e '
    .vpc_id | type == "string" and test("^vpc-([0-9a-f]{8}|[0-9a-f]{17})\\z")
  ' >/dev/null 2>&1 || fail "$side.vpc_id must be a VPC ID"
  printf '%s\n' "$settings" | jq -e '
    .route_table_ids | type == "array" and length > 0
      and all(.[]; type == "string" and test("^rtb-([0-9a-f]{8}|[0-9a-f]{17})\\z"))
      and length == (unique | length)
  ' >/dev/null 2>&1 || fail "$side.route_table_ids must be a nonempty list of unique route-table IDs"
done
printf '%s\n' "$config" | jq -e --arg pattern "$role_pattern" '
  .monitoring.acceptance_role_arn | type == "string" and test($pattern)
' >/dev/null 2>&1 || fail 'monitoring.acceptance_role_arn must be a commercial AWS IAM ARN with a pathless role name'
printf '%s\n' "$config" | jq -e --arg account "$account" '
  (.monitoring.provisioning_role_arn | split(":")[4]) == $account
' >/dev/null || fail 'Monitoring role account must match the authenticated configuration account'
printf '%s\n' "$config" | jq -e --arg account "$account" '
  (.customer.provisioning_role_arn | split(":")[4]) != $account
' >/dev/null || fail 'Customer and monitoring accounts must be different'
printf '%s\n' "$config" | jq -e --arg account "$account" '
  (.monitoring.acceptance_role_arn | split(":")[4]) == $account
' >/dev/null || fail 'Acceptance role must belong to the monitoring account'
printf '%s\n' "$config" | jq -e '
  .monitoring.acceptance_role_arn != .monitoring.provisioning_role_arn
' >/dev/null || fail 'Acceptance and central provisioning roles must be separate'

# Emit only the complete validated result, preserving the existing artifact schema.
printf '%s\n' "$response" | jq --argjson connection "$config" '
  {parameter: {name: .Parameter.Name, arn: .Parameter.ARN, version: .Parameter.Version},
   accounts: {customer: ($connection.customer.provisioning_role_arn | split(":")[4]),
              monitoring: ($connection.monitoring.provisioning_role_arn | split(":")[4])},
   connection: $connection}
'
