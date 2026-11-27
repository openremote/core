# Shared customer monitoring network

This implements the customer side of [#3365](https://github.com/openremote/core/issues/3365).
Shared peering/routes are account/VPC infrastructure. Staging and production reuse
one connection; no per-environment enable flag belongs here. Per-host access is
[#3402](https://github.com/openremote/core/issues/3402).

Available: the customer provisioning role, customer peering/routes template and central
return-routes template. Central route permissions and the reusable workflow follow separately.
Do not run a live migration from this directory yet.

## Operator interface and customer configuration

The following is the interface to implement; the networking workflow is not available
yet. CloudFormation parameters are an internal interface, not a form operators fill
out on every run.

The customer workflow form should contain only:

| Control                                      | Operator choice                |
| -------------------------------------------- | ------------------------------ |
| GitHub's existing workflow revision selector | The reviewed customer revision |
| Action                                       | `preview` (default) or `apply` |

The thin caller fixes the configuration path to `.ci_cd/aws/monitoring-network.json`,
the GitHub environment to `monitoring-network`, and the reusable core workflow to a
reviewed commit. Those are maintained in Git, not entered per run. There is no
staging/production choice, free-form AWS resource input or teardown action.

Copy [monitoring-network.example.json](monitoring-network.example.json) into the
customer repository at that configuration path during onboarding. All IDs/ARNs in
the example are illustrative. Maintain one file for the shared customer connection;
it changes when the intended topology or approved roles change, not when a VM is
replaced. The example describes the proposed workflow configuration, not a file
accepted by CloudFormation directly.

| Configuration                  | Set once / maintained by                   | Workflow responsibility                                                                        |
| ------------------------------ | ------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Region and VPC IDs             | Account/network owner                      | Verify both VPCs exist in the intended accounts and region                                     |
| Explicit route-table lists     | Account/network owner                      | Verify membership, uniqueness and existing route ownership; never silently include every table |
| Stack names                    | Provisioning setup                         | Match IAM scopes; reject unrelated stacks or stored service roles                              |
| Customer provisioning-role ARN | Customer IAM stack output                  | Authenticate and verify the expected account/role                                              |
| Central provisioning-role ARN  | Central IAM setup, still to be implemented | Obtain separate central inspection/route permissions; do not reuse the acceptance role         |
| Acceptance-role ARN            | Central acceptance stack output            | Pass to the customer peering template; verify its account matches the monitoring account       |

Do not duplicate account IDs, CIDRs or the peering ID in this file. Account IDs can
be derived from the role ARNs and checked against authenticated identities. Read the
actual IPv4 VPC CIDRs from AWS, check for overlap and include them in the preview.
Pass the new peering ID from the customer stack output to the central route stack.
The first version supports one IPv4 CIDR per VPC; ambiguous/multiple CIDRs require
an explicit design decision rather than selecting the first returned value.

The central provisioning-role field identifies the separate identity needed by the
workflow; its trust and permission design is still pending. This example neither
grants that access nor settles how the workflow acquires it. The account-level
GitHub environment and IAM prerequisites are one-time setup, like the configuration.

`preview` validates the configuration and live state, then reports the VPC pair,
destinations, exact route tables and CloudFormation changes without executing them.
For a new connection, the central change set needs the new peering ID: preview must
show the intended return routes and clearly mark that change set as pending.

`apply` revalidates the selected committed configuration against current AWS state
and creates/executes change sets in customer-then-central order. It does not replay a
previous preview run: operators should select the same reviewed customer revision,
whose caller also pins core. Each run reports both revisions. Separate account steps
are not atomic; a failure reports the completed stage and failed stack/events for
operator review. No automatic cross-account undo is added.

Initial IAM setup and the one-time migration remain separate reviewed operations.
Routine runs should require only an action choice and review of the resulting report.

## Identities and ownership

Use one dedicated GitHub OIDC role per customer connection. Its exact repository and
GitHub environment are trusted; `monitoring-network` is the proposed environment name.
The existing account OIDC provider is a prerequisite, normally deployed through CfCT.
Protect the environment and its deployment branches in GitHub: environment-based OIDC
trust does not itself restrict a job to main or to one workflow file. There are no PATs
or AWS keys in this design.

The role operates one named CloudFormation networking stack using the role's temporary
credentials. No CloudFormation service role is used or passed. This same customer role
is the `RequesterRoleName` in the central acceptance template. A separate central role
accepts the peering; it does not administer routes. Central return routes need separate
permissions and their own stack, which this template does not grant.

The central acceptance template lives in the infrastructure repository. This core template neither
copies it nor provisions IAM in the central account. Application and Alloy deployment
roles are unchanged.

## Bootstrap order

A privileged operator provisions IAM prerequisites; the networking workflow cannot
create or update its own role.

1. Agree the customer role name, customer stack name and protected GitHub environment.
2. In the central account, provision the acceptance stack for this customer account,
   exact role name and VPC pair. Its account-plus-PrincipalArn trust permits this
   ordering before the customer role exists. Retain the acceptance-role ARN output.
3. In the customer account, review and deploy `cloudformation-customer-role.yml` with
   that ARN and the approved parameters. This requires `CAPABILITY_NAMED_IAM`.
4. Later, use the returned role ARN from the customer workflow. Verify OIDC identity,
   role assumption and the actual CloudFormation path on a disposable connection
   before migrating the existing shared peering.

The networking stack name must differ from the IAM prerequisite stack name, the
standard VPC stack and application stacks. It must be new, or demonstrably owned by
this integration. Do not reuse an unrelated existing stack or one with a stored
CloudFormation service-role ARN. CloudFormation can reuse a previously assigned
service role; the future workflow must reject that situation before writes.

## Parameters

| Parameter               | Meaning                                                                    |
| ----------------------- | -------------------------------------------------------------------------- |
| `RoleName`              | Exact pathless customer role name; must match the central acceptance trust |
| `GitHubRepository`      | Exact customer `owner/repository`, not the reusable core repository        |
| `GitHubEnvironment`     | Protected account-level environment; default `monitoring-network`          |
| `NetworkStackName`      | Exact dedicated customer peering/routes stack name                         |
| `CustomerVpcId`         | Existing customer VPC in this account/region                               |
| `CustomerRouteTableIds` | Explicit list of existing route-table IDs in that VPC                      |
| `MonitoringVpcArn`      | Exact monitoring VPC ARN in the same region/partition                      |
| `AcceptanceRoleArn`     | Output of the matching central acceptance stack                            |

Commercial AWS is the initial supported partition. Bootstrap review and later workflow
validation must check that the monitoring VPC and acceptance role refer to the intended
central account, and that the route tables belong to the customer VPC. These parameters
are non-secret but are approval boundaries: changing them can broaden permissions.

## Permission boundaries and limits

- Network inspection is read-only across the customer account in the selected region;
  EC2 Describe operations require resource `*`. This is not limited to one VPC.
- CloudFormation operations are scoped to one exact stack name. Create/update use
  change sets; direct CreateStack/UpdateStack and passing a service role are not granted.
  `DeleteChangeSet` permits discarding unused proposals without changing resources.
  `DeleteStack` is not granted: tearing down shared networking uses an authorized
  operator AWS session and the reviewed cleanup procedure. Continuing a failed
  rollback remains an explicit operation, not an automatic workflow action.
  Underlying EC2 deletion permissions remain necessary for resource replacement and
  rollback; removing `DeleteStack` does not prevent a change set from deleting resources.
- `sts:AssumeRole` targets only the approved central acceptance role ARN.
- Peering creation is constrained to the customer requester VPC and exact monitoring
  accepter VPC. It must include the tag `openremote:monitoring-network` with the
  networking stack name. The connection template supplies that tag on creation.
- Peering deletion requires the same VPC pair and ownership tag. This deliberately does
  not authorize deleting the old, untagged, reverse-direction experimental peering.
  Its migration remains a separate reviewed operator action.
- Other tags on an owned peering can be updated; the ownership tag cannot be changed
  or removed through the tagging permissions. No VPC, subnet, route-table, SG or NACL
  creation/deletion privileges are granted.
- Route writes require both the configured VPC and an explicitly listed route-table
  ID. EC2 authorizes route changes at the **table**, not destination-CIDR level: this
  role can change other route entries within an approved table. Reviewed templates,
  conflict detection, change sets and workflow access controls protect those entries;
  do not describe IAM as enforcing only the monitoring destination. No table itself
  can be created, deleted or reassociated by this role.

EC2 write permissions are usable directly as well as through CloudFormation; this
role is a trusted provisioning identity, not a sandbox for arbitrary workflow code.
It cannot modify IAM, secrets, host services or central routes with the policies here.
Do not add an administrator policy or reuse a broad existing deployment role to bypass
validation failures.

## Customer connection template

`cloudformation-customer-network.yml` creates one peering requested by the customer
VPC and one IPv4 route per explicitly listed customer route table. It references
existing VPCs/tables; it creates no security groups, default routes or host resources.
Staging and production share this stack. Central return routes are a separate stack;
customer stack success alone does not establish working connectivity.

Use the exact `NetworkStackName` approved in the customer IAM stack. The peering's
ownership tag uses that stack name. Supply these parameters, without defaults:

| Parameter               | Meaning                                                                       |
| ----------------------- | ----------------------------------------------------------------------------- |
| `CustomerVpcId`         | Same requester VPC as the provisioning role                                   |
| `CustomerRouteTableIds` | Nonempty list of unique, approved customer table IDs                          |
| `MonitoringAccountId`   | Central account owning the monitoring VPC                                     |
| `MonitoringVpcId`       | Accepter VPC; account, region and ID must match the role's `MonitoringVpcArn` |
| `MonitoringVpcCidr`     | Exact canonical IPv4 CIDR of that VPC, /16 through /28                        |
| `AcceptanceRoleArn`     | Same central acceptance role approved in the customer IAM stack               |

The template supports same-region commercial AWS connections and one monitoring IPv4
CIDR. Parameter patterns check syntax, not live ownership, CIDR overlap or existing
routes. Before execution, the operator/future workflow must verify those facts and
that the acceptance role belongs to the monitoring account. In particular, reject an
existing connection between the VPCs or a route for the monitoring destination unless
it is already owned by this stack. Existing manual resources require the separately
reviewed migration; this template does not adopt them or delete conflicts.

Routes use CloudFormation's built-in `Fn::ForEach` with `AWS::LanguageExtensions`.
Logical IDs derive from table IDs rather than list positions. Reordering a list
therefore keeps resource identities; removing a table deletes its managed route.
The peering reference makes routes depend on the connection. Changing either VPC
replaces the peering and can interrupt monitoring; review such changes explicitly.

For every create/update, supply the **source template** when creating the change set.
Do not select “Use existing template” or use `--use-previous-template`: the language
transform can otherwise reuse the old resolved parameter values. Review the processed
change set for one peering plus the intended routes. No custom macro, Lambda or
local template generator is required. The networking template creates no IAM resources.

Keep the standard developers-VPC connection and all unrelated routes untouched. A
failed operation is inspected through CloudFormation events; follow the reviewed
operator recovery procedure rather than deleting routes or retrying blindly.

## Central return-routes template

`cloudformation-central-routes.yml` runs in the monitoring account, with a separate
stack for each customer connection. It creates only route entries in the explicitly
approved monitoring tables. It neither owns nor deletes the customer peering, route
tables, VPCs or security groups.

The workflow will supply its three parameters automatically:

| Parameter                 | Source                                                        |
| ------------------------- | ------------------------------------------------------------- |
| `MonitoringRouteTableIds` | `monitoring.route_table_ids` in customer configuration        |
| `CustomerVpcCidr`         | Verified customer VPC CIDR read from AWS                      |
| `PeeringConnectionId`     | `PeeringConnectionId` output of the customer networking stack |

Before execution, verify the authenticated monitoring account, table membership,
canonical customer CIDR and an **active** peering with the expected customer requester
and monitoring accepter VPCs. Refuse unmanaged/conflicting routes for that destination;
manual migration remains separate. The template's parameter patterns cannot check
these live facts. Since the peering is in another account/stack, its ID is an input,
not a CloudFormation dependency or cross-account export.

Use `monitoring.stack_name` for this stack. Submit the source template on every update,
as for the customer template. Reordering tables preserves route identities; removing
a table removes that managed route. Changing the destination replaces route resources;
changing the peering target redirects them and requires an explicit connectivity review.
CloudFormation failure/rollback affects this stack, not the already completed customer
stack. Inspect both accounts before retrying. For eventual teardown, remove central
return routes before deleting the customer connection using an authorized operator session.

The central provisioning role is **not implemented yet**. EC2 route authorization is
at table level here too: approved tables can also hold routes for other customers.
The IAM/trust design must make that shared-table access explicit; a customer-specific
stack name alone does not restrict direct EC2 writes to one customer's CIDR. Keep this
permission review separate from the acceptance role and from the route-only template.

## Validation and next steps

From the core repository root:

```sh
uv run --no-project --with-requirements .ci_cd/aws/monitoring-network/tests/requirements.txt python -B -m unittest discover -s .ci_cd/aws/monitoring-network/tests -v
uv tool run cfn-lint .ci_cd/aws/monitoring-network/cloudformation-*.yml
```

Offline tests protect the intended trust, permission and resource boundaries. Lint
validates the CloudFormation schema. They do not prove AWS authorization, SCPs, the provider's
tag-on-create behavior, rollback or role-assumption behavior. Validate those using the
actual role and disposable resources when the connection template/workflow are ready.
Do not broaden permissions preemptively when diagnosing a failed check.

This change has no downstream application/API effect and requires no changes to
Extensions or existing application workflows. A generic custom-project caller/example
and maintained operator documentation accompany the later reusable networking workflow.

References:

- [Core CI/CD conventions](https://docs.openremote.io/docs/developer-guide/ci-cd-pipeline/)
- [CloudFormation temporary credentials and service roles](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-iam-servicerole.html)
- [EC2 resource and condition-key support](https://docs.aws.amazon.com/service-authorization/latest/reference/list_ec2.html)
- [CloudFormation action/resource scopes](https://docs.aws.amazon.com/service-authorization/latest/reference/list_cloudformation.html)
- [Native CloudFormation route iteration](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/intrinsic-function-reference-foreach.html)
- [Language transform update considerations](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/transform-aws-languageextensions.html)
