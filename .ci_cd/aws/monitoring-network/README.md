# Shared customer monitoring network

This implements shared customer-to-monitoring networking for [#3365](https://github.com/openremote/core/issues/3365).
Shared peering/routes are account/VPC infrastructure. Staging and production reuse
one connection; no per-environment enable flag belongs here. Per-host access is
[#3402](https://github.com/openremote/core/issues/3402).

Available: the customer provisioning role, customer peering/routes template and central
return-routes template, plus configuration lookup, inspection, Preview and additive Apply.
Central IAM templates are maintained in infrastructure. Apply supports new connections,
added routes and unchanged reruns. Peering modifications, replacements and removals stop
for review. Live Apply validation on the disposable VPCs is still required before using
it for a working connection. Do not run a live migration from this directory yet.

## Provisioning ownership

The operation is centrally initiated in **core**, following the existing
[Provision Account workflow](../../../.github/workflows/provision-account.yml)
and [account provisioning script](../provision_account.sh). Infrastructure owns
central IAM prerequisites; core owns the reusable networking templates and operation
for both AWS accounts. A template's target account does not determine its repository.

Today, account provisioning creates the standard customer VPC and its developers-VPC
peering through CloudFormation. It then adds the developers-side return route directly
with the AWS CLI. That block runs only when creating a new VPC, and its peering lookup
selects the first match for the requester. Monitoring integration must handle existing
VPCs too and identify the exact connection, preserving the standard developers peering.
Both sides of the new monitoring connection will be managed by CloudFormation.

The target is one operation called from account provisioning, plus a standalone core
workflow for existing accounts and retries. Customer application/Alloy workflows do
not provision this shared connection or receive central route-writing permissions.
The earlier customer-repository caller design is superseded. The standalone workflow
can inspect, preview and apply approved connections; account integration is not implemented
yet. The existing account workflow is unchanged.

## Operator interface and connection configuration

The standalone core workflow exposes:

| Control                             | Operator choice                                                   |
| ----------------------------------- | ----------------------------------------------------------------- |
| GitHub's workflow revision selector | Reviewed core revision                                            |
| Account/connection                  | Approved customer connection, normally identified by account name |
| Action                              | `inspect`, `preview` (default) or `apply`                         |

There is no staging/production selector, free-form AWS resource form or teardown action.
Normal account provisioning already knows the customer account and should pass it to
the same operation. No separate customer workflow or repository access token is needed.

[monitoring-network.example.json](monitoring-network.example.json) describes the
**resolved operation input**, with illustrative IDs/ARNs. It is not a CloudFormation
parameter file and is not installed in each customer repository. Maintain the approved
connection settings in central Parameter Store at
`/Monitoring/Connections/<account-name>`, as a Standard `String` with data type `text`
containing that JSON. The initial lookup region is `eu-west-1`; the JSON region must
match. This follows the central `/Account-Ids/<account-name>` convention used by
[get_account_id.sh](../get_account_id.sh), without its write/fallback behavior.
There is no private-repository checkout dependency or deployment journal.

| Input                          | Source / responsibility                                      |
| ------------------------------ | ------------------------------------------------------------ |
| Region and VPC IDs             | Existing account/VPC records or new VPC provisioning results |
| Explicit route-table lists     | Approved topology; validate membership and uniqueness        |
| Stack names                    | Provisioning conventions, matching the dedicated IAM scopes  |
| Customer provisioning-role ARN | Customer IAM prerequisite output                             |
| Central provisioning-role ARN  | Central infrastructure IAM stack output                      |
| Acceptance-role ARN            | Central acceptance stack output                              |

For a new account, resolve the connection after its VPC and IAM prerequisites exist.
For an existing account, use approved existing resources. Both paths pass the same
input structure to the networking operation. Resolving new resource IDs must not
silently add every table in a VPC or broaden existing IAM scopes.

Derive account IDs from the role ARNs and verify authenticated identities. Read IPv4
CIDRs from AWS rather than duplicating them in configuration; check overlap and show
them in preview. Initially support one IPv4 CIDR per VPC. Pass the resulting peering
ID from the customer stack output to the central stack automatically.

`preview` validates live state and reports both accounts, the VPC pair, tables,
destinations and available change sets without executing them. For a new connection,
the central change set needs the new peering ID; show its intended routes and mark
that change set as pending until the ID exists.

`apply` revalidates and creates/executes change sets in customer-then-central order.
It does not replay a previous preview: use the same reviewed core revision and approved
connection settings. Record the revision and resolved non-secret input in the run's
artifacts. Separate account steps are not atomic; report successful stages and failed
stack/events for operator review, without automatic cross-account undo.

## Publishing connection settings

An authorized operator creates or edits the parameter in the **central developers
account**, after reviewing the VPC/table inventory and IAM stack outputs. The future
account-provisioning integration will assemble the same JSON after creating those
prerequisites. Routine Preview/Apply runs only read it; missing configuration is an
error, not a request to discover resources and create a parameter automatically.

In the AWS console, select `eu-west-1`, open Systems Manager → Parameter Store, and
create `/Monitoring/Connections/<account-name>` with tier **Standard**, type **String**,
data type **text**, and the reviewed JSON as its value. Use **Edit** for later changes.
This setting contains identifiers, not passwords; Alloy credentials remain separate.

Alternatively, from the core repository root, copy the example to a local file:

```sh
cp .ci_cd/aws/monitoring-network/monitoring-network.example.json /tmp/connection.json
```

Replace **every illustrative ID/ARN and stack name** with the reviewed values before
publishing. Set `CENTRAL_PROFILE` to your authorized central AWS CLI profile and
`CONNECTION_NAME` to the approved account/connection name. Use a single name without
slashes, colons or wildcard characters. Validate JSON syntax, then create it:

```sh
jq -e -s 'length == 1 and (.[0] | type == "object")' /tmp/connection.json > /dev/null
aws --profile "${CENTRAL_PROFILE:?Set the central AWS profile}" --region eu-west-1 \
  ssm put-parameter \
  --name "/Monitoring/Connections/${CONNECTION_NAME:?Set the connection name}" \
  --type String --data-type text --tier Standard \
  --value file:///tmp/connection.json --no-overwrite
```

Syntax validation does not verify AWS identities or topology. For an existing parameter,
first read its current value into a separate local file:

```sh
aws --profile "${CENTRAL_PROFILE:?}" --region eu-west-1 ssm get-parameter \
  --name "/Monitoring/Connections/${CONNECTION_NAME:?}" \
  --query Parameter.Value --output text > /tmp/connection-before.json
cp /tmp/connection-before.json /tmp/connection.json
```

Edit `/tmp/connection.json`, validate it and review
`diff -u /tmp/connection-before.json /tmp/connection.json`. Then repeat the put command
with `--overwrite` instead of `--no-overwrite`. Coordinate edits with other operators:
this is an overwrite, not a conditional update against the version you read.
Publishing creates a new parameter version; it does **not** change peering or routes.
Run Preview and review its input/change sets before Apply once the workflow is ready.

Infrastructure's `grafana/networking/cloudformation-config-reader-role.yml` supplies
one shared read-only OIDC role. Its ARN goes in the protected core environment variable
`MONITORING_NETWORK_CONFIG_ROLE_ARN`. The workflow will read the named parameter once
per run, retain its name/version and resolved non-secret input in the run artifacts,
then obtain customer and central deployment credentials separately through OIDC.
It will not reread a newer parameter halfway through an operation. Preview and Apply
are separate runs; Apply must report the version it uses. The reader cannot write
parameters or assume the deployment roles. The read-only lookup and its manual
workflow are implemented below.

## Read-only configuration lookup

`connection.sh` uses Bash, jq (1.6 or later), `timeout` and the AWS CLI. These tools
are available on the workflow's Ubuntu runner; local operators must also have them
on `PATH`. Python is used only for offline tests. The script reads the caller
account and exactly one named parameter in `eu-west-1`, validates the JSON, and prints
one resolved JSON object containing `parameter` (name, ARN, version), derived
`accounts`, and `connection`. It writes no files or AWS resources, assumes no roles,
and does not change application or monitoring containers.

After the reader role and a reviewed parameter exist, a local operator can run from
the core repository root with an authorized central profile:

```sh
bash .ci_cd/aws/monitoring-network/connection.sh \
  "${CONNECTION_NAME:?Set the approved connection name}" \
  --profile "${CENTRAL_PROFILE:?Set the central AWS profile}"
```

The manual workflow authenticates as the configuration-reader role through OIDC and
calls the same command without `--profile`. It retains successful JSON output as an
artifact. `MONITORING_NETWORK_CONFIG_ROLE_ARN` is used by the workflow authentication
step; this script does not log in or read that variable itself.

Exit `0` means configuration lookup and structural validation succeeded. Exit `2`
means an invalid name, AWS read failure, or rejected configuration; diagnostics go to
stderr and no resolved JSON is printed. There is no automatic parameter creation,
account discovery or fallback. AWS failures identify the failed operation without
printing raw parameter values; investigate the named read with ordinary AWS tools.
Each AWS call has a 60-second timeout, followed by a five-second forced-kill grace
period if needed.

Validation rejects missing/unknown or duplicate JSON fields, invalid stack/role/VPC
IDs, empty/duplicate route-table lists, unsupported regions, and account mismatches.
All roles currently use pathless names, matching the prerequisite templates. Customer
and monitoring accounts must differ; the monitoring and acceptance roles must belong
to the authenticated configuration account and be separate roles. The parameter must
be `String`/`text` with the requested name, account and region and a positive version.

This is **not a networking Preview**. It does not verify role existence/permissions,
VPC CIDRs, route-table ownership, existing peerings/routes, or CloudFormation state.
The workflow performs those reads in the inspection step below. Neither a successful
lookup nor a parameter update authorizes skipping review of eventual change sets.

## Manual workflow: read-only inspection

[Monitoring Network](../../../.github/workflows/monitoring-network.yml) is manually
run in `openremote/core`, using the protected `monitoring-network` environment and
`ACCOUNT_NAME` and `ACTION` inputs. Select **inspect** for this read-only check
(the default action is **preview**, described below). It reads configuration once, then authenticates separately
as the customer and central provisioning roles and inspects their network resources.
There is no automatic push/PR trigger, Apply action or customer caller yet.
**The inspect action performs no change set, peering operation, route write or host restart.**

Before the first inspection:

1. Provision the configuration reader and both provisioning roles using the reviewed
   templates and connection settings. Match core's exact immutable repository/environment
   OIDC subject in all three trusts. The acceptance role is a prerequisite for later
   provisioning; this inspection does not assume it or test its permissions.
2. Protect core's `monitoring-network` environment and set
   `MONITORING_NETWORK_CONFIG_ROLE_ARN` to the reader stack's output. Keep the existing
   branch/reviewer restrictions; do not broaden them to bypass a failed run.
3. Publish the approved connection parameter as described above, using actual prerequisite
   outputs. The reader needs access to that parameter; each provisioning role needs the
   Describe/List permissions already included in its template.
4. Review and merge the workflow revision before running it where the environment only
   permits `main`. GitHub also requires the workflow to exist on the default branch for
   manual dispatch. No AWS resources need to be removed before running this inspection.

In core's **Actions → Monitoring Network → Run workflow**, select the reviewed revision,
enter the approved connection name, select **inspect**, and approve the environment job if required.
Read the configuration and network sections in the run summary. Download the artifacts
if any review reason needs investigation:

- `monitoring-connection-<run>-<attempt>` contains the resolved parameter name/version,
  connection settings and core revision. It is uploaded before the network reads.
- `monitoring-inspection-<run>-<attempt>` contains the combined report and both account
  inventories. It is uploaded even when the completed report requires review.
- Both artifacts are retained for seven days and contain infrastructure identifiers,
  not credentials. They are visible to users with access to the run/artifacts.

Interpret the result as follows:

| Result                           | Operator response                                                                                                                                        |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authentication or AWS read fails | Check the named role/read and deployed trust/policy. The job stops; failure is never interpreted as an absent resource.                                  |
| `review_required` (red workflow) | Read `blockers`, `peerings` and `relevant_routes` in the report. Resolve ownership/conflicts or prepare an explicit migration. Nothing was changed.      |
| `inspection_passed`              | No conflict was found within the inspected scope. Select Preview to propose change sets; this is not approval to Apply or proof of working connectivity. |

For an existing manually created connection, `peering_outside_configured_stack` and
`route_outside_configured_stack` are expected. A central-requested peering also reports
`peering_direction_or_identity_mismatch`, because the target design uses the customer
as requester. Preserve those resources until the explicit migration is reviewed.
A clean connection with no peering/routes can pass inspection but is not connected yet.

For live validation, check both authenticated accounts, VPC CIDRs, approved table IDs,
stack statuses and relevant routes against the known inventory. Confirm the expected
review reasons for existing manual resources and that current telemetry remains fresh.
The earlier negative lookup checks remain useful when changing lookup behavior: a
nonexistent name or `invalid/name` must fail before network inspection. They do not
prove authorization boundaries; use policy review/simulation for those checks.

## What the inspection checks

`inspect.sh` uses the same Bash/jq/AWS CLI tools as `connection.sh`, plus `mktemp`.
It takes `customer` or `monitoring` and the already resolved connection JSON. It requires
credentials for that side's exact provisioning role; it does not log in or assume roles.
Each AWS call has a 60-second timeout and five-second termination grace period.
Private temporary response files are removed when the script exits.

The reader verifies the account/role, VPC availability and ownership, and exact approved
route-table membership. It reads peerings in both directions and the configured stack's
status/resource list. Only AWS's explicit stack-not-found response means an absent stack;
a denied read or timeout stops inspection. A successful read prints one inventory JSON.

`inspection-report.jq` combines both inventories and flags overlapping/unsupported IPv4
CIDRs, inconsistent peering observations, multiple or non-active connections, wrong
requester/accepter identities, conflicting routes, stack resources missing from the
inspected scope, unfinished stacks and stacks with a service role. It supports the
same single-primary-IPv4-CIDR layout as the templates. It reports exact and overlapping
routes to the peer CIDR, excluding default routes; unrelated routes are left alone.

Ownership is checked **only against the two configured stacks**. A resource outside
those stacks might belong to another stack; the report does not authorize adoption or
deletion. This is not a full CloudFormation drift check. It does not validate template
contents, SGs/NACLs, subnet coverage, DNS, IPv6 connectivity, quotas, acceptance-role
permissions or packet delivery. Reads are sequential snapshots, not an atomic view;
future Preview/Apply must re-read state before proposing or executing changes.

## Preview without execution

In the same workflow, select **preview** (the default) and the approved connection name.
Inspection runs first. Any inspection blocker stops the workflow **before** CreateChangeSet;
there is no migration override. In particular, leave an existing manual peering and its
routes in place: preview will report the same migration requirements as inspection.

When inspection passes, the workflow creates a customer change set from the repository's
source template and exact resolved parameters. It then proposes central return routes
when the customer stack has a verified active peering output and the customer proposal
does not change that peering. Otherwise it reports `pending_customer_peering`, with the
intended central tables and destination recorded in `monitoring-route-intent.json`.
It never substitutes the old manual peering or a fabricated ID.

Both provisioning roles are authenticated again before their preview steps. The Bash
script re-inspects that side before requesting a proposal; the opposite side remains
this run's earlier observation. Runs for the same connection are serialized with
cancellation disabled. This does not lock out console users or other repositories.
Future Apply must revalidate both sides and create fresh change sets.

The summary lists each side's result and proposed resource actions/replacements:

| Result                     | Meaning                                                                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `changes_available`        | A change set is available in CloudFormation for review; nothing was executed.                                                            |
| `no_changes`               | CloudFormation reported the recognized empty-update result. The failed/empty change-set record is retained as evidence.                  |
| `pending_customer_peering` | Central route intent is shown; its actual change set must wait for the customer peering resulting from a separately approved deployment. |
| `preview_incomplete`       | A request/read failed or was interrupted. Inspect the printed stack/change-set name and retained AWS response before retrying.           |

Download `monitoring-preview-<run>-<attempt>` for parameters, before-preview inventories,
CloudFormation responses and the concise results (seven-day retention). Open the named
change sets in the appropriate accounts' CloudFormation consoles and inspect resource
actions and replacement details. A successful preview does not test acceptance-role
permissions, resource creation or connectivity. **Do not execute these preview change
sets manually; Apply creates its own fresh proposals.** Both provisioning
roles need the scoped LanguageExtensions permission described below.

Creating a change set writes CloudFormation metadata. For a new stack it also leaves an
empty `REVIEW_IN_PROGRESS` stack; existing stacks retain their running resources.
See [AWS change-set behavior](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/create-change-set.html).
No automatic cleanup is performed. To discard a reviewed proposal, delete that exact
change set in CloudFormation. To retry a fresh CREATE preview, an authorized operator
must inspect and delete the **empty placeholder stack** first: confirm the exact
account/name, `REVIEW_IN_PROGRESS` status and empty Resources tab. Routine workflow roles
have no DeleteStack permission. Never delete an installed or unrelated stack for this
purpose. Pending/busy/failed stacks are blocked rather than silently reused or repaired.

Follow the [disposable preview runbook](tests/disposable-preview.md) for the exact
fixture, IAM, parameter and cleanup steps. It uses isolated test VPCs in both accounts.

Live validation after review/merge:

1. Run Preview against the existing manual connection. Expect the same three migration
   blockers, no new change set, and unchanged telemetry.
2. Use an approved disposable connection with separate IAM scopes, stack names and SSM
   parameter, with no existing peering or matching routes. Expect a customer CREATE
   proposal and central `pending_customer_peering`. Inspect the proposal and confirm
   no EC2 peering/routes were created. Do not remove the working manual connection to
   make this test pass.
3. Discard the disposable proposal and empty placeholder explicitly. Follow the Apply
   validation below before testing unchanged UPDATE previews and scheduling the real
   migration. Replacement proposals remain review-only.

## Apply

Select `ACTION=apply` in the same protected core workflow, using the reviewed core
revision and approved connection name. Review the parameter version in the run summary;
Apply reads it once for this run and creates new change sets. It never executes a
previous Preview artifact. Discard any **empty** `REVIEW_IN_PROGRESS` placeholder left
by Preview first, as described above; an installed stack must not be deleted for this.

The operation is:

1. Inspect both accounts with their exact provisioning identities and reject conflicting
   or externally owned resources, busy/failed stacks and unsupported topology.
2. Reinspect the customer side, build a fresh customer change set, and allow only the
   new peering/routes or added routes in approved tables. Any removal, modification or
   replacement stops before execution. Recheck the local inventory and exact change
   set immediately before executing it.
3. Wait for the customer stack's completion event with this run's request token. Verify
   its output identifies the expected active peering and that all configured routes
   exist, are active and belong to that stack.
4. Authenticate the central role and reinspect its network against the completed
   customer inventory. Prepare and apply the central routes using that verified peering
   ID, then check its stack and routes in the same way.
5. Report both outcomes and verify their combined ownership/topology. This verifies
   AWS resource state; it does not prove packet delivery or fresh telemetry.

An unchanged proposal skips execution but still verifies live resources. Each side
has a ten-minute execution wait after proposal creation (which has its own five-minute
limit). Timeout or interrupted execution is an **unknown outcome**, not evidence that
AWS made no changes. The workflow retains its resolved configuration, revision, change
sets, stack events and before/after inventories for seven days.

CloudFormation's normal per-stack rollback is explicitly enabled when executing a
change set. The workflow does not undo a successful customer stack when the central
stage fails, delete stacks, adopt manual resources, or automatically repair failures.
See [ExecuteChangeSet](https://docs.aws.amazon.com/cli/latest/reference/cloudformation/execute-change-set.html).
Only the workflow is serialized; console actions and other tools can still race with
it. Coordinate changes to the same VPC pair with other operators.

### Reading results and retrying

Download `monitoring-apply-<run-id>-<attempt>` from the GitHub run's **Artifacts**.
The per-side results are `customer-apply.json` and `monitoring-apply.json`:

| Result             | Operator meaning                                                                      |
| ------------------ | ------------------------------------------------------------------------------------- |
| `applied`          | This side completed execution and its expected resources were verified.               |
| `unchanged`        | No execution was needed; the expected existing resources were verified.               |
| `apply_incomplete` | Read `phase`, `execution_attempted`, the change set and stack events before retrying. |
| Apply not reached  | An earlier step failed; this side was not attempted by this run.                      |

When customer succeeds and central fails, keep the customer stack and peering. Inspect
both actual stacks in AWS. A new workflow run can continue when stacks are absent or
`CREATE_COMPLETE`/`UPDATE_COMPLETE` and inspection passes: the customer side should be
unchanged, then the central side is proposed again. Discard only an empty preview
placeholder if one was left. A failed, rolling-back or busy stack needs explicit operator
resolution first. Do not grant broader permissions or execute a retained proposal to
bypass these checks. A timeout does not cancel AWS work; wait for its actual outcome.

### First live Apply test

Run this only after the Apply change is reviewed and merged to the protected branch.
Use the retained `preview-check` fixtures and dedicated roles from the disposable Preview
test. Keep the existing working connection and its parameter unchanged.

1. In the customer account, confirm `monitoring-preview-check-customer` is the empty
   `REVIEW_IN_PROGRESS` placeholder, discard its exact unexecuted change set and delete
   that empty placeholder. Confirm the central network stack is absent. Leave the two
   VPC fixture stacks, three IAM stacks and test parameter in place.
2. Run Inspect for `preview-check`. Expect both network stacks absent, no peerings and
   no nonlocal routes. Stop if anything refers to a working VPC or a different account.
3. Run Apply. Expect customer `applied`, then monitoring `applied`, and the final
   combined verification to pass. In AWS, check both network stacks are `CREATE_COMPLETE`,
   share the same active peering ID, and the peering requester is the customer fixture.
   Check the two customer routes target the central fixture CIDR and the two central
   routes target the customer fixture CIDR, all using that peering. Confirm working
   telemetry remains fresh.
4. Run Apply again. Expect both sides `unchanged` and `execution_attempted=false`;
   the peering ID and route targets must remain the same.
5. Run Preview. Expect both sides `no_changes`; this now exercises an actual central
   change set as well as the customer one. Retain the run evidence. There are no hosts
   in these fixtures, so packet delivery is not tested here.

After an Apply test, the Preview-only cleanup instructions no longer suffice. When
retiring these fixtures, first delete the **test central route stack**, then the **test
customer network stack** using the authorized administrator sessions, waiting for each
to finish. Confirm their peering and nonlocal routes are gone. Only then retire the test
parameter, IAM stacks and VPC fixtures. Never delete the shared OIDC providers or
configuration reader. Retain fixtures instead if the next agreed test needs them.

## Identities and ownership

Use dedicated network-provisioning identities controlled by the central core workflow.
The target authentication is GitHub OIDC with an exact `openremote/core` repository
and protected `monitoring-network` environment. Environment/branch protection is
configured separately. Do not add AWS keys or grant customer-repository jobs access
to the central route role. The existing account workflow currently uses AWS credential
secrets; adopting OIDC for its broader account-creation duties is a separate decision.

The customer role operates one customer networking stack with temporary caller
credentials, without a CloudFormation service role. It is the `RequesterRoleName`
trusted by the central acceptance role. The acceptance role only accepts the approved
VPC pair; a separate central provisioning identity operates the return-route stack.
Infrastructure's `grafana/networking/cloudformation-central-route-role.yml` defines
that identity with exact core/environment OIDC trust; provision it before inspection.
The workflow obtains each account's credentials separately through OIDC; the central role does not assume the customer role.

`cloudformation-customer-role.yml` supports exact repository/environment trust. For
this centrally run design, set `GitHubRepository` to
`openremote@4995595/core@50994619`, even though the role is deployed in the customer
account. This is GitHub's immutable subject prefix without `repo:`; confirm it with
`gh api repos/openremote/core/actions/oidc/customization/sub`. Both numeric IDs are
required. When updating an existing stack, replace the old `openremote/core` parameter
value and review the trust-policy change without changing resource permissions. The account-local OIDC provider is a
prerequisite. The central acceptance and route-provisioning IAM templates
live in infrastructure. Application and Alloy identities remain unchanged.

## Bootstrap order

A privileged operator provisions IAM prerequisites; the networking workflow cannot
create or update its own role.

1. Agree the connection, customer role/stack names and protected core GitHub environment.
2. In the central account, provision the acceptance stack for this customer account,
   exact role name and VPC pair. Its account-plus-PrincipalArn trust permits this
   ordering before the customer role exists. Retain the acceptance-role ARN output.
3. In the customer account, review and deploy `cloudformation-customer-role.yml` with
   that ARN and the approved parameters. This requires `CAPABILITY_NAMED_IAM`.
4. In the central account, provision the connection's central route role and the shared
   configuration reader from infrastructure. Set the reader ARN in the protected core
   environment and publish the connection JSON using the reviewed role outputs.
5. Later, validate OIDC identities, parameter lookup and the actual CloudFormation path
   on a disposable connection before migrating the existing shared peering.

The networking stack name must differ from the IAM prerequisite stack name, the
standard VPC stack and application stacks. It must be new, or demonstrably owned by
this integration. Do not reuse an unrelated existing stack or one with a stored
CloudFormation service-role ARN. CloudFormation can reuse a previously assigned
service role; inspection flags that situation before any future writes.

## Parameters

| Parameter               | Meaning                                                                    |
| ----------------------- | -------------------------------------------------------------------------- |
| `RoleName`              | Exact pathless customer role name; must match the central acceptance trust |
| `GitHubRepository`      | `openremote@4995595/core@50994619` for the centrally initiated workflow    |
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

- `Fn::ForEach` uses AWS's managed `LanguageExtensions` transform. Both provisioning
  roles also allow `cloudformation:CreateChangeSet` on the exact regional
  `arn:aws:cloudformation:<region>:aws:transform/LanguageExtensions` resource. This
  supplements the stack-scoped permission; it does not grant other transforms or stacks.
  Existing IAM stacks must be updated from the corrected templates before Preview.
  See [AWS transform authorization](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/control-access-with-iam.html).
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
| `MonitoringRouteTableIds` | `monitoring.route_table_ids` in resolved connection input     |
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
These are template capabilities; the initial Apply operation rejects modifications,
removals and replacements before execution.
CloudFormation failure/rollback affects this stack, not the already completed customer
stack. Inspect both accounts before retrying. For eventual teardown, remove central
return routes before deleting the customer connection using an authorized operator session.

The central provisioning-role template is prepared in infrastructure. EC2 route
authorization is at table level here too: approved tables can also hold routes for
other customers.
Restrict this access to the centrally controlled provisioning workflow. A customer-specific
stack name alone does not restrict direct EC2 writes to one customer's CIDR. Keep this
permission review separate from the acceptance role and from the route-only template.

## One-time migration sequence (not ready to execute)

The target is a customer-requested, CloudFormation-owned connection. An existing manual
connection is not adopted or deleted by Preview. This is the sequence to finalize after
Apply and disposable create/update/recovery tests are available:

1. **Prepare while the current connection is healthy.** Save both accounts' exact peering
   endpoints, route destinations/targets and ownership. Verify subnet coverage, SG
   references tied to the peering, application health and fresh telemetry from both
   environments. Preserve the standard developers-VPC peering and unrelated routes.
2. **Review the replacement and fallback together.** Confirm the approved role/stack/table
   configuration and disposable tests. Write exact connection-specific removal and
   restoration commands from the fresh inventory, including permissions to accept a
   replacement peering and restore both route directions. A recreated fallback peering
   gets a new ID: do not replay routes pointing to the deleted ID.
3. **Agree the shared monitoring interruption window.** This affects staging and production
   using that VPC. Brief telemetry gaps are acceptable; application/developers-VPC
   connectivity must remain intact. Do not start until the tested Apply operation and
   restoration procedure are ready and reviewed.
4. **Remove only the inventoried manual connection.** Using an authorized operator session,
   remove its exact matching routes from both sides and then the old peering. Re-inspect
   both accounts; do not broaden cleanup to other routes or peerings if a blocker remains.
5. **Preview and deploy the reviewed replacement.** First propose/review the customer
   peering and routes. Discard its empty Preview placeholder before Apply. Apply deploys
   the customer stack, verifies its output and connection state, then prepares and
   executes the central route proposal within the approved scope.
   Central preview is initially pending because the replacement peering ID does not exist.
6. **Verify and close the window.** Check all intended routes and subnet paths, fresh logs,
   metrics and application scrape health in both environments, and unchanged application
   and developers-VPC connectivity. Check traces only if a sender is active. An unchanged
   rerun must preserve peering identity and route targets.

On partial failure, inspect CloudFormation events and both accounts before acting.
Do not overwrite a managed route with a manual fallback. Decide whether to finish the
failed side or explicitly remove the new integration's resources before restoring the
saved topology with its current peering ID. There is no automatic cross-account rollback.
Keep the exact recovery commands and customer inventory in the operator's migration
record; this generic runbook deliberately contains no customer resource IDs.

## Validation and next steps

From the core repository root, with Bash, jq and `timeout` available on `PATH`:

```sh
bash -n .ci_cd/aws/monitoring-network/connection.sh
bash -n .ci_cd/aws/monitoring-network/inspect.sh
bash -n .ci_cd/aws/monitoring-network/preview.sh
bash -n .ci_cd/aws/monitoring-network/apply.sh
shellcheck .ci_cd/aws/monitoring-network/connection.sh .ci_cd/aws/monitoring-network/inspect.sh .ci_cd/aws/monitoring-network/preview.sh .ci_cd/aws/monitoring-network/apply.sh
uv run --no-project --with-requirements .ci_cd/aws/monitoring-network/tests/requirements.txt python -B -m unittest discover -s .ci_cd/aws/monitoring-network/tests -v
uv tool run cfn-lint .ci_cd/aws/monitoring-network/cloudformation-*.yml
go run github.com/rhysd/actionlint/cmd/actionlint@v1.7.7 -shellcheck= -pyflakes= .github/workflows/monitoring-network.yml
```

Python offline tests exercise Bash inspection, Preview and Apply with a fake AWS CLI, check the jq report
and workflow summaries, and protect the intended trust, permission and resource boundaries.
These tests do not need AWS credentials or access. ShellCheck checks the scripts; lint
validates the CloudFormation schema. They do not prove AWS authorization, SCPs, the provider's
tag-on-create behavior, rollback or role-assumption behavior. Validate those using the
actual role and disposable resources when the connection template/workflow are ready.
Do not broaden permissions preemptively when diagnosing a failed check.

These templates have no downstream application/API effect and require no changes to
Extensions or customer application/Alloy callers. The account-provisioning integration
and standalone core workflow will share this operation. This README is their maintained
operator reference; no customer-project caller is required for shared networking.

References:

- [Core CI/CD conventions](https://docs.openremote.io/docs/developer-guide/ci-cd-pipeline/)
- [CloudFormation temporary credentials and service roles](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-iam-servicerole.html)
- [EC2 resource and condition-key support](https://docs.aws.amazon.com/service-authorization/latest/reference/list_ec2.html)
- [CloudFormation action/resource scopes](https://docs.aws.amazon.com/service-authorization/latest/reference/list_cloudformation.html)
- [Native CloudFormation route iteration](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/intrinsic-function-reference-foreach.html)
- [Language transform update considerations](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/transform-aws-languageextensions.html)
- [Creating Parameter Store parameters](https://docs.aws.amazon.com/systems-manager/latest/userguide/parameter-create-console.html)
- [CLI parameter creation and updates](https://docs.aws.amazon.com/cli/latest/reference/ssm/put-parameter.html)
- [Manual dispatch and default-branch prerequisite](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)
