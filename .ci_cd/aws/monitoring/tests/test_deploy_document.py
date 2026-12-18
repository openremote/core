#!/usr/bin/env python3
"""Exercise the actual rendered Bash document with local bundles and fake AWS/host commands."""
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
import unittest

import yaml
from test_preflight import CloudFormationLoader

TEMPLATE = Path(__file__).resolve().parents[1] / "cloudformation-monitoring-deploy.yml"
VALUES = {"AWS::Partition": "aws", "AWS::Region": "eu-west-1", "AWS::AccountId": "123456789012",
          "EnvironmentName": "staging", "MonitoringRoleName": "monitoring-staging",
          "EC2RoleName": "ec2-access-eu-west-1", "InstanceId": "i-0123456789abcdef0",
          "ProjectName": "alloy-customer-staging", "ExpectedDataVolumeUUID": "11111111-1111-1111-1111-111111111111",
          "MonitoringSecretArn": "arn:aws:secretsmanager:eu-west-1:123456789012:secret:monitoring-fixture-abcdef"}


def load():
    template = yaml.load(TEMPLATE.read_text(), Loader=CloudFormationLoader)
    document = template["Resources"]["MonitoringDeploy"]["Properties"]["Content"]
    shell = document["mainSteps"][0]["inputs"]["runCommand"][0]["Fn::Sub"]
    for key, value in VALUES.items():
        shell = shell.replace("${" + key + "}", value)
    assert "${" not in shell and "{{" not in shell
    subprocess.run(["/bin/sh", "-n"], input=shell, text=True, check=True)
    return template, document, shell


SOURCE = TEMPLATE.parents[2] / "monitoring"
FILES = ["deploy.sh", "compose.yaml", "compose.traces.yaml", "customer.env",
         "config/logs.alloy", "config/host-metrics.alloy", "config/traces.alloy"]

AWS = r"""import json, os, sys
from pathlib import Path
root = Path(__file__).parent
args = sys.argv[1:]
assert "AWS_ACCESS_KEY_ID" not in os.environ and "AWS_PROFILE" not in os.environ
assert os.environ["AWS_CONFIG_FILE"] == os.environ["AWS_SHARED_CREDENTIALS_FILE"] == "/dev/null"
assert args[:4] == ["--region","eu-west-1","--output","json"]
scenario = (root / "scenario").read_text()
if "get-caller-identity" in args:
    print(json.dumps({"Arn":"wrong" if scenario=="identity" else
        "arn:aws:sts::123456789012:assumed-role/ec2-access-eu-west-1/i-0123456789abcdef0"}))
else:
    for key, value in {"--expected-bucket-owner":"123456789012", "--version-id":"v1.+/=",
                       "--bucket":"openremote-monitoring-123456789012-eu-west-1",
                       "--key":"staging/releases/review-123-1/bundle.tar.gz", "--range":"bytes=0-8388608"}.items():
        assert args[args.index(key)+1] == value
    path = Path(args[-1])
    assert path.parent.stat().st_mode & 0o777 == 0o700
    (root / "work").write_text(str(path.parent))
    path.write_bytes(b"corrupt" if scenario=="checksum" else (root / "payload").read_bytes())
    if scenario=="download":
        sys.exit("PRIVATE ERROR")
    print(json.dumps({"VersionId":"wrong" if scenario=="version" else "v1.+/="}))
"""

TIMEOUT = r"""#!/bin/sh
set -eu
root=$(dirname "$0")
echo "$3" >> "$root/calls"
if [ "$3" = 90 ]; then
    shift 3
    exec "$@"
fi
test "$3" = 900 && test "$4" = /bin/bash
shift 4
printf '%s\n' "$@" > "$root/args"
cp -R "$(dirname "$1")" "$root/extracted"
case $(cat "$root/scenario") in
    timeout) exit 124 ;;
    child) exit 1 ;;
esac
"""


