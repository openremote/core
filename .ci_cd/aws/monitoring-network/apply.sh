#!/usr/bin/env bash
# Apply a fresh proposal for one side. GitHub handles credentials and account order.
set -euo pipefail
export LC_ALL=C AWS_PAGER=''
fail() { printf 'Network Apply failed: %s\n' "$1" >&2; exit 2; }
[[ $# == 3 && ( "$1" == customer || "$1" == monitoring ) ]] ||
  fail 'Usage: apply.sh customer|monitoring INSPECTION_DIRECTORY RUN_ID'
side=$1
directory=$(cd -- "$2" && pwd)
name=$3
[[ "$name" =~ ^monitoring-apply-[A-Za-z0-9-]+$ && ${#name} -le 128 ]] || fail 'Invalid Apply run ID'
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
config="$directory/monitoring-connection.json"
result="$directory/$side-apply.json"
region=$(jq -er '.connection.region | select(. == "eu-west-1")' "$config")
stack=$(jq -er --arg side "$side" '.connection[$side].stack_name' "$config")
aws_command=(aws --region "$region" --output json --no-cli-pager --cli-connect-timeout 5 --cli-read-timeout 30)
umask 077
# Run artifacts are diagnostics, not a deployment journal or replay mechanism.
[[ ! -e "$result" ]] || fail 'Apply already attempted in this directory; inspect its result before a new workflow run'
status=apply_incomplete
phase=proposal
attempted=false
stack_id=''
change_id=''
write_result() {
  jq -n --arg side "$side" --arg run "$name" --arg stack "$stack" --arg status "$status" \
    --arg phase "$phase" --arg id "$change_id" --arg stack_id "$stack_id" --argjson attempted "$attempted" '
    {side:$side, run_id:$run, stack:$stack, stack_id:$stack_id, status:$status, phase:$phase,
     change_set_id:$id, execution_attempted:$attempted, connectivity:"not_tested"}' > "$result"
}
finish() {
  local code=$?
  trap - EXIT
  write_result
  if [[ -n "$stack_id" ]]; then
    timeout -k 5 60 "${aws_command[@]}" cloudformation describe-stack-events \
      --stack-name "$stack_id" --max-items 30 > "$directory/$side-stack-events.json" 2> "$directory/$side-events-error.txt" || true
  fi
  if (( code != 0 )); then
    printf 'Stopped at %s for %s. Inspect stack/events and run artifacts before retrying; no cross-account undo was attempted.\n' "$phase" "$stack" >&2
  fi
  exit "$code"
}
trap finish EXIT
write_result
# Always build a new change set using the reviewed source and this run's inputs.
# Existing Preview change sets (including empty CREATE placeholders) are not reused.
bash "$script_dir/preview.sh" "$side" "$directory" "$name" apply
proposal="$directory/$side-preview.json"
change_id=$(jq -er '.change_set_id' "$proposal")
stack_id=$(jq -er '.StackId' "$directory/$side-change-set.json")
change_type=$(jq -er '.change_set_type' "$proposal")
phase=review_proposal
# Initial Apply is deliberately additive: a new peering plus routes, added routes,
# or no change. Replacements, removals and modifications require a separate review.
jq -e --arg side "$side" --arg type "$change_type" --slurpfile c "$config" '
  ($c[0].connection[$side].route_table_ids | map(
    (if $side == "customer" then "MonitoringRoute" else "CustomerRoute" end) + gsub("-"; ""))) as $routes |
  ($routes + (if $side == "customer" and $type == "CREATE" then ["MonitoringPeering"] else [] end)) as $allowed |
  (.Changes // []) as $changes |
  all($changes[]; .Type == "Resource" and (.ResourceChange as $r |
    $r.Action == "Add" and ($r.Replacement == null or $r.Replacement == "False") and
    ($allowed | index($r.LogicalResourceId)) != null and
    $r.ResourceType == (if $r.LogicalResourceId == "MonitoringPeering" then "AWS::EC2::VPCPeeringConnection" else "AWS::EC2::Route" end))) and
  ([$changes[].ResourceChange.LogicalResourceId] | length == (unique | length)) and
  (if $type == "CREATE" then ([$changes[].ResourceChange.LogicalResourceId] | sort) == ($allowed | sort) else true end)
' "$directory/$side-change-set.json" >/dev/null || fail 'Proposal includes unsupported changes; review it without executing'
phase=recheck
# Recheck the local account after proposal creation. Allow only the empty CREATE
# placeholder produced by this run; reject drift in either network or existing stack.
bash "$script_dir/inspect.sh" "$side" "$config" > "$directory/$side-before-execute.json"
jq -e --arg type "$change_type" --arg id "$stack_id" --slurpfile before "$directory/$side-before-preview.json" '
  def canonical: del(.observed_at) | walk(if type == "array" then sort else . end);
  if $type == "CREATE" then
    .stack.StackId == $id and .stack.StackStatus == "REVIEW_IN_PROGRESS" and .stack.RoleARN == null and
    .stack_resources == [] and ((.stack = null | canonical) == ($before[0] | canonical))
  else .stack.StackId == $id and ((canonical) == ($before[0] | canonical)) end
' "$directory/$side-before-execute.json" >/dev/null || fail 'Network or stack changed while preparing Apply'
if [[ $(jq -r '.status' "$proposal") == no_changes ]]; then
  outcome=unchanged
else
  jq -e '.Changes | length > 0' "$directory/$side-change-set.json" >/dev/null ||
    fail 'Available change set is unexpectedly empty'
  # Confirm the exact change set is still available and unchanged immediately before execution.
  timeout -k 5 60 "${aws_command[@]}" cloudformation describe-change-set \
    --stack-name "$stack_id" --change-set-name "$change_id" > "$directory/$side-before-execute-change-set.json"
  jq -e --slurpfile before "$directory/$side-change-set.json" '
    .Status == "CREATE_COMPLETE" and .ExecutionStatus == "AVAILABLE" and .RoleARN == null and
    ([.StackId,.ChangeSetId,.Changes,.Parameters] == [$before[0].StackId,$before[0].ChangeSetId,$before[0].Changes,$before[0].Parameters])
  ' "$directory/$side-before-execute-change-set.json" >/dev/null || fail 'Change set is no longer available or changed'
  phase=execute
  attempted=true
  write_result
  timeout -k 5 60 "${aws_command[@]}" cloudformation execute-change-set \
    --stack-name "$stack_id" --change-set-name "$change_id" --client-request-token "$name" \
    --no-disable-rollback > "$directory/$side-execute-response.json" ||
    fail 'Execution request failed or timed out; its outcome may be unknown'
  phase="wait"
  expected="${change_type}_COMPLETE"
  deadline=$((SECONDS + 600))
  completed=false
  while (( SECONDS < deadline )); do
    timeout -k 5 60 "${aws_command[@]}" cloudformation describe-stacks \
      --stack-name "$stack_id" > "$directory/$side-stack-status.json"
    jq -e --arg id "$stack_id" '(.Stacks | length) == 1 and .Stacks[0].StackId == $id and .Stacks[0].RoleARN == null' \
      "$directory/$side-stack-status.json" >/dev/null || fail 'Unexpected stack identity or service role'
    state=$(jq -r '.Stacks[0].StackStatus' "$directory/$side-stack-status.json")
    case "$state" in
      CREATE_IN_PROGRESS|UPDATE_IN_PROGRESS|UPDATE_COMPLETE_CLEANUP_IN_PROGRESS|REVIEW_IN_PROGRESS) ;;
      CREATE_COMPLETE|UPDATE_COMPLETE)
        # An UPDATE may briefly still report its previous COMPLETE state. Require
        # the stack-level completion event for this execution token as evidence.
        timeout -k 5 60 "${aws_command[@]}" cloudformation describe-stack-events \
          --stack-name "$stack_id" --max-items 30 > "$directory/$side-stack-events.json"
        if [[ "$state" == "$expected" ]] && jq -e --arg id "$stack_id" --arg token "$name" --arg state "$expected" '
          any(.StackEvents[]; .ResourceType == "AWS::CloudFormation::Stack" and .PhysicalResourceId == $id and
            .ClientRequestToken == $token and .ResourceStatus == $state)
        ' "$directory/$side-stack-events.json" >/dev/null; then
          completed=true
          break
        fi ;;
      *) fail "CloudFormation reported $state; review stack events" ;;
    esac
    sleep 5
  done
  [[ "$completed" == true ]] || fail 'Timed out waiting for this execution; review AWS state before retrying'
  outcome=applied
fi
phase=verify
# Do not claim success until the expected active peering and every approved route
# exist and belong to this exact completed stack.
bash "$script_dir/inspect.sh" "$side" "$config" > "$directory/$side-after-apply.json"
if [[ "$side" == customer ]]; then
  destination=$(jq -r '.vpc.CidrBlock' "$directory/monitoring-central.json")
else
  destination=$(jq -r '.vpc.CidrBlock' "$directory/monitoring-customer.json")
fi
# Retain incomplete status if verification fails after CloudFormation completed.
jq -e --slurpfile config "$config" --arg side "$side" --arg destination "$destination" --arg stack_id "$stack_id" \
  -f "$script_dir/applied-state.jq" "$directory/$side-after-apply.json" > "$directory/$side-applied-state.json"
if [[ "$side" == monitoring ]]; then
  jq -e --slurpfile customer "$directory/customer-applied-state.json" '.peering_id == $customer[0].peering_id' \
    "$directory/$side-applied-state.json" >/dev/null || fail 'Central peering output differs from completed customer side'
fi
# This becomes the next side's same-run observation, not a synthesized inventory.
if [[ "$side" == customer ]]; then target=customer; else target=central; fi
cp -- "$directory/$side-after-apply.json" "$directory/monitoring-$target.json"
status=$outcome
phase=complete
write_result
cat "$result"
