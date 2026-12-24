#!/usr/bin/env bash
# Create reviewable CloudFormation proposals; never execute or delete resources.
set -euo pipefail
export LC_ALL=C AWS_PAGER=''
fail() { printf 'Network preview failed: %s\n' "$1" >&2; exit 2; }
[[ ( $# == 3 || $# == 4 ) && ( "$1" == customer || "$1" == monitoring ) ]] ||
  fail 'Usage: preview.sh customer|monitoring INSPECTION_DIRECTORY CHANGE_SET_NAME [apply]'
purpose=${4:-preview}
[[ "$purpose" == preview || "$purpose" == apply ]] || fail 'Invalid proposal purpose'
side=$1
directory=$(cd -- "$2" && pwd)
name=$3
[[ "$name" =~ ^[A-Za-z][A-Za-z0-9-]{0,127}$ ]] || fail 'Invalid change-set name'
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
config="$directory/monitoring-connection.json"
customer="$directory/monitoring-customer.json"
monitoring="$directory/monitoring-central.json"
result="$directory/$side-preview.json"
umask 077
# An incomplete result remains useful if a read, request or process is interrupted.
jq -n --arg side "$side" --arg name "$name" \
  '{side:$side, status:"preview_incomplete", change_set_name:$name, network_changed:false}' > "$result"
# Inspect again with this side's exact role before proposing anything. The other
# side is the same run's snapshot; Preview is not an atomic two-account transaction.
bash "$script_dir/inspect.sh" "$side" "$config" > "$directory/$side-before-preview.json"
if [[ "$side" == customer ]]; then customer="$directory/$side-before-preview.json";
else monitoring="$directory/$side-before-preview.json"; fi
jq -n --slurpfile config "$config" --slurpfile customer "$customer" --slurpfile monitoring "$monitoring" \
  -f "$script_dir/inspection-report.jq" > "$directory/$side-preview-inspection.json"
jq -e '.status == "inspection_passed"' "$directory/$side-preview-inspection.json" >/dev/null ||
  fail 'Inspection requires review; no change set was requested'
account=$(jq -r --arg side "$side" '.accounts[$side]' "$config")
region=$(jq -r '.connection.region' "$config")
stack=$(jq -r --arg side "$side" '.connection[$side].stack_name' "$config")
stack_status=$(jq -r '.stack.StackStatus // "absent"' "$directory/$side-before-preview.json")
case "$stack_status" in
  absent) change_type=CREATE ;;
  CREATE_COMPLETE|UPDATE_COMPLETE) change_type=UPDATE ;;
  *) fail 'Stack requires operator review before another preview' ;;
esac

# Persist exact proposed parameters and route intent for operator review.
if [[ "$side" == customer ]]; then
  template="$script_dir/cloudformation-customer-network.yml"
  jq -n --slurpfile c "$config" --slurpfile m "$monitoring" '
    $c[0] as $c | [
      {ParameterKey:"CustomerVpcId", ParameterValue:$c.connection.customer.vpc_id},
      {ParameterKey:"CustomerRouteTableIds", ParameterValue:($c.connection.customer.route_table_ids|join(","))},
      {ParameterKey:"MonitoringAccountId", ParameterValue:$c.accounts.monitoring},
      {ParameterKey:"MonitoringVpcId", ParameterValue:$c.connection.monitoring.vpc_id},
      {ParameterKey:"MonitoringVpcCidr", ParameterValue:$m[0].vpc.CidrBlock},
      {ParameterKey:"AcceptanceRoleArn", ParameterValue:$c.connection.monitoring.acceptance_role_arn}
    ]' > "$directory/$side-preview-parameters.json"
else
  template="$script_dir/cloudformation-central-routes.yml"
  if [[ "$purpose" == apply ]]; then
    jq -e --arg name "$name" '.side == "customer" and .run_id == $name and
      (.status == "applied" or .status == "unchanged")' "$directory/customer-apply.json" >/dev/null ||
      fail 'Customer Apply must complete in this run first'
  else
    jq -e '.side == "customer" and (.status == "changes_available" or .status == "no_changes")' \
      "$directory/customer-preview.json" >/dev/null || fail 'Customer preview must complete first'
  fi
  jq -n --slurpfile c "$config" --slurpfile inventory "$customer" '
    {stack:$c[0].connection.monitoring.stack_name, destination:$inventory[0].vpc.CidrBlock,
     tables:$c[0].connection.monitoring.route_table_ids}' > "$directory/monitoring-route-intent.json"
  # Any peering change defers the dependent preview, even a modification that may
  # not replace it. Never guess a future peering ID or use the manual connection.
  if [[ "$purpose" == preview ]] && { [[ $(jq -r '.change_set_type' "$directory/customer-preview.json") == CREATE ]] ||
    jq -e 'any(.Changes[]?; .ResourceChange.ResourceType == "AWS::EC2::VPCPeeringConnection")' \
      "$directory/customer-change-set.json" >/dev/null; }; then
    jq -n --arg side "$side" --arg stack "$stack" \
      '{side:$side, stack:$stack, status:"pending_customer_peering", network_changed:false,
        reason:"Central change set requires the resulting customer peering ID; see monitoring-route-intent.json."}' > "$result"
    exit 0
  fi
  peering=$(jq -er '[.stack.Outputs[]? | select(.OutputKey == "PeeringConnectionId") | .OutputValue] |
    select(length == 1) | .[0] | select(test("^pcx-([0-9a-f]{8}|[0-9a-f]{17})$"))' "$customer") ||
    fail 'Customer stack has no unique peering output'
  jq -e --arg peering "$peering" '.peerings | length == 1 and .[0].id == $peering and
    .[0].owned_by_customer_stack and .[0].status == "active"' \
    "$directory/$side-preview-inspection.json" >/dev/null || fail 'Customer peering output does not match inspected connection'
  jq -n --slurpfile c "$config" --slurpfile inventory "$customer" --arg peering "$peering" '[
    {ParameterKey:"MonitoringRouteTableIds", ParameterValue:($c[0].connection.monitoring.route_table_ids|join(","))},
    {ParameterKey:"CustomerVpcCidr", ParameterValue:$inventory[0].vpc.CidrBlock},
    {ParameterKey:"PeeringConnectionId", ParameterValue:$peering}
  ]' > "$directory/$side-preview-parameters.json"
