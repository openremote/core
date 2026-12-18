# Host deployment

Run `deploy.sh` as root on Linux using Bash 4.2+, jq 1.6+, GNU coreutils,
util-linux (findmnt and flock), iproute2 (ip and ss), curl, cmp, AWS CLI and Docker.
Use a Compose plugin or standalone `docker-compose` with JSON config output and
`up --pull never`. Use a trusted PATH and HOME. The installer uses the local Docker
socket and EC2 instance role, ignoring inherited AWS credential overrides and
profile files. SSM supplies a fixed PATH and HOME.

The [staging workflow](workflow.md) sends a [versioned tar.gz bundle](../aws/monitoring/deployment.md)
to SSM. Keep a trusted checkout of the matching Core revision for local status and
recovery. SSM removes its temporary files after the operation.

## Inputs and ordinary files

Use the trusted `.ci_cd/monitoring` directory from the selected core revision
and a customer-owned `customer.env`. Supply the independent project name explicitly;
`--project` is authoritative for Compose. Keep it distinct from the application project.
Select `--traces` only when the trace receiver settings and clients have been reviewed.

The default host layout is:

```text
/opt/openremote/monitoring/<project>/
  deploy.lock
  current -> releases/<last-successful-release>
  previous -> releases/<previous-successful-release>
  releases/<timestamp-and-random-suffix>/
    compose.yaml
    compose.traces.yaml       # only when enabled
    customer.env
    config/
    image.override.yaml      # resolved registry digest
    runtime.override.yaml    # ownership labels and absolute credential file paths
    credentials/
      loki_password
      metrics_password
```

Files are root-owned mode 0600; release/credential directories are private. The
runtime override takes precedence over the password file paths in `customer.env`.
The password values are not environment variables, command arguments or output.
The two JSON-formatted overrides are valid YAML usable by ordinary Compose commands.
There is no journal or separate image metadata database. Status reads Docker, not an
assumption that the `current` pointer describes what is running after a failed update.

The source image can be a version tag or a retained `image.override.yaml` containing
a digest. Deploy resolves/pulls it and saves the digest. Rollback uses that same digest and reuses it from the local cache when available;
otherwise it must pull that exact digest. It never substitutes a re-resolved tag.
Global image/volume pruning is outside the script.

## Plan and deploy

The source defaults to the directory containing `deploy.sh`. From a trusted checkout:

```sh
sudo -n bash .ci_cd/monitoring/deploy.sh plan \
  --project alloy-customer-staging \
  --env-file /path/to/customer.env \
  --data-uuid <verified-data-filesystem-uuid> \
  --create-state
```

`plan` checks the data mount, project/volume ownership, settings and port conflicts.
It renders Compose in a temporary directory which is removed afterwards. It does
not pull images, fetch passwords, create volumes or modify installed releases. It
reports observed state and disk availability; it does not promise a no-change result
without resolving the image and comparing current secret contents. Review available
host memory and disk capacity before deployment as well; there is no automatic sizing.

`--create-state` authorizes creation of a missing volume only when there is no current
release or project container. Omit it for normal updates and retained-state rebuilds.
It never authorizes replacing an existing volume or initializing an unknown one.
A missing expected volume must be investigated, not silently replaced.

After review, use the same inputs with `deploy` and the environment's full secret ARN:

```sh
sudo -n bash .ci_cd/monitoring/deploy.sh deploy \
  --project alloy-customer-staging \
  --env-file /path/to/customer.env \
  --data-uuid <verified-data-filesystem-uuid> \
  --secret-arn <full-monitoring-secret-arn> \
  --create-state
```

Add `--traces` to both commands when intended. Only deploy/rollback acquire the
nonblocking installation lock. The sequence is: check mount/ownership/settings;
fetch and validate passwords; pull/pin image and prepare private files; validate
Alloy without network/host mounts; establish or check writable state; apply only
`alloy` through Compose and wait for local readiness/component health.

An identical rerun reuses the existing release paths, so ordinary Compose leaves a
running unchanged container intact. An explicitly requested deployment starts a
stopped collector or recreates a missing one. Changed configuration, image digest
or password contents selects a new release. Disable/skip deployment for intentional
maintenance stops. No application containers or networks are managed by this script.

