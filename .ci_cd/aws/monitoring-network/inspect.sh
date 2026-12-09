#!/usr/bin/env bash
# Inspect one account using its already-assumed provisioning role. No AWS writes.
set -euo pipefail
export LC_ALL=C AWS_PAGER=''
fail() { printf 'Network inspection failed: %s\n' "$1" >&2; exit 2; }
[[ $# == 2 && ( "$1" == customer || "$1" == monitoring ) ]] ||
  fail 'Usage: inspect.sh customer|monitoring RESOLVED_CONNECTION_JSON'
side=$1
connection=$2
for tool in aws jq timeout mktemp; do
  command -v "$tool" >/dev/null || fail "Required command is not installed: $tool"
done
# Input is the validated artifact from connection.sh, not a second SSM read.
settings=$(jq -ce --arg side "$side" '.connection[$side]' "$connection") || fail 'Missing connection settings'
account=$(jq -er --arg side "$side" '.accounts[$side] | select(test("^[0-9]{12}\\z"))' "$connection") || fail 'Invalid account'
region=$(jq -er '.connection.region | select(. == "eu-west-1")' "$connection") || fail 'Unsupported region'
role=$(jq -er --arg account "$account" '.provisioning_role_arn |
  select(test("^arn:aws:iam::" + $account + ":role/[A-Za-z0-9+=,.@_-]{1,64}\\z"))' <<< "$settings") || fail 'Invalid role'
vpc_id=$(jq -er '.vpc_id | select(test("^vpc-([0-9a-f]{8}|[0-9a-f]{17})\\z"))' <<< "$settings") || fail 'Invalid VPC'
stack_name=$(jq -er '.stack_name | select(test("^[A-Za-z][A-Za-z0-9-]{0,127}\\z"))' <<< "$settings") || fail 'Invalid stack name'
jq -e '.route_table_ids | type == "array" and length > 0 and length == (unique | length)
  and all(.[]; type == "string" and test("^rtb-([0-9a-f]{8}|[0-9a-f]{17})\\z"))' <<< "$settings" >/dev/null || fail 'Invalid route table list'
tables=()
while IFS= read -r table; do tables+=("$table"); done < <(jq -r '.route_table_ids[]' <<< "$settings")
umask 077
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
aws_command=(aws --region "$region" --output json --no-cli-pager --cli-connect-timeout 5 --cli-read-timeout 30)
read_aws() {
  local status
  if timeout -k 5 60 "${aws_command[@]}" "$@" > "$work/response" 2> "$work/error"; then
    jq -ce -s 'select(length == 1) | .[0] | select(type == "object")' "$work/response" || fail "Invalid AWS $1 $2 response"
  else
    status=$?
    # Only this exact service error means absence. AccessDenied/timeouts never do.
    if [[ "$1 $2" == 'cloudformation describe-stacks' && "$status" == 254 &&
          $(< "$work/error") == *'(ValidationError)'* &&
          $(< "$work/error") == *"Stack with id $stack_name does not exist"* ]]; then
      printf '{"Stacks":[]}\n'
    else
      fail "AWS $1 $2 failed (exit $status); inspect authorization or retry the read"
    fi
  fi
}
identity=$(read_aws sts get-caller-identity)
jq -e --arg account "$account" --arg prefix "arn:aws:sts::$account:assumed-role/${role##*/}/" '
  .Account == $account and (.Arn | type == "string" and startswith($prefix))
' <<< "$identity" >/dev/null || fail 'Authenticated account or role does not match the selected side'
vpc=$(read_aws ec2 describe-vpcs --vpc-ids "$vpc_id")
jq -e --arg account "$account" --arg id "$vpc_id" '
  (.Vpcs | length) == 1 and (.Vpcs[0] | .VpcId == $id and .OwnerId == $account and .State == "available")
' <<< "$vpc" >/dev/null || fail 'VPC is missing, unavailable or belongs to another account'
routes=$(read_aws ec2 describe-route-tables --route-table-ids "${tables[@]}")
jq -e --arg account "$account" --arg vpc "$vpc_id" --argjson ids "$(jq '.route_table_ids' <<< "$settings")" '
  ([.RouteTables[].RouteTableId] | sort) == ($ids | sort) and
  all(.RouteTables[]; .VpcId == $vpc and .OwnerId == $account and (.Routes | type == "array"))
' <<< "$routes" >/dev/null || fail 'Route tables do not match the approved account, VPC and table list'
requester=$(read_aws ec2 describe-vpc-peering-connections --filters "Name=requester-vpc-info.vpc-id,Values=$vpc_id")
accepter=$(read_aws ec2 describe-vpc-peering-connections --filters "Name=accepter-vpc-info.vpc-id,Values=$vpc_id")
for response in "$requester" "$accepter"; do
  jq -e '.VpcPeeringConnections | type == "array"' <<< "$response" >/dev/null || fail 'Invalid peering inventory'
done
stack=$(read_aws cloudformation describe-stacks --stack-name "$stack_name")
jq -e --arg name "$stack_name" --arg prefix "arn:aws:cloudformation:$region:$account:stack/$stack_name/" '
  (.Stacks | type == "array" and length <= 1) and
  all(.Stacks[]; .StackName == $name and (.StackId | startswith($prefix)))
' <<< "$stack" >/dev/null || fail 'Unexpected CloudFormation stack identity'
resources='{"StackResourceSummaries":[]}'
if [[ $(jq '.Stacks | length' <<< "$stack") == 1 ]]; then
  resources=$(read_aws cloudformation list-stack-resources --stack-name "$stack_name")
  jq -e '.StackResourceSummaries | type == "array"' <<< "$resources" >/dev/null || fail 'Invalid stack resource inventory'
fi
jq -n --arg side "$side" --argjson settings "$settings" --argjson identity "$identity" \
  --argjson vpc "$vpc" --argjson routes "$routes" --argjson requester "$requester" \
  --argjson accepter "$accepter" --argjson stack "$stack" --argjson resources "$resources" '
  {side: $side, observed_at: (now | todateiso8601), settings: $settings,
   identity: ($identity | {Account, Arn}), vpc: $vpc.Vpcs[0], route_tables: $routes.RouteTables,
   peerings: (($requester.VpcPeeringConnections + $accepter.VpcPeeringConnections) | unique_by(.VpcPeeringConnectionId)),
   stack: ($stack.Stacks[0] // null), stack_resources: $resources.StackResourceSummaries}
'
