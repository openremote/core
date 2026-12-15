#!/usr/bin/env python3
"""Opt-in Linux/root Docker lifecycle check. Uses dummy credentials and disposable state."""
import argparse
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import uuid

SOURCE = Path(__file__).resolve().parents[1]
DATA = Path("/var/lib/docker/volumes")
LABEL = "org.openremote.monitoring.project"
ROOT_LABEL = "org.openremote.monitoring.root"
ENV = dict(PATH="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", HOME="/root", DOCKER_HOST="unix:///var/run/docker.sock")
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))
ARN = "arn:aws:secretsmanager:eu-west-1:000000000000:secret:fixture-only"


def docker(*args):
    return subprocess.check_output(["docker", *args], env=ENV, text=True, timeout=30)


def pointer(root, name):
    path = root / name
    return path.resolve(strict=True) if path.is_symlink() else None


def listeners(port):
    return subprocess.check_output(["ss", "-H", "-ltn", f"sport = :{port}"], env=ENV, timeout=10)


def fixture_environment(root):
    # Both implementations pass their trusted caller's PATH to child commands.
    # Refuse pulls even if a cached digest disappears during the test.
    binary = root / "bin"
    binary.mkdir()
    scripts = {
        "aws": """#!/usr/bin/env python3
from pathlib import Path
import json, sys
if "get-caller-identity" in sys.argv:
    print(json.dumps({"Account": "000000000000", "Arn": "arn:aws:sts::000000000000:assumed-role/fixture/instance"}))
elif "get-secret-value" in sys.argv and "FIXTURE_ARN" in sys.argv:
    print(json.dumps({"ARN": sys.argv[sys.argv.index("--secret-id")+1], "VersionStages": ["AWSCURRENT"],
                      "SecretString": (Path(__file__).parents[1] / "dummy-secret.json").read_text()}))
else:
    sys.exit(1)
""",
        "docker": """#!/bin/sh
test "$1" != pull || exit 1
exec /usr/bin/env PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin docker "$@"
""",
        "curl": """#!/bin/sh
test ! -f "$(dirname "$0")/fail-health" || exit 1
exec /usr/bin/env PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin curl "$@"
""",
    }
    for name, script in scripts.items():
        path = binary / name
        path.write_text(script.replace("FIXTURE_ARN", ARN))
        path.chmod(0o700)
    env = dict(ENV, PATH=str(binary) + ":" + ENV["PATH"])
    for name in scripts:
        check(shutil.which(name, path=env["PATH"]) == str(binary / name), "Fixture executable missing")
    return env


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def snapshot():
    ids = docker("ps", "-aq", "--no-trunc").split()
    if not ids:
        return []
    return sorted(docker("inspect", "--format", "{{.Id}} {{.State.StartedAt}} {{.RestartCount}}", *ids).splitlines())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-uuid", required=True, help="Independently verified retained data filesystem UUID")
    parser.add_argument("--python-baseline", type=Path, help="Trusted original deploy.py to use for initial install")
    args = parser.parse_args()
    check(sys.platform == "linux" and os.geteuid() == 0, "Run as root on the Linux test host")
    os.umask(0o077)
    mount = subprocess.check_output(["findmnt", "-rn", "-M", str(DATA), "-o", "UUID"], env=ENV, text=True)
    check(mount.strip() == args.data_uuid, "Unexpected data filesystem")
    memory = dict(line.split(":", 1) for line in Path("/proc/meminfo").read_text().splitlines())
    check(int(memory["MemAvailable"].split()[0]) >= 1024 * 1024, "Need at least 1 GiB MemAvailable before this test")
    check(shutil.disk_usage("/tmp").free >= 1024**3 and shutil.disk_usage(DATA).free >= 256 * 1024**2,
          "Need 1 GiB free on the temporary filesystem and 256 MiB on Docker data")
    image = json.loads(docker("image", "inspect", "grafana/alloy:v1.18.0"))[0]
    digests = [d for d in image.get("RepoDigests", []) if d.startswith("grafana/alloy@sha256:")]
    check(len(digests) == 1, "Need the cached grafana/alloy:v1.18.0 image with one repository digest; no pull performed")
    before = snapshot()
    project = "or-deploy-check-" + uuid.uuid4().hex[:12]
    volume = project + "-data"
    check(not docker("ps", "-aq", "--filter", f"label=com.docker.compose.project={project}").strip(), "Fixture project already exists")
    check(volume not in docker("volume", "ls", "--format", "{{.Name}}").splitlines(), "Fixture volume already exists")
    root = Path(tempfile.mkdtemp(prefix=project + "-", dir="/tmp")).resolve()
    print(f"Disposable project: {project}\nDisposable files: {root}", flush=True)
    install = root / "installation"
    rebuilt = root / "fresh-boot"
    source = root / "source"
    source.mkdir()
    env_file = root / "customer.env"
    secret = root / "dummy-secret.json"
    child_env = fixture_environment(root)
    backend = socket.socket()
    backend.bind(("127.0.0.1", 0))  # Reserve a non-listening loopback destination for dummy telemetry.
    port_reservations = []
    for unused in range(3):
        reservation = socket.socket()
        reservation.bind(("127.0.0.1", 0))
        port_reservations.append(reservation)
    ports = [s.getsockname()[1] for s in port_reservations]
    success = False

    def invoke(action, *, traces=False, create=False, installation=None, expect=0, data_uuid=None,
               error_contains=None, baseline=False, release=None):
        command = ["/bin/bash", str(SOURCE / "deploy.sh")]
        if baseline:
            command = [sys.executable, "-E", "-s", "-B", str(args.python_baseline.resolve(strict=True))]
        command += [action, "--project", project, "--root", str(installation or install),
                    "--data-uuid", data_uuid or args.data_uuid]
        if release:
            command += ["--release", str(release)]
        if action in ("deploy", "plan"):
            command += ["--source", str(source), "--env-file", str(env_file), "--secret-arn", ARN]
            if traces:
                command.append("--traces")
            if create:
                command.append("--create-state")
        print(f"Running {action}" + (" with traces" if traces else ""), flush=True)
        result = subprocess.run(command, env=child_env, text=True, capture_output=True, timeout=420)
        (root / "last-command.log").write_text(result.stdout + result.stderr)
        if result.returncode != expect:
            print(result.stdout + result.stderr, flush=True)
            raise RuntimeError(f"{action}: expected exit {expect}, got {result.returncode}; inspect last-command.log")
        if error_contains:
            check(error_contains in result.stdout + result.stderr, f"{action}: unexpected failure; inspect last-command.log")
        return result.stdout

    def collector(installation=None):
        ids = docker("ps", "-aq", "--filter", f"label=com.docker.compose.project={project}").split()
        check(len(ids) == 1, "Expected one fixture container")
        record = json.loads(docker("inspect", ids[0]))[0]
        labels = record["Config"]["Labels"]
        check(labels.get(LABEL) == project and labels.get(ROOT_LABEL) == str((installation or install) / project)
              and labels.get("com.docker.compose.service") == "alloy", "Fixture ownership mismatch")
        return record

    def identity():
        record = collector()
        return record["Id"], record["State"]["StartedAt"], record["RestartCount"]

    def marker(installation=None):
        record = collector(installation)
        check(docker("exec", record["Id"], "cat", "/var/lib/alloy/data/.deployment-check") == "retained-marker",
              "Fixture state marker was not preserved")

    try:
        contents = {name: (SOURCE / name).read_bytes() for name in
                    ("compose.yaml", "compose.traces.yaml", "config/logs.alloy", "config/host-metrics.alloy", "config/traces.alloy")}
        contents["compose.yaml"] = contents["compose.yaml"].replace(b"      - run\n", b"      - run\n      - --disable-reporting\n", 1)
        contents["image.override.yaml"] = json.dumps({"services": {"alloy": {"image": digests[0]}}}).encode()
        (source / "config").mkdir()
        for name, content in contents.items():
            (source / name).write_bytes(content)
        settings = dict(line.split("=", 1) for line in (SOURCE / "customer.env.example").read_text().splitlines()
                        if line and not line.startswith("#"))
        endpoint = f"https://127.0.0.1:{backend.getsockname()[1]}"
        settings.update(MONITORING_COMPOSE_PROJECT=project, ALLOY_DATA_VOLUME=volume, ALLOY_HTTP_PORT=str(ports[0]),
                        ALLOY_CUSTOMER="deployment-check", ALLOY_ENVIRONMENT="fixture", ALLOY_HOST=project,
                        ALLOY_AWS_ACCOUNT_ID="000000000000", HOST_METRICS_INSTANCE=project,
                        HOST_METRICS_JOB=project + "-node", ALLOY_METRICS_JOB=project + "-alloy",
                        SOURCE_COMPOSE_PROJECT=project + "-no-log-source", SOURCE_COMPOSE_SERVICES_REGEX="no-service",
                        LOKI_URL=endpoint + "/loki/api/v1/push", METRICS_URL=endpoint + "/api/v1/write",
                        LOKI_USERNAME="fixture", METRICS_USERNAME="fixture", TEMPO_OTLP_ENDPOINT=endpoint,
                        OTLP_GRPC_LISTEN_ADDRESS=f"127.0.0.1:{ports[1]}", OTLP_HTTP_LISTEN_ADDRESS=f"127.0.0.1:{ports[2]}")
        env_file.write_text("".join(f"{key}={value}\n" for key, value in settings.items()))
        secret.write_text(json.dumps({"loki_password": "fixture-only-loki", "metrics_password": "fixture-only-metrics"}))
        for reservation in port_reservations:
            reservation.close()
        check(not docker("ps", "-aq", "--filter", f"label=com.docker.compose.project={settings['SOURCE_COMPOSE_PROJECT']}").strip(),
              "Unexpected fixture log source exists")
        invoke("plan", create=True)
        check(not (install / project).exists(), "Plan created installed configuration")
        check(volume not in docker("volume", "ls", "--format", "{{.Name}}").splitlines(), "Plan created state")
        print("PASS plan leaves installed configuration and state absent", flush=True)

        invoke("deploy", create=True, baseline=bool(args.python_baseline))
        first = pointer(install / project, "current")
        original = identity()
        current = collector()
        check(current["Image"] == image["Id"], "Unexpected fixture image")
        check(current["HostConfig"]["Memory"] == 512 * 1024**2, "Unexpected memory limit")
        for name in ("loki_password", "metrics_password"):
            check((first / "credentials" / name).stat().st_mode & 0o777 == 0o600, "Credential file mode mismatch")
        docker("exec", current["Id"], "/bin/sh", "-ec", "printf retained-marker > /var/lib/alloy/data/.deployment-check")
        print("PASS fresh install is healthy with private dummy credentials and writable state", flush=True)

        status = json.loads(invoke("status"))
        check(status["local_health"] == "healthy" and status["container"] == original[0]
              and status["current"] == str(first), "Bash cannot read initial installation")
        check(json.loads(invoke("plan"))["state_volume"] == volume, "Plan selected different state")
        invoke("deploy")
        check(pointer(install / project, "current") == first, "Rerun changed release")
        check(identity() == original, "Unchanged rerun recreated or restarted fixture")
        check(pointer(install / project, "previous") is None, "Rerun changed previous release")
        marker()
        print("PASS unchanged rerun preserves collector identity and state", flush=True)

        docker("stop", "--time", "10", collector()["Id"])
        invoke("deploy")
        check(collector()["Id"] == original[0], "Stopped collector was unnecessarily recreated")
        marker()
        docker("rm", "-f", collector()["Id"])
        invoke("deploy")
        check(collector()["Id"] != original[0], "Missing collector was not recreated")
        marker()
        print("PASS stopped/missing collector is restored with retained state", flush=True)

        secret.write_text(json.dumps({"loki_password": "fixture-only-rotated", "metrics_password": "fixture-only-rotated"}))
        prior = identity()
        invoke("deploy", traces=True)
        check(identity()[0] != prior[0] and pointer(install / project, "previous") == first, "Update did not retain the previous release")
        check((pointer(install / project, "current") / "compose.traces.yaml").exists(), "Trace override not retained")
        # A successful empty OTLP request verifies the disposable HTTP receiver, not central delivery.
        request = urllib.request.Request(f"http://127.0.0.1:{ports[2]}/v1/traces", data=b"", headers={"Content-Type": "application/x-protobuf"})
        deadline = time.monotonic() + 20
        while True:
            try:
                with HTTP.open(request, timeout=2) as response:
                    check(response.status == 200, "Fixture OTLP HTTP receiver did not accept a request")
                break
            except OSError:
                check(time.monotonic() < deadline, "Fixture OTLP HTTP receiver did not become ready")
                time.sleep(0.5)
        marker()
        print("PASS config/credential update enables isolated trace receiver and retains previous release", flush=True)

        invoke("rollback")
        check(pointer(install / project, "current") == first, "Rollback did not select original release")
        check((first / "credentials/loki_password").read_text() == "fixture-only-loki", "Rollback lost original dummy credentials")
        check(not listeners(ports[1]) and not listeners(ports[2]), "Trace listeners remain after rollback")
        marker()
        print("PASS explicit rollback restores old configuration and credentials with the same state", flush=True)

        prior = identity()
        original_config = (source / "config/logs.alloy").read_bytes()
        (source / "config/logs.alloy").write_bytes(original_config + b"\nthis is invalid alloy syntax!\n")
        invoke("deploy", expect=1, error_contains="Alloy validation failed")
        (source / "config/logs.alloy").write_bytes(original_config)
        invoke("plan", expect=1, data_uuid="00000000-0000-0000-0000-000000000000",
               error_contains="Expected writable XFS data filesystem")
        check(identity() == prior and pointer(install / project, "current") == first, "Rejected input changed the running fixture")
        print("PASS invalid Alloy configuration and wrong data UUID leave the collector unchanged", flush=True)

        previous = pointer(install / project, "previous")
        check(previous and previous != first, "Need two successful releases before recovery test")
        fail_health = root / "bin/fail-health"
        fail_health.touch()
        try:
            invoke("deploy", traces=True, expect=1, error_contains="did not become healthy")
        finally:
            fail_health.unlink()
        attempted = json.loads(invoke("status"))
        check(attempted["container"] == collector()["Id"] and attempted["container"] != prior[0] and attempted["current"] == str(first)
              and attempted["previous"] == str(previous), "Failed activation changed successful releases")
        invoke("rollback", release=install / project / "current")
        restored = json.loads(invoke("status"))
        check(restored["local_health"] == "healthy" and restored["image"] == image["Id"]
              and restored["current"] == str(first), "Last successful release was not restored")
        check((first / "credentials/loki_password").read_text() == "fixture-only-loki", "Rollback lost credentials")
        marker()
        print("PASS failed activation recovered with explicit current release", flush=True)

        docker("rm", "-f", collector()["Id"])
        invoke("deploy", installation=rebuilt)
        marker(rebuilt)
        check(pointer(rebuilt / project, "current") is not None, "Fresh host configuration was not rebuilt")
        print("PASS fresh configuration directory reuses retained labeled state without initialization", flush=True)
        success = True
    finally:
        for reservation in port_reservations:
            reservation.close()
        backend.close()
        # Delete only known disposable objects. Never prune or clean by a broad prefix.
        ids = docker("ps", "-aq", "--filter", f"label=com.docker.compose.project={project}").split()
        for identifier in ids:
            record = json.loads(docker("inspect", identifier))[0]
            labels = record["Config"].get("Labels") or {}
            check(labels.get(LABEL) == project and labels.get(ROOT_LABEL) in (str(install / project), str(rebuilt / project)),
                  "Cleanup stopped: unexpected fixture ownership; retain printed project/files")
            if not success:
                logs = subprocess.run(["docker", "logs", "--tail", "80", identifier], env=ENV,
                                      text=True, capture_output=True, timeout=15)
                (root / "collector.log").write_text(logs.stdout + logs.stderr)
            docker("rm", "-f", identifier)
        if volume in docker("volume", "ls", "--format", "{{.Name}}").splitlines():
            info = json.loads(docker("volume", "inspect", volume))[0]
            check(info["Labels"].get(LABEL) == project and info["Driver"] == "local" and not info.get("Options")
                  and info["Mountpoint"] == str(DATA / volume / "_data"), "Cleanup stopped: unexpected state volume")
            docker("volume", "rm", volume)
        if snapshot() != before:
            success = False
            raise RuntimeError("Other container lifecycle changed during test; investigate before proceeding")
        if success:
            shutil.rmtree(root)
            print("PASS disposable resources removed; original container lifecycle unchanged", flush=True)
        else:
            print(f"Disposable containers/volume removed; failure files retained at {root}", flush=True)


if __name__ == "__main__":
    try:
        main()
    except (Exception, KeyboardInterrupt) as error:
        print(f"FAIL {error}", file=sys.stderr)
        sys.exit(1)
