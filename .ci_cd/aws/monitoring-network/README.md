# Shared customer monitoring network

This implements the customer side of [#3365](https://github.com/openremote/core/issues/3365).
Shared peering/routes are account/VPC infrastructure. Staging and production reuse
one connection; no per-environment enable flag belongs here. Per-host access is
[#3402](https://github.com/openremote/core/issues/3402).

Current slice: the customer provisioning role and its offline validation. Peering and
route templates, central return-route permissions and the reusable workflow follow
separately. Do not run a live migration from this directory yet.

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
  networking stack name. The later connection template must supply that tag on creation.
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

## Validation and next steps

From the core repository root:

```sh
uv run --no-project --with-requirements .ci_cd/aws/monitoring-network/tests/requirements.txt python -B -m unittest discover -s .ci_cd/aws/monitoring-network/tests -v
uv tool run cfn-lint .ci_cd/aws/monitoring-network/cloudformation-customer-role.yml
```

Offline tests protect the intended trust and permission boundaries. Lint validates
the CloudFormation schema. They do not prove AWS authorization, SCPs, the provider's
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
