#!/usr/bin/env python3
"""Run the real Bash CLI in a disposable Linux container with fake host commands."""
import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parents[1]
SECRET = "arn:aws:secretsmanager:eu-west-1:123456789012:secret:test"
PROJECT = "alloy-fixture"


class DeploymentTest(unittest.TestCase):
    def setUp(self):
        if sys.platform != "linux" or os.geteuid() or Path("/var/run/docker.sock").exists() or shutil.which("aws"):
            self.fail("Use an isolated Linux test container as root without Docker socket or AWS CLI")
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name)
        self.root = self.directory / "installation" / PROJECT
        self.env = self.directory / "customer.env"
        shutil.copyfile(SOURCE / "customer.env.example", self.env)
        self.state = {"scenario": "", "record": None, "volume": None, "starts": 0, "marker": None,
                      "passwords": {"loki_password": "secret-canary $'\"\\ ☃\n\n", "metrics_password": "other"}}
        self.calls = self.directory / "calls"
        stub = self.directory / "stub"
        shutil.copyfile(SOURCE / "tests/fake_host.py", stub)
        stub.chmod(0o700)
        for tool in ("docker", "docker-compose", "ss", "ip", "curl", "df", "findmnt", "aws"):
            (self.directory / tool).symlink_to(stub)

    def invoke(self, action="deploy", *options, error=None, scenario="", uuid="data", secret=SECRET):
        self.state["scenario"] = scenario
        state_file = self.directory / "state"
        state_file.write_text(json.dumps(self.state))
        self.calls.write_text("")
        args = ["/bin/bash", str(SOURCE / "deploy.sh"), action, "--project", PROJECT, "--root", str(self.root.parent)]
        if action != "status":
            args += ["--data-uuid", uuid]
        if action in ("plan", "deploy"):
            args += ["--env-file", str(self.env)]
        if action == "deploy":
            args += ["--secret-arn", secret]
        env = dict(PATH=f"{self.directory}:/usr/bin:/bin", HOME=str(self.directory),
                   AWS_ACCESS_KEY_ID="ignored", AWS_PROFILE="ignored", DOCKER_HOST="ignored")
        result = subprocess.run(args + list(options), text=True, capture_output=True, env=env, timeout=135)
        self.state = json.loads(state_file.read_text())
        self.assertNotIn("secret-canary", result.stdout + result.stderr + self.calls.read_text())
        self.assertEqual(result.returncode == 0, error is None, result.stderr + result.stdout)
        if error is not None:
            self.assertIn(error, result.stderr)
        return result.stdout

    def install(self):
        self.invoke("deploy", "--create-state")
        return (self.root / "current").resolve(strict=True)

    def test_plan_and_status_without_installation(self):
        self.invoke("plan", error="Expected state volume")
        plan = json.loads(self.invoke("plan", "--create-state", scenario="standalone"))
        self.assertTrue(plan["create_state"])
        self.assertEqual(plan["root_free_bytes"], 123456)
        for call in self.calls.read_text().splitlines():
            command = json.loads(call)
            self.assertNotIn(command[:2], [["docker", "pull"], ["docker", "run"]])
            self.assertNotEqual(command[:3], ["docker", "volume", "create"])
            self.assertNotEqual(command[0], "aws")
        self.assertEqual(json.loads(self.invoke("status"))["state"], "missing")
        self.assertFalse(self.root.exists())
        self.assertIsNone(self.state["volume"])

    def test_install_rerun_recovery_rotation_and_cached_rollback(self):
        first = self.install()
        for key, value in self.state["passwords"].items():
            path = first / "credentials" / key
            self.assertEqual(path.read_bytes(), value.encode())
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        # Match the Python release serialization even when whitespace changes.
        override = first / "image.override.yaml"
        override.write_text(json.dumps(json.loads(override.read_text()), indent=2) + "\n")
        self.invoke()
        self.assertFalse((self.root / "previous").exists())
        self.state["record"]["State"]["Running"] = False
        self.invoke()
        self.assertEqual(self.state["starts"], 1)
        self.assertEqual(json.loads(self.invoke("status"))["local_health"], "healthy")
        self.assertEqual(json.loads(self.invoke("status", scenario="foreign"))["local_health"], "not_ready")
        self.state["passwords"]["metrics_password"] = "rotated"
        self.invoke()
        second = (self.root / "current").resolve()
        self.assertNotEqual(first, second)
        self.assertEqual((self.root / "previous").resolve(), first)
        self.invoke("rollback")
        self.assertNotIn('"pull"', self.calls.read_text())
        self.assertNotIn('"aws"', self.calls.read_text())
        self.assertEqual((self.root / "current").resolve(), first)
        self.assertEqual((self.root / "previous").resolve(), second)
        self.assertEqual(self.state["marker"], "retained-marker")

    def test_rebuild_and_missing_expected_volume(self):
        self.install()
        self.state["record"] = None
        self.invoke()
        self.state["record"] = None
        self.root = self.directory / "rebuilt" / PROJECT
        self.invoke()
        self.assertEqual(self.state["starts"], 3)
        self.assertNotIn('"create"', self.calls.read_text())
        self.state.update(record=None, volume=None)
        self.invoke("deploy", "--create-state", error="Expected state volume")
        self.assertIsNone(self.state["volume"])

    def test_failed_health_and_explicit_recovery(self):
        first = self.install()
        self.state["passwords"]["metrics_password"] = "changed"
        self.invoke()
        current = (self.root / "current").resolve()
        self.state["passwords"]["metrics_password"] = "changed again"
        self.invoke(scenario="unhealthy", error="did not become healthy")
        self.assertEqual((self.root / "current").resolve(), current)
        self.assertEqual((self.root / "previous").resolve(), first)
        self.assertNotEqual(self.state["record"]["release"], str(current))
        self.invoke("rollback", "--release", str(self.root / "current"))
        self.assertEqual(self.state["record"]["release"], str(current))

    def test_validation_and_ownership_before_replacement(self):
        first = self.install()
        self.state["passwords"]["metrics_password"] = "changed"
        self.invoke(scenario="invalid", error="Alloy validation failed")
        self.assertEqual((self.root / "current").resolve(), first)
        self.assertEqual(self.state["starts"], 1)
        self.state["record"]["Config"]["Labels"] = {}
        self.invoke(error="Unmanaged project")
        self.state["record"] = None
        self.state["volume"]["Labels"] = {}
        self.invoke(error="ownership mismatch")

    def test_lock_and_release_path(self):
        self.install()
        with (self.root / "deploy.lock").open() as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.invoke(error="deployment lock")
            self.assertEqual(self.calls.read_text(), "")
        self.invoke("rollback", "--release", str(self.directory), error="outside this installation")

    def test_rejections_before_any_state_creation(self):
        for scenario, error in (("filesystem", "XFS"), ("readonly", "XFS"), ("boot", "boot"),
                                ("timeout", "mount"), ("foreign", "another process"), ("internal", "external"),
                                ("identity", "instance credentials"), ("stage", "passwords"),
                                ("secret", "passwords"), ("malformed", "passwords")):
            with self.subTest(scenario=scenario):
                self.invoke("deploy", "--create-state", scenario=scenario, error=error)
                self.assertIsNone(self.state["volume"])
        self.invoke("plan", "--create-state", uuid="wrong", error="XFS")
        self.invoke("deploy", "--create-state", secret=SECRET.replace("123456789012", "999999999999"), error="ARN")
        self.state["passwords"]["metrics_password"] = " \t"
        self.invoke("deploy", "--create-state", error="passwords")
        self.invoke("plan", "--project", "../other", error="Invalid independent")

    def test_log_selection_and_urls(self):
        original = self.env.read_text()
        for value in ("SOURCE_COMPOSE_PROJECT=alloy-.*", "LOKI_URL=http://backend",
                      "METRICS_URL=https://name:password@backend"):
            self.env.write_text(original + "\n" + value + "\n")
            self.invoke("plan", "--create-state", error="Invalid Alloy service")

    def test_trace_addresses(self):
        original = self.env.read_text()
        for address, scenario, error in (("0.0.0.0:4317", "", "private"), ("8.8.8.8:4317", "", "private"),
                                         ("10.0.1.1:4317", "unassigned", "assigned"),
                                         ("10.0.1.1:12345", "", "duplicate"),
                                         ("[::1]:4317", "", None), ("10.0.1.1:4317", "", None)):
            with self.subTest(address=address):
                self.env.write_text(original + f"\nOTLP_GRPC_LISTEN_ADDRESS={address}\n")
                self.invoke("plan", "--create-state", "--traces", scenario=scenario, error=error)


if __name__ == "__main__":
    unittest.main()
