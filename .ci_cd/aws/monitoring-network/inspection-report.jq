# jq -n --slurpfile config CONNECTION --slurpfile customer CUSTOMER --slurpfile monitoring MONITORING -f this-file
# An inspection report is evidence for review, never permission to apply changes.
def cidr:
  if type != "string" or (test("^([0-9]{1,3}\\.){3}[0-9]{1,3}/[0-9]{1,2}$") | not) then
    error("Invalid IPv4 CIDR")
  else split("/") as $parts | ($parts[0] | split(".") | map(tonumber)) as $octets |
    ($parts[1] | tonumber) as $prefix |
    if any($octets[]; . > 255) or $prefix > 32 then error("Invalid IPv4 CIDR") else
      ($octets | reduce .[] as $octet (0; . * 256 + $octet)) as $start |
      pow(2; 32 - $prefix) as $size |
      if $start % $size != 0 then error("Noncanonical IPv4 CIDR") else
        {start: $start, end: ($start + $size - 1), prefix: $prefix}
      end
    end
  end;
def overlaps($a; $b): $a.start <= $b.end and $b.start <= $a.end;
def owned($inventory; $type; $id):
  any($inventory.stack_resources[]; .ResourceType == $type and .PhysicalResourceId == $id
      and (.ResourceStatus == "CREATE_COMPLETE" or .ResourceStatus == "UPDATE_COMPLETE"));
def stack_summary:
  if .stack == null then {name: .settings.stack_name, status: "absent"}
  else .stack | {name: .StackName, id: .StackId, status: .StackStatus, service_role: .RoleARN} end;
def supported_vpc:
  [.vpc.CidrBlockAssociationSet[] | select(.CidrBlockState.State != "disassociated")] as $blocks |
  ($blocks | length) == 1 and $blocks[0].CidrBlockState.State == "associated" and
  $blocks[0].CidrBlock == .vpc.CidrBlock and
  (.vpc.CidrBlock | cidr | .prefix >= 16 and .prefix <= 28);