## Status and explicit rollback

```sh
sudo -n bash .ci_cd/monitoring/deploy.sh status \
  --project alloy-customer-staging
```

Status reports actual container/image, local health, and retained release pointers.
Use the printed container ID with `sudo docker logs --tail 80 <container-id>` for
diagnostics. Local readiness and component health do not prove backend delivery;
verify fresh logs, host metrics and enabled traces centrally after deployment.

For a successful deployment that you want to undo, `rollback` defaults to `previous`:

```sh
sudo -n bash .ci_cd/monitoring/deploy.sh rollback \
  --project alloy-customer-staging \
  --data-uuid <verified-data-filesystem-uuid>
```

After a **failed update**, `current` still points to the last successful release.
Use `rollback --release /opt/openremote/monitoring/<project>/current` with the same
project/UUID arguments to restore that release. The failed attempt remains available
for inspection. A failed first install has no previous successful release; fix its
inputs and explicitly redeploy. Nothing attempts rollback automatically.

Rollback restores configuration/image/credentials, not volume history. Backend-revoked
passwords cannot be revived by rollback; redeploy the desired older configuration
with valid Secrets Manager credentials in that case. Confirm image/state compatibility
before downgrading Alloy. After a command timeout or interruption, inspect actual
status before retrying; Docker work may continue after its CLI exits.

## Persistence and remaining rollout work

The state volume has a stable explicit name and a monitoring project label. It must
use the local driver with no driver options, under the verified retained XFS mount.
New state is initialized once; existing state only gets a temporary write check,
never recursive ownership repair. A fresh boot disk with the same labeled retained
volume can be rebuilt through normal deploy without old local release metadata.

An existing Python-managed installation uses the same labels, state and release
layout. Verify its current status and run plan with the same project and volume.
Omit `--create-state` for the update. A foreign project container, volume or
occupied listener blocks deployment and requires a separate cutover review.

No automatic release cleanup is implemented in this first increment. Keep current,
previous and failed attempts for review; define bounded retention before production.
Only an allowlisted, non-secret resolved artifact should be retained externally:
Compose files, config fragments, customer.env and image.override.yaml. Never archive
a whole host release directory, which also contains passwords. The staging workflow packages the version tag.
Retain the resolved override separately for exact image reconstruction. Recreate credentials from Secrets Manager after boot-disk replacement.

## Local tests

From the Core root, build a disposable Linux image with test dependencies.
Run as container root with networking disabled, the checkout read-only and no
Docker socket or AWS credentials. The failed-health case waits for the full
90-second deadline.

```sh
docker build -t alloy-offline-tests - <<'EOF'
FROM alpine:3.22
RUN apk add --no-cache bash jq coreutils util-linux tar gzip python3 py3-yaml shellcheck actionlint
WORKDIR /src
EOF
docker run --rm --network none -v "$PWD:/src:ro" alloy-offline-tests python3 -B -m unittest discover -s .ci_cd/monitoring/tests
docker run --rm --network none -v "$PWD:/src:ro" alloy-offline-tests python3 -B -m unittest discover -s .ci_cd/aws/monitoring/tests
docker run --rm --network none -v "$PWD:/src:ro" alloy-offline-tests shellcheck .ci_cd/monitoring/deploy.sh
docker run --rm --network none -v "$PWD:/src:ro" alloy-offline-tests actionlint .github/workflows/monitoring-deploy.yml
cfn-lint .ci_cd/aws/monitoring/cloudformation-monitoring-deploy.yml
```

These tests use temporary files and fake Docker/AWS responses. They cover install,
rerun/start, update, explicit rollback, missing state, reconstruction, invalid config,
failed health, ownership/port conflicts, trace addresses, secret shape and mount
validation. They do not prove real Compose recreation, image permissions or delivery.
Run the [disposable host lifecycle check](tests/lifecycle.md) before touching
the existing collector. It exercises real Docker install/rerun/update/rollback and
retained-state reconstruction with dummy credentials.

References: [Compose up](https://docs.docker.com/reference/cli/docker/compose/up/),
[Alloy readiness and component health](https://grafana.com/docs/alloy/latest/reference/http/).
