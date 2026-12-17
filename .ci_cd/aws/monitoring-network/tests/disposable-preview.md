# Disposable live preview validation

This test exercises the merged core workflow against two new VPCs in the existing
customer and central AWS accounts. It uses dedicated IAM roles and stack names, and a
new SSM parameter. Keep the existing connection, its parameter and the workflow's
configuration-reader variable unchanged. The protected core environment is reused.

The fixture creates one VPC and two unassociated route tables per account. AWS also
creates the VPC's normal default resources. There are no subnets, hosts, gateways,
endpoints or routes to a working VPC. This validates inspection and change-set creation,
not peering acceptance, route execution or packet delivery. Do not execute the generated
network change set. IAM/bootstrap stacks below are the only stacks to execute for this test.

## 1. Confirm accounts and VPC capacity

Use authorized administrator sessions for bootstrap, in `eu-west-1`. Set these local
variables to the profiles for the same two accounts used by the existing connection:

```bash
export CUSTOMER_PROFILE='111111111111_AWSAdministratorAccess'
export CENTRAL_PROFILE='222222222222_AWSAdministratorAccess'
for profile in "$CUSTOMER_PROFILE" "$CENTRAL_PROFILE"; do
  aws --profile "$profile" --region eu-west-1 sts get-caller-identity \
    --query '{Account:Account,Arn:Arn}' --output json
  aws --profile "$profile" --region eu-west-1 ec2 describe-vpcs \
    --query 'Vpcs[].{Id:VpcId,CIDR:CidrBlock,State:State}' --output table
  aws --profile "$profile" --region eu-west-1 service-quotas list-service-quotas \
    --service-code vpc --query 'Quotas[?QuotaName==`VPCs per Region`].{Name:QuotaName,Limit:Value}' \
    --output table
  aws --profile "$profile" --region eu-west-1 cloudformation describe-stacks \
    --query 'Stacks[?starts_with(StackName, `monitoring-preview-check`)].{Name:StackName,Status:StackStatus}' \
    --output table
done
```

Confirm the intended account IDs, room for one more VPC per account, and no existing
stacks using the test prefix. If quota data is empty, check VPCs per Region in the
Service Quotas console. Review any existing test stack instead of updating it blindly.
Stop if capacity is unavailable; do not delete another VPC to make space.

Suggested CIDRs are `10.250.240.0/24` (customer) and `10.250.241.0/24` (central).
Use distinct test ranges and check them against the inventory; do not reuse either
working VPC's CIDR. No existing resource ID is an input to the fixture template.

## 2. Create the isolated VPC fixtures

In each account's CloudFormation console, create a **new** stack by uploading
[cloudformation-preview-fixture.yml](cloudformation-preview-fixture.yml).
Use `monitoring-preview-check-vpc` as its name in each account, with the corresponding
`VpcCidr` above. Do not choose an existing stack. No IAM capability is needed.

Review the template/change set: exactly one `AWS::EC2::VPC` and two
`AWS::EC2::RouteTable` resources, all new. Execute these fixture stacks and wait for
`CREATE_COMPLETE`. Save each stack's `VpcId`, `VpcArn`, `VpcCidr` and `RouteTableIds`
outputs. The normal main route table is not one of the two test tables.

For this test reserve these separate names:

| Account          | Purpose                                       | Name                                     |
| ---------------- | --------------------------------------------- | ---------------------------------------- |
| Both, separately | VPC fixture                                   | `monitoring-preview-check-vpc`           |
| Central          | Acceptance IAM stack                          | `monitoring-preview-check-acceptance`    |
| Customer         | Provisioning IAM stack                        | `monitoring-preview-check-customer-role` |
| Central          | Route IAM stack                               | `monitoring-preview-check-central-role`  |
| Customer         | Future network stack (do not create manually) | `monitoring-preview-check-customer`      |
| Central          | Future route stack (do not create manually)   | `monitoring-preview-check-central`       |

## 3. Bootstrap test-scoped roles

Use the reviewed templates with the scoped `LanguageExtensions` permission in both
provisioning roles. Older copies without `PreviewLanguageExtensions` cannot create
these change sets. Review and execute each new IAM stack, waiting
for `CREATE_COMPLETE` and recording its outputs before proceeding. No existing role
is updated. Both accounts already need their GitHub OIDC provider; the acceptance role
uses AWS role trust instead.

First, in the **central account**, upload infrastructure's
`grafana/networking/cloudformation-peering-acceptance.yml` as
`monitoring-preview-check-acceptance` (acknowledge `CAPABILITY_IAM`):