def endpoint: {account: .OwnerId, vpc: .VpcId, region: (.Region // "eu-west-1")};
def peer_view($c; $m):
  [.peerings[] |
    select((.RequesterVpcInfo.VpcId == $c.vpc.VpcId and .AccepterVpcInfo.VpcId == $m.vpc.VpcId) or
           (.RequesterVpcInfo.VpcId == $m.vpc.VpcId and .AccepterVpcInfo.VpcId == $c.vpc.VpcId)) |
    select(.Status.Code != "deleted" and .Status.Code != "rejected" and .Status.Code != "expired" and .Status.Code != "failed") |
    {id: .VpcPeeringConnectionId, status: .Status.Code,
     requester: (.RequesterVpcInfo | endpoint), accepter: (.AccepterVpcInfo | endpoint)}] | sort_by(.id);
def route_view($side; $peer_cidr):
  [.route_tables[] as $table | $table.Routes[] |
    select(.DestinationCidrBlock != null and .DestinationCidrBlock != "0.0.0.0/0") |
    select(overlaps((.DestinationCidrBlock | cidr); ($peer_cidr | cidr))) |
    {side: $side.side, table: $table.RouteTableId, destination: .DestinationCidrBlock,
     state: .State, peering: .VpcPeeringConnectionId,
     other_target: (.GatewayId // .NatGatewayId // .TransitGatewayId // .NetworkInterfaceId // null),
     owned_by_configured_stack: owned($side; "AWS::EC2::Route"; ($table.RouteTableId + "|" + .DestinationCidrBlock)),
     exact_destination: (.DestinationCidrBlock == $peer_cidr)}];

$config[0] as $input | $customer[0] as $c | $monitoring[0] as $m |
if ($config|length) != 1 or ($customer|length) != 1 or ($monitoring|length) != 1 or
   $c.side != "customer" or $m.side != "monitoring" or
   $c.settings != $input.connection.customer or $m.settings != $input.connection.monitoring or
   $c.identity.Account != $input.accounts.customer or $m.identity.Account != $input.accounts.monitoring then
  error("Inspection files do not match the resolved connection") else . end |
($c | peer_view($c; $m)) as $peers |
($m | peer_view($c; $m)) as $central_peers |
[$peers[] | . + {owned_by_customer_stack: owned($c; "AWS::EC2::VPCPeeringConnection"; .id)}] as $ownership |
(($c | route_view($c; $m.vpc.CidrBlock)) + ($m | route_view($m; $c.vpc.CidrBlock))) as $routes |
[if ($c | supported_vpc | not) or ($m | supported_vpc | not) then "unsupported_ipv4_cidr_layout" else empty end,
 if overlaps(($c.vpc.CidrBlock | cidr); ($m.vpc.CidrBlock | cidr)) then "overlapping_vpc_cidrs" else empty end,
 if $peers != $central_peers then "peering_inventory_changed_or_inconsistent" else empty end,
 if ($peers | length) > 1 then "multiple_live_peerings" else empty end,
 ($ownership[] |
   if .owned_by_customer_stack | not then "peering_outside_configured_stack" else empty end,
   if .status != "active" then "peering_not_active" else empty end,
   if .requester != {account: $c.identity.Account, vpc: $c.vpc.VpcId, region: $input.connection.region} or
      .accepter != {account: $m.identity.Account, vpc: $m.vpc.VpcId, region: $input.connection.region}
   then "peering_direction_or_identity_mismatch" else empty end),
 ($routes[] |
   if .owned_by_configured_stack | not then "route_outside_configured_stack" else empty end,
   if .exact_destination | not then "overlapping_route_requires_review" else empty end,
   if .state != "active" then "route_not_active" else empty end)
] as $initial |
# Separate bindings keep route/stack values explicit inside array membership checks.
[$routes[] as $route | if $route.peering == null or ([$peers[].id] | index($route.peering)) == null
  then "route_target_mismatch" else empty end] as $route_issues |
[[$c, $m][] as $side | select($side.stack != null) |
  if (["CREATE_COMPLETE", "UPDATE_COMPLETE"] | index($side.stack.StackStatus)) == null then "stack_requires_review" else empty end,
  if $side.stack.RoleARN != null then "stack_has_service_role" else empty end] as $stack_issues |
# A recorded stack resource must also exist in the inspected scope. Do not silently
# treat drift or an unrelated stack as a fresh connection.
[[$c, $m][] as $side | $side.stack_resources[] as $resource |
  if $resource.ResourceType == "AWS::EC2::Route" then
    if ([$routes[] | select(.side == $side.side) | (.table + "|" + .destination)] |
        index($resource.PhysicalResourceId)) == null then "stack_resource_missing_or_outside_scope" else empty end
  elif $resource.ResourceType == "AWS::EC2::VPCPeeringConnection" and $side.side == "customer" then
    if ([$peers[].id] | index($resource.PhysicalResourceId)) == null then "stack_resource_missing_or_outside_scope" else empty end
  else "unexpected_stack_resource" end,
  if (["CREATE_COMPLETE", "UPDATE_COMPLETE"] | index($resource.ResourceStatus)) == null
    then "stack_resource_requires_review" else empty end
] as $resource_issues |
(($initial + $route_issues + $stack_issues + $resource_issues) | unique) as $blockers |
{operation: "inspect", network_changed: false, preview_created: false,
 status: (if ($blockers|length) == 0 then "inspection_passed" else "review_required" end),
 parameter: $input.parameter, blockers: $blockers,
 next: (if ($blockers|length) == 0 then "Inspection passed; Preview may propose change sets. This is not approval to execute them."
        else "Review existing resources and ownership; prepare an explicit migration where needed. No resources were changed." end),
 ownership_scope: "Only the two configured stacks were inspected. Outside does not prove a resource is unmanaged.",
 customer: {account: $c.identity.Account, vpc: $c.vpc.VpcId, cidr: $c.vpc.CidrBlock,
            tables: $c.settings.route_table_ids, stack: ($c | stack_summary), observed_at: $c.observed_at},
 monitoring: {account: $m.identity.Account, vpc: $m.vpc.VpcId, cidr: $m.vpc.CidrBlock,
              tables: $m.settings.route_table_ids, stack: ($m | stack_summary), observed_at: $m.observed_at},
 peerings: $ownership, relevant_routes: $routes,
 connectivity: "not_tested", acceptance_role_assumption: "not_tested"}
