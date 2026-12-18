#!/usr/bin/env python3
"""Command fixtures for test_deploy.py. Each invocation sees the same disposable host."""
import json
import os
from pathlib import Path
import sys

directory = Path(sys.argv[0]).parent
tool = Path(sys.argv[0]).name
args = sys.argv[1:]
state = json.loads((directory / "state").read_text())
scenario = state["scenario"]
record = state["record"]
project = "alloy-fixture"
label = "org.openremote.monitoring.project"
digest = "grafana/alloy@sha256:" + "a" * 64
volume = "fixture-data"
assert "secret-canary" not in repr((args, os.environ))
assert os.environ["DOCKER_HOST"] == "unix:///var/run/docker.sock"
assert "AWS_PROFILE" not in os.environ and "AWS_ACCESS_KEY_ID" not in os.environ
with (directory / "calls").open("a") as calls:
    print(json.dumps([tool, *args]), file=calls)


def compose():
    if args == ["version"]:
        sys.exit(int(scenario == "standalone" and tool == "docker"))
    root = Path(args[args.index("--project-directory") + 1])
    assert args[args.index("-p") + 1] == project
    assert args[args.index("--env-file") + 1] == str(root / "customer.env")
    env = dict(line.split("=", 1) for line in (root / "customer.env").read_text().splitlines()
               if line and not line.startswith("#"))
    service = {"image": "grafana/alloy:v1.18.0", "network_mode": "host", "environment": env,
               "command": ["run", "--server.http.listen-addr=127.0.0.1:12345"],
               "volumes": [{"source": "/var/run/docker.sock", "target": "/var/run/docker.sock"},
                           {"source": str(root / "config/logs.alloy"), "target": "/etc/alloy/config/logs.alloy"}]}
    for name in ("image.override.yaml", "runtime.override.yaml"):
        if (root / name).exists():
            assert str(root / name) in args
            service.update(json.loads((root / name).read_text())["services"]["alloy"])
    if args[-3:] == ["config", "--format", "json"]:
        return {"services": {"alloy": service},
                "volumes": {"alloy-data": {"external": scenario != "internal", "name": volume}}}
    assert args[-7:] == ["up", "-d", "--no-deps", "--no-build", "--pull", "never", "alloy"]
    if not record or record["release"] != str(root):
        state["starts"] += 1
        state["record"] = {"Id": str(state["starts"]), "Image": digest, "release": str(root),
                           "Config": {"Cmd": service["command"],
                                      "Labels": {**service["labels"], "com.docker.compose.service": "alloy"}},
                           "Mounts": [{"Name": volume, "Destination": "/var/lib/alloy/data"}]}
    state["record"]["State"] = {"Running": True, "Pid": 999, "Status": "running"}


def docker():
    if args[0] == "info":
        return "/var/lib/docker"
    if args[0] == "ps":
        assert "label=com.docker.compose.project=" + project in args
        return record["Id"] if record else ""
    if args[0] == "inspect":
        return [record]
    if args[:2] == ["volume", "ls"]:
        return volume if state["volume"] else ""
    if args[:2] == ["volume", "inspect"]:
        assert args[2] == volume
        return [state["volume"]]
    if args[:2] == ["volume", "create"]:
        assert not state["volume"] and args[-1] == volume and f"{label}={project}" in args
        state["volume"] = {"Labels": {label: project}, "Driver": "local", "Options": None,
                           "Mountpoint": f"/var/lib/docker/volumes/{volume}/_data"}
        return volume
    if args[0] == "pull":
        return ""
    if args[:2] == ["image", "inspect"]:
        return [{"RepoDigests": [digest]}]
    if args[0] == "run":
        assert args[args.index("--pull") + 1] == "never"
        assert "--network" in args and "/var/run/docker.sock" not in " ".join(args)
        if "validate" in args:
            assert "SOURCE_COMPOSE_SERVICES_REGEX=(manager|proxy|postgresql|keycloak)" in args
            assert any("dst=/etc/alloy/config/logs.alloy" in arg for arg in args)
            if scenario == "invalid":
                sys.exit("secret-canary")
        elif "chmod" in args[-1]:
            assert not state["marker"]
            state["marker"] = "retained-marker"
        else:
            assert state["marker"] == "retained-marker"
        return ""
    raise AssertionError(args)


def run():
    if tool == "docker-compose" or (tool == "docker" and args[0] == "compose"):
        if tool == "docker":
            args.pop(0)
        return compose()
    if tool == "docker":
        return docker()
    if tool == "ss":
        if scenario == "foreign":
            return "LISTEN [::]:12345 users:((other,pid=1999,fd=8))"
        if record and record["State"]["Running"]:
            return "LISTEN 127.0.0.1:12345 users:((alloy,pid=999,fd=9))"
        return ""
    if tool == "ip":
        return [{"addr_info": [{"local": args[-1]}]}] if scenario != "unassigned" else []
    if tool == "curl":
        return "503" if scenario == "unhealthy" else "200"
    if tool == "df":
        return "Avail\n 123456"
    if tool == "findmnt":
        if scenario == "timeout":
            sys.exit(124)
        if args[0] == "-rn":
            return "data" if scenario == "boot" else "boot"
        return {"filesystems": [{"target": "/var/lib/docker/volumes", "uuid": "data",
                                 "fstype": "ext4" if scenario == "filesystem" else "xfs",
                                 "options": "ro" if scenario == "readonly" else "rw,relatime"}]}
    if tool == "aws":
        if "get-caller-identity" in args:
            return {"Account": "wrong" if scenario == "identity" else "123456789012",
                    "Arn": "arn:aws:sts::123456789012:assumed-role/fixture/instance"}
        assert "get-secret-value" in args and args[-1] == "AWSCURRENT"
        if scenario == "malformed":
            return "secret-canary"
        return {"ARN": "wrong" if scenario == "secret" else args[args.index("--secret-id") + 1],
                "VersionStages": [] if scenario == "stage" else ["AWSCURRENT"],
                "SecretString": json.dumps(state["passwords"])}
    raise AssertionError(tool)


result = run()
(directory / "state").write_text(json.dumps(state))
if result is not None:
    print(result if isinstance(result, str) else json.dumps(result))