| Parameter            | Value                               |
| -------------------- | ----------------------------------- |
| `MonitoringVpcId`    | Central **fixture** `VpcId`         |
| `RequesterAccountId` | Customer account ID                 |
| `RequesterVpcId`     | Customer **fixture** `VpcId`        |
| `RequesterRoleName`  | `monitoring-preview-check-customer` |

Save `PeeringAcceptanceRoleArn`. The exact requester role may be created next; the
account-plus-role-ARN trust supports this order.

In the **customer account**, upload core's
`.ci_cd/aws/monitoring-network/cloudformation-customer-role.yml` as
`monitoring-preview-check-customer-role` (acknowledge `CAPABILITY_NAMED_IAM`):

| Parameter               | Value                                                        |
| ----------------------- | ------------------------------------------------------------ |
| `RoleName`              | `monitoring-preview-check-customer`                          |
| `GitHubRepository`      | `openremote@4995595/core@50994619`                           |
| `GitHubEnvironment`     | `monitoring-network`                                         |
| `NetworkStackName`      | `monitoring-preview-check-customer`                          |
| `CustomerVpcId`         | Customer **fixture** `VpcId`                                 |
| `CustomerRouteTableIds` | Customer **fixture** `RouteTableIds` (both, comma-separated) |
| `MonitoringVpcArn`      | Central **fixture** `VpcArn`                                 |
| `AcceptanceRoleArn`     | Output from the test acceptance stack                        |

Save `CustomerNetworkRoleArn`. Its `TrustedGitHubSubject` must match the subject used
successfully by the existing workflow.

In the **central account**, upload infrastructure's
`grafana/networking/cloudformation-central-route-role.yml` as
`monitoring-preview-check-central-role` (acknowledge `CAPABILITY_IAM`):

| Parameter                 | Value                                                       |
| ------------------------- | ----------------------------------------------------------- |
| `GitHubEnvironment`       | `monitoring-network`                                        |
| `NetworkStackName`        | `monitoring-preview-check-central`                          |
| `MonitoringVpcId`         | Central **fixture** `VpcId`                                 |
| `MonitoringRouteTableIds` | Central **fixture** `RouteTableIds` (both, comma-separated) |

Save `CentralRouteRoleArn`. Verify that the role scopes refer only to the fixture
VPCs, tables and the reserved test network-stack names. The roles have the ordinary
provisioning permissions, but this test workflow only creates proposals.

## 4. Publish a separate test connection

In central Systems Manager Parameter Store, create
`/Monitoring/Connections/preview-check`: Standard tier, `String`, data type `text`.
Substitute the **fixture outputs and test IAM outputs** in this JSON:

```json
{
  "region": "eu-west-1",
  "customer": {
    "stack_name": "monitoring-preview-check-customer",
    "provisioning_role_arn": "CUSTOMER_NETWORK_ROLE_ARN",
    "vpc_id": "CUSTOMER_FIXTURE_VPC_ID",
    "route_table_ids": ["CUSTOMER_FIXTURE_TABLE_1", "CUSTOMER_FIXTURE_TABLE_2"]
  },
  "monitoring": {
    "stack_name": "monitoring-preview-check-central",
    "provisioning_role_arn": "CENTRAL_ROUTE_ROLE_ARN",
    "acceptance_role_arn": "TEST_ACCEPTANCE_ROLE_ARN",
    "vpc_id": "CENTRAL_FIXTURE_VPC_ID",
    "route_table_ids": ["CENTRAL_FIXTURE_TABLE_1", "CENTRAL_FIXTURE_TABLE_2"]
  }
}
```

Keep table IDs as separate JSON strings, not a single comma-separated string. Reuse
the existing configuration reader and GitHub environment variable; its approved
parameter namespace already covers this test name. Do not overwrite the live parameter.

## 5. Inspect, then preview

In core Actions → Monitoring Network, select `main`, `ACCOUNT_NAME=preview-check`:

1. Run `ACTION=inspect`. Expect `inspection_passed`, the two fixture CIDRs, both network
   stacks absent, no peerings and zero relevant routes. This is the baseline; do not
   proceed if the report mentions any working VPC or existing peering.
2. Run `ACTION=preview` once. Expect customer `changes_available` with a CREATE change
   set, and central `pending_customer_peering`. The core revision and parameter version
   must identify the reviewed run. Save the summary and downloaded artifacts.
3. In the **customer** CloudFormation console, open `monitoring-preview-check-customer`.
   Expect `REVIEW_IN_PROGRESS` with no provisioned resources. Its available change set
   must propose exactly three additions: one peering and two routes, using only fixture
   IDs and the central fixture CIDR. Check the peering requester/accepter and acceptance
   role parameters. **Do not execute the change set.**