class DeploymentDocumentTest(unittest.TestCase):
    def setUp(self):
        self.template, self.document, self.shell = load()

    def bundle(self, files=FILES, *, kind=tarfile.REGTYPE, sizes=None):
        output = io.BytesIO()
        with tarfile.open(fileobj=output, mode="w:gz", format=tarfile.USTAR_FORMAT) as archive:
            for name in files:
                member = tarfile.TarInfo(name)
                member.mode = 0o777
                if name == "deploy.sh":
                    member.type = kind
                if member.islnk() or member.issym():
                    member.linkname = "compose.yaml"
                if member.isfile():
                    member.size = (sizes or {}).get(name, 7)
                archive.addfile(member, io.BytesIO(b"x" * member.size))
        return output.getvalue()

    def exercise(self, payload=None, *, action="plan", options=None, scenario="", success=False):
        if payload is None:
            payload = self.bundle()
        settings = dict(SSM_Action=action, SSM_ReleaseId="review-123-1", SSM_VersionId="v1.+/=",
                        SSM_SHA256=hashlib.sha256(payload).hexdigest(), SSM_CreateState="false",
                        SSM_EnableTraces="false", AWS_ACCESS_KEY_ID="must-not-inherit", AWS_PROFILE="ignored")
        settings.update(options or {})
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "payload").write_bytes(payload)
            (root / "scenario").write_text(scenario)
            (root / "calls").touch()
            for name, body in (("aws", "#!" + sys.executable + "\n" + AWS), ("timeout", TIMEOUT)):
                (root / name).write_text(body)
                (root / name).chmod(0o700)
            # Replace only the fixed command search path in the rendered document.
            shell = self.shell.replace("PATH=/usr/local/bin:", f"PATH={root}:")
            self.assertNotEqual(shell, self.shell)
            result = subprocess.run(["/bin/sh"], input=shell, env=settings, text=True,
                                    capture_output=True, timeout=30)
            self.assertNotIn("PRIVATE ERROR", result.stdout + result.stderr)
            self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
            self.assertEqual("PASS host action completed; temporary bundle removed" in result.stdout, success)
            if (root / "work").exists():
                self.assertFalse(Path((root / "work").read_text()).exists())
            calls = (root / "calls").read_text().splitlines()
            self.assertEqual(calls.count("900"), int(success or scenario in ("child", "timeout")))
            if success:
                args = (root / "args").read_text().splitlines()
                source = Path(args[args.index("--source") + 1])
                expected = [str(source / "deploy.sh"), action, "--project", VALUES["ProjectName"],
                            "--root", "/opt/openremote/monitoring", "--source", str(source),
                            "--env-file", str(source / "customer.env"), "--data-uuid", VALUES["ExpectedDataVolumeUUID"]]
                if action == "deploy":
                    expected += ["--secret-arn", VALUES["MonitoringSecretArn"]]
                if settings["SSM_CreateState"] == "true":
                    expected.append("--create-state")
                if settings["SSM_EnableTraces"] == "true":
                    expected.append("--traces")
                self.assertEqual(args, expected)
                with tarfile.open(fileobj=io.BytesIO(payload), mode="r:gz") as archive:
                    for member in archive:
                        path = root / "extracted" / member.name
                        self.assertEqual(path.read_bytes(), archive.extractfile(member).read())
                        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            return calls

    def test_document_contract(self):
        resources = self.template["Resources"]
        self.assertEqual(sorted(r["Type"] for r in resources.values()), ["AWS::IAM::RolePolicy", "AWS::SSM::Document"])
        self.assertEqual(self.document["parameters"]["Action"]["default"], "plan")
        for parameter in self.document["parameters"].values():
            self.assertEqual(parameter["interpolationType"], "ENV_VAR")
            for repeat in re.findall(r"\{(\d+(?:,\d*)?)\}", parameter.get("allowedPattern", "")):
                self.assertTrue(all(int(n) <= 1000 for n in repeat.split(",") if n))
        policy = resources["MonitoringDeployAccess"]["Properties"]["PolicyDocument"]["Statement"]
        self.assertEqual(len(policy), 2)
        self.assertEqual(policy[0]["Action"], "ssm:SendCommand")
        self.assertEqual(policy[0]["Resource"], [
            {"Fn::Sub": "arn:${AWS::Partition}:ssm:${AWS::Region}:${AWS::AccountId}:document/${MonitoringDeploy}"},
            {"Fn::Sub": "arn:${AWS::Partition}:ec2:${AWS::Region}:${AWS::AccountId}:instance/${InstanceId}"}])
        self.assertEqual(policy[1]["Action"], "ssm:GetCommandInvocation")
        self.assertEqual(policy[1]["Condition"]["StringEquals"]["aws:RequestedRegion"], {"Ref": "AWS::Region"})

    def test_workflow_round_trip(self):
        workflow = yaml.safe_load((SOURCE.parents[1] / ".github/workflows/monitoring-deploy.yml").read_text())
        script = next(step["run"] for step in workflow["jobs"]["monitoring"]["steps"] if step.get("id") == "bundle")
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "core").symlink_to(SOURCE.parents[1])
            (root / "project").mkdir()
            (root / "project/customer.env").write_bytes(b"exact bytes \x00\xff\n\n")
            for name, body in (("git", "echo revision"), ("docker", 'test "$1" = compose')):
                (root / name).write_text("#!/bin/sh\n" + body)
                (root / name).chmod(0o700)
            env = dict(PATH=f"{root}:/usr/bin:/bin", GITHUB_SHA="revision", CORE_REVISION="revision",
                       RUNNER_TEMP=temporary, GITHUB_RUN_ID="1", GITHUB_RUN_ATTEMPT="1", ENABLE_TRACES="true",
                       COMPOSE_PROJECT="fixture", CONFIGURATION_FILE="customer.env",
                       GITHUB_OUTPUT=str(root / "output"), GITHUB_STEP_SUMMARY=str(root / "summary"))
            subprocess.run(["/bin/bash"], input=script, cwd=root, env=env, text=True, check=True)
            bundle = (root / "monitoring-1-1/bundle.tar.gz").read_bytes()
            self.assertIn(hashlib.sha256(bundle).hexdigest(), (root / "output").read_text())
            self.exercise(bundle, success=True)

    def test_explicit_deploy_with_optional_digest(self):
        self.exercise(self.bundle(FILES + ["image.override.yaml"]), action="deploy", success=True,
                      options={"SSM_CreateState": "true", "SSM_EnableTraces": "true"})

    def test_invalid_request_stops_before_aws(self):
        for field, value in (("SSM_ReleaseId", "../escape"), ("SSM_Action", "$(id)"), ("SSM_VersionId", "null"),
                             ("SSM_VersionId", "a" * 1025), ("SSM_SHA256", "bad"), ("SSM_CreateState", "")):
            with self.subTest(field=field):
                self.assertEqual(self.exercise(options={field: value}), [])

    def test_transfer_and_child_failures(self):
        for scenario in ("identity", "download", "version", "checksum", "child", "timeout"):
            with self.subTest(scenario=scenario):
                self.exercise(action="deploy", scenario=scenario)

    def test_reject_unexpected_members(self):
        for files in (FILES[:-1], FILES + ["deploy.sh"], FILES + ["credentials/loki_password"],
                      FILES + ["../escape"], ["/deploy.sh", *FILES[1:]], ["deploy.py", *FILES[1:]],
                      ["deploy.sh\ncompose.yaml", *FILES[2:]]):
            with self.subTest(files=files):
                self.exercise(self.bundle(files))

    def test_reject_non_regular_files(self):
        for kind in (tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.FIFOTYPE, tarfile.DIRTYPE, tarfile.CHRTYPE):
            with self.subTest(kind=kind):
                self.exercise(self.bundle(kind=kind))
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for name in FILES:
                path = root / name
                path.parent.mkdir(exist_ok=True)
                path.touch()
            with (root / "deploy.sh").open("wb") as file:
                file.truncate(65536)
            sparse = subprocess.check_output(["tar", "--sparse", "-czf", "-", "-C", temporary, *FILES])
            self.exercise(sparse)

    def test_reject_malformed_or_oversized_archives(self):
        bundle = self.bundle()
        for data in (b"", b"\x1f\x8b", bundle[:-8], gzip.compress(b"not tar"), b"x" * 8388609,
                     gzip.compress(b"\0" * 5242881), self.bundle(sizes={"deploy.sh": 1048577}),
                     self.bundle(sizes=dict.fromkeys(FILES[:4], 1048576))):
            self.exercise(data)
        self.exercise(self.bundle(sizes={"deploy.sh": 1048576}), success=True)


if __name__ == "__main__":
    unittest.main()
