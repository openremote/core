# Verify one completed side against EC2 state and CloudFormation ownership.
# Input: inspect.sh JSON; args: config (slurpfile), side, destination, stack_id.
def complete: . == "CREATE_COMPLETE" or . == "UPDATE_COMPLETE";
$config[0] as $c |
. as $inventory |
([.stack.Outputs[]? | select(.OutputKey == "PeeringConnectionId") | .OutputValue]) as $outputs |
if ($outputs | length) != 1 then error("Missing unique peering output") else . end |
$outputs[0] as $peering |
($c.connection[$side].route_table_ids | sort) as $tables |
([$tables[] | . + "|" + $destination] | sort) as $routes |
if .side != $side or .settings != $c.connection[$side] or
   .identity.Account != $c.accounts[$side] or .stack.StackId != $stack_id or
   (.stack.StackStatus | complete | not) or .stack.RoleARN != null or
   ($peering | test("^pcx-([0-9a-f]{8}|[0-9a-f]{17})$") | not) or
   (.stack_resources | all(.[]; .ResourceStatus | complete) | not) or
   ([.stack_resources[] | select(.ResourceType == "AWS::EC2::Route") | .PhysicalResourceId] | sort) != $routes or
   (.stack_resources | length) != (($tables | length) + (if $side == "customer" then 1 else 0 end)) or
   ([$inventory.route_tables[] | select(.RouteTableId as $id | $tables | index($id)) |
      .RouteTableId as $id | .Routes[] | select(.DestinationCidrBlock == $destination) |
      select(.State == "active" and .VpcPeeringConnectionId == $peering) | $id] | sort) != $tables or
   ([.peerings[] | select(.VpcPeeringConnectionId == $peering and .Status.Code == "active" and
      .RequesterVpcInfo.OwnerId == $c.accounts.customer and .RequesterVpcInfo.VpcId == $c.connection.customer.vpc_id and
      (.RequesterVpcInfo.Region // "eu-west-1") == $c.connection.region and
      .AccepterVpcInfo.OwnerId == $c.accounts.monitoring and .AccepterVpcInfo.VpcId == $c.connection.monitoring.vpc_id and
      (.AccepterVpcInfo.Region // "eu-west-1") == $c.connection.region)] | length) != 1 or
   ($side == "customer" and ([.stack_resources[] | select(.ResourceType == "AWS::EC2::VPCPeeringConnection") |
      .PhysicalResourceId] != [$peering])) then
  error("Applied stack, peering or routes do not match the approved connection")
else {side:$side, status:"verified", peering_id:$peering, tables:$tables, destination:$destination,
      connectivity:"not_tested"} end