fi
aws_command=(aws --region "$region" --output json --no-cli-pager --cli-connect-timeout 5 --cli-read-timeout 30)
printf 'Requesting %s preview for %s / %s / %s (change set %s)\n' "$change_type" "$account" "$region" "$stack" "$name"
# Always submit the source template. No service role, nested stacks, resource import
# or execution is requested. Preserve stack tags by leaving them unspecified.
if ! timeout -k 5 60 "${aws_command[@]}" cloudformation create-change-set \
  --stack-name "$stack" --change-set-name "$name" --client-token "$name" \
  --change-set-type "$change_type" --template-body "file://$template" \
  --parameters "file://$directory/$side-preview-parameters.json" \
  --description "Monitoring network $purpose proposal from this workflow run" \
  --no-include-nested-stacks > "$directory/$side-create-response.json"; then
  fail "CreateChangeSet failed or timed out; inspect $stack / $name before retrying"
fi
stack_prefix="arn:aws:cloudformation:$region:$account:stack/$stack/"
change_prefix="arn:aws:cloudformation:$region:$account:changeSet/$name/"
jq -e --arg stack "$stack_prefix" --arg change "$change_prefix" '
  (.StackId|startswith($stack)) and (.Id|startswith($change))
' "$directory/$side-create-response.json" >/dev/null || fail 'Unexpected change-set response identity'
change_id=$(jq -r '.Id' "$directory/$side-create-response.json")
stack_id=$(jq -r '.StackId' "$directory/$side-create-response.json")
deadline=$((SECONDS + 300))
status=preview_incomplete
while (( SECONDS < deadline )); do
  timeout -k 5 60 "${aws_command[@]}" cloudformation describe-change-set \
    --stack-name "$stack_id" --change-set-name "$change_id" > "$directory/$side-change-set.json" ||
    fail "DescribeChangeSet failed; inspect $stack / $name"
  jq -e --arg stack "$stack_id" --arg id "$change_id" '
    .StackId == $stack and .ChangeSetId == $id
  ' "$directory/$side-change-set.json" >/dev/null || fail 'Unexpected change-set description identity'
  state=$(jq -r '.Status' "$directory/$side-change-set.json")
  case "$state" in
    CREATE_PENDING|CREATE_IN_PROGRESS) sleep 5 ;;
    CREATE_COMPLETE)
      jq -e '.ExecutionStatus == "AVAILABLE" and (.Changes|type == "array")' \
        "$directory/$side-change-set.json" >/dev/null || fail 'Change set is not available for review'
      status=changes_available
      break ;;
    FAILED)
      reason=$(jq -r '.StatusReason // ""' "$directory/$side-change-set.json")
      if [[ "$change_type" == UPDATE && ( "$reason" == "The submitted information didn't contain changes. Submit different information to create a change set." ||
            "$reason" == "No updates are to be performed." ) ]] &&
        jq -e '(.Changes // []) | length == 0' "$directory/$side-change-set.json" >/dev/null; then
        status=no_changes
        break
      fi
      fail "Change set failed; see $side-change-set.json for the CloudFormation reason" ;;
    *) fail "Unexpected change-set state: $state; inspect it before retrying" ;;
  esac
done
[[ "$status" != preview_incomplete ]] || fail 'Timed out waiting for change set; inspect it before retrying'
jq -n --arg side "$side" --arg stack "$stack" --arg type "$change_type" --arg status "$status" \
  --arg id "$change_id" --arg name "$name" --slurpfile changes "$directory/$side-change-set.json" '
  {side:$side, stack:$stack, status:$status, change_set_type:$type, change_set_id:$id, change_set_name:$name,
   network_changed:false, executed:false,
   changes:[$changes[0].Changes[]? | .ResourceChange | {Action,LogicalResourceId,ResourceType,Replacement}]}
' > "$result"
cat "$result"
