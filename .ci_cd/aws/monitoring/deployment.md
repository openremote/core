# SSM monitoring deployment

`cloudformation-monitoring-deploy.yml` connects an exact S3 bundle version to the
[host deployment script](../../monitoring/deployment.md). It creates one
Command document and one inline policy on the existing monitoring workflow role.
This is a local implementation awaiting CloudFormation review and live acceptance;
creating the stack does not invoke the document or change any containers.

## Scope and trust

The document defaults to `plan`. `deploy` must be explicitly selected. It checks the
instance's caller identity, downloads a versioned bundle, verifies its SHA-256,
extracts only the expected files into a private temporary directory and invokes
`deploy.sh`. The script owns all mount, container, state and lifecycle checks; the
document does not implement another installer, lock or recovery protocol.

**Deployment bundles contain trusted code executed as root.** The checksum detects
incorrect downloads; it does not authenticate an independent publisher when the
caller supplies both bundle and checksum. A principal with artifact upload and this
SSM invocation permission can execute code on the selected instance, including by
submitting a modified script with `Action=plan`. Bundle validation and fixed command
arguments do not sandbox that code. Review changes to the core revision,
customer configuration and workflow, and retain the existing GitHub environment/OIDC
restrictions. Grant this policy only to the dedicated monitoring deployment role.

The policy permits `SendCommand` on the named document and exact instance, plus
regional `GetCommandInvocation`. It adds no S3, Secrets Manager or IAM management
actions. Existing identity/artifact-access/secret stacks supply those prerequisites.
Previous preflight and artifact-check documents are unchanged. All existing role
permissions remain effective; these additional Allows are not exclusive restrictions.

## Fixed CloudFormation settings

| Parameter                | Source                                                                 |
| ------------------------ | ---------------------------------------------------------------------- |
| `EnvironmentName`        | The environment prefix used by the artifact-access stack.              |
| `MonitoringRoleName`     | Existing dedicated GitHub monitoring role.                             |
| `EC2RoleName`            | Existing instance role, verified by STS before download.               |
| `InstanceId`             | Exact SSM-managed instance; update after an instance replacement.      |
| `ProjectName`            | Independent monitoring Compose project, never the application project. |
| `ExpectedDataVolumeUUID` | Independently verified retained XFS filesystem UUID.                   |
| `MonitoringSecretArn`    | Full ARN from the populated environment secret stack.                  |

The bucket is `openremote-monitoring-<account>-<region>` and the installation root is
`/opt/openremote/monitoring`. The secret must belong to this account and region.
Callers cannot override these settings through command parameters. Passwords are
never included in the document, invocation or artifact. EC2 retrieves them directly
only when `deploy.sh deploy` reaches secret preparation. `plan` does not read them.

Use the infrastructure provisioning identity to validate and review a change set
with `CAPABILITY_NAMED_IAM`. Expect only `AWS::SSM::Document` and `AWS::IAM::RolePolicy`.
Verify that the document name `openremote-monitoring-<environment>-deploy` and policy
name `openremote-monitoring-<region>-<environment>-deploy` are not owned elsewhere.
The document uses `UpdateMethod: NewVersion`; always select and record a numeric
SSM document version in the eventual workflow, not `$LATEST` or `$DEFAULT`.

## Bundle format and migration

Use a gzip-compressed USTAR archive named `bundle.tar.gz`. The host needs GNU tar
with `--to-command`, gzip and the [host prerequisites](../../monitoring/deployment.md).
The document verifies the downloaded bytes, then checks the exact file list before
streaming regular files into a private directory. It rejects links, sparse files,
duplicates and unexpected paths. The limits are 8 MiB downloaded, 5 MiB for the
uncompressed tar stream including headers and padding, 1 MiB per file and 4 MiB
total file content.

For manual packaging, prepare `bundle-input` with these files from the reviewed
Core revision and a reviewed, non-secret customer environment file.

```text
deploy.sh
compose.yaml
compose.traces.yaml
customer.env
config/logs.alloy
config/host-metrics.alloy
config/traces.alloy
image.override.yaml          # optional digest for exact reconstruction
```

Include the trace files even when disabled. Exclude credentials, release directories
and runtime overrides. Package the explicit list below. For exact reconstruction,
append `image.override.yaml` to the list.

```sh
tar --format=ustar -czf bundle.tar.gz -C bundle-input \
  deploy.sh compose.yaml compose.traces.yaml customer.env \
  config/logs.alloy config/host-metrics.alloy config/traces.alloy
sha256sum bundle.tar.gz
```

Upload only after success, once per unique release ID, to
`<environment>/releases/<release-id>/bundle.tar.gz`. Record the exact S3 version ID
and checksum. Retain the old workflow SHA, bundle source SHA and numeric SSM
version together. The Python document expects `deploy.py` and the Bash document
expects `deploy.sh`. Update both SHA pins and the numeric document version
together during a dispatch-free window, then run plan.
To revert future requests, restore the old pins together and plan again. To recover
a running collector, use the [host rollback procedure](../../monitoring/deployment.md)
from a trusted checkout. The installer is outside the installed release directories.

## Invocation and failure behavior

| Command parameter | Meaning                                                                                            |
| ----------------- | -------------------------------------------------------------------------------------------------- |
| `Action`          | `plan` (default) or explicitly requested `deploy`.                                                 |
| `ReleaseId`       | 1–100 letters/digits/underscore/hyphen, starting with a letter/digit; no path.                     |
| `VersionId`       | Exact non-null S3 object version returned by upload.                                               |
| `SHA256`          | Lowercase SHA-256 of the bundle.                                                                   |
| `CreateState`     | `false` by default; `true` only for an explicitly reviewed fresh installation, including its plan. |
| `EnableTraces`    | `false` by default; select `true` consistently for plan/deploy when trace settings are reviewed.   |

SSM parameters use `ENV_VAR` interpolation and are validated again in Bash. Require
an agent supporting this interpolation; no fallback inserts input into shell code.
The wrapper passes an environment with only fixed system paths and instance-role AWS
configuration to child commands. AWS responses/errors and file contents are not
printed. The reviewed host script's safe output goes to the SSM result, together with
the non-secret object key/version/checksum selection.

Download/identity commands have bounded timeouts. The host action has 900 seconds
within a 1200-second SSM step. Normal success/failure removes the temporary bundle;
installed release files remain under the host script's ownership. A hard kill/reboot
can leave a private temporary directory. Timeouts or interruption do not prove that
Docker work stopped: inspect actual host status before retrying. No automatic
rollback, volume removal, release cleanup or application restart is performed here.

SSM exposes only plan and deploy. Verify backend delivery separately.

## Validation

Run the [isolated Linux tests](../../monitoring/deployment.md#local-tests).
They exercise the rendered shell document, including the workflow packaging
step, fake AWS responses, malformed bundles and host failures. Before deploying
through the [staging workflow](../../monitoring/workflow.md), confirm that manual
plan succeeds with the reviewed document version and the intended target.

References: [SSM parameter interpolation](https://docs.aws.amazon.com/systems-manager/latest/userguide/documents-syntax-data-elements-parameters.html),
[versioned GetObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html).