4. Open the completed GitHub run's **Summary**, scroll to **Artifacts**, and download
   `monitoring-preview-<run-id>-<attempt>`. Unzip it and open
   `monitoring-route-intent.json`: two central fixture tables, destination equal to
   the customer fixture CIDR. The central network stack should still be absent.
   Download the evidence within its seven-day retention period.
5. In both accounts, inspect VPC Peering Connections filtered by the fixture VPCs:
   there must be no peering for this pair. In the four named fixture route tables,
   Routes must still contain only the VPC-local route. Existing telemetry should remain
   fresh over the unchanged working connection.

For step 5, run these read-only commands in Bash using the profiles from section 1.
They read the fixture stack outputs so no VPC or table IDs need to be copied manually.
If a command fails, resolve that error before treating the inventory as verified.

```bash
check_preview_fixture() (
  set -euo pipefail
  local profile="$1" outputs vpc_id table_csv
  local -a table_ids
  outputs=$(aws --profile "$profile" --region eu-west-1 cloudformation describe-stacks \
    --stack-name monitoring-preview-check-vpc --query 'Stacks[0].Outputs' --output json)
  vpc_id=$(jq -er '.[] | select(.OutputKey == "VpcId") | .OutputValue' <<< "$outputs")
  table_csv=$(jq -er '.[] | select(.OutputKey == "RouteTableIds") | .OutputValue' <<< "$outputs")
  IFS=',' read -r -a table_ids <<< "$table_csv"
  [[ -n "$vpc_id" && ${#table_ids[@]} -eq 2 ]]
  printf '\nChecking %s — %s\n' "$profile" "$vpc_id"
  for side in requester accepter; do
    printf 'Peerings where this VPC is %s:\n' "$side"
    aws --profile "$profile" --region eu-west-1 ec2 describe-vpc-peering-connections \
      --filters "Name=$side-vpc-info.vpc-id,Values=$vpc_id" \
      --query 'VpcPeeringConnections[].{Id:VpcPeeringConnectionId,Status:Status.Code}' --output json
  done
  aws --profile "$profile" --region eu-west-1 ec2 describe-route-tables \
    --route-table-ids "${table_ids[@]}" \
    --query 'RouteTables[].{Table:RouteTableId,VPC:VpcId,Routes:Routes}' --output json
)
check_preview_fixture "${CUSTOMER_PROFILE:?Set the customer profile}"
check_preview_fixture "${CENTRAL_PROFILE:?Set the central profile}"
```

Expect both peering lists to be `[]` for each VPC. Each of the two tables per account
must belong to that fixture VPC and contain only its local CIDR route. This checks AWS
resource state; separately confirm fresh telemetry from the working connection.

Paste the two run summaries and confirm the three proposed additions, empty Resources
tab and unchanged route/peering inventory. A successful preview proves the OIDC,
configuration, inspection and customer change-set path. Acceptance, actual resource
creation, central change-set creation and connectivity remain separate later tests.

If any step fails, retain test resources and artifacts for diagnosis. Do not grant
broader permissions or execute a failed/partial proposal to work around an error.
Rerunning Preview after CREATE is deliberately blocked by the empty placeholder; inspect
and discard it before requesting a fresh preview.

## 6. Explicit cleanup

Use the same administrator account sessions and exact names above. Do not use wildcard
resource cleanup. For a preview-only run with no executed network change sets:

1. Verify the customer network stack is still `REVIEW_IN_PROGRESS` and has no resources.
   Delete its exact change set, then delete the empty `monitoring-preview-check-customer`
   placeholder. Wait until it is gone. If the stack has resources or another status,
   stop and review; the preview-only cleanup assumptions no longer apply.
2. Confirm `monitoring-preview-check-central` is absent, and no peerings or nonlocal
   routes involve the fixture VPCs/tables.
3. Delete `/Monitoring/Connections/preview-check` to retire the workflow entry point.
4. Delete the customer IAM stack, then the central route IAM and acceptance IAM stacks.
   Wait for each to finish. Preserve the shared configuration reader and OIDC providers.
5. Delete `monitoring-preview-check-vpc` in each account and wait for completion. If
   dependencies block deletion, inspect them; do not remove unidentified resources.
6. Confirm the test stacks, parameter and fixture VPCs are gone and working telemetry
   is still fresh. Record the validation result, workflow run links and cleanup outcome.

Alternatively, after discarding the empty preview placeholder, retain the five bootstrap
stacks and test parameter for the next agreed test phase. Record that explicitly; do not
mistake retained test infrastructure for incomplete cleanup or migrate the live connection.
