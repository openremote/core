# Security Policy

## Supported Versions

To receive fixes for security vulnerabilities it is required to always upgrade to the latest version of OpenRemote.

Fixes will only be released for previous releases under special circumstances.

## Reporting a Vulnerability

You can report a security vulnerability either through email, or as a GitHub security advisory. If you are uncertain what you have
discovered is a vulnerability or you believe it is a critical issue please report using email (or both).

### Report One Vulnerability At A Time

Please report each vulnerability separately, even when you found them together and even when they share a theme. If several of them chain into a larger attack, describe the chain in a comment on each report and link them to one another.

GitHub will not issue a CVE for an advisory that covers more than one independently fixable vulnerability. This follows the CVE CNA rules, specifically [4.1 vulnerability determination](https://www.cve.org/ResourcesSupport/AllResources/CNARules#section_4-1_Vulnerability_Determination) and [4.2 CVE ID assignment](https://www.cve.org/ResourcesSupport/AllResources/CNARules#section_4-2_CVE_ID_Assignment) (4.2.6 and 4.2.11). A report that bundles several has to be split before any of it can be published, which delays the fix and your credit for all of them.

The rule of thumb is whether one change would fix everything you are describing. If two findings need two separate fixes, they are two reports.

### Behavior That Is Intended

Some features exist to let OpenRemote reach other systems, to allow limited anonymous access for public apps/dashboards, or to give trusted users access across the whole manager. Reports that only show these features doing what they are for are closed without an advisory.

#### Outbound connections to user-defined addresses

Integrations connect to whatever address they are configured with, internal addresses included. This covers webhook actions in rules, the HTTP agent and every other agent protocol that opens a connection (MQTT, WebSocket, TCP, UDP, SNMP, Modbus TCP, KNX, mail and others). Reaching devices and services on private networks is the reason these features exist, so we do not restrict destinations in the application.

Creating these needs `write:rules` or `write:assets`, and we treat holding those roles as permission to define integrations for the realm. Restricting where the manager can connect is the job of the deployment: run it in its own network segment and apply egress rules, for example blocking cloud metadata addresses such as `169.254.169.254`.

#### Notification delivery and acknowledgement

The HTTP API endpoints that mark a notification as delivered or acknowledged accept anonymous requests, so that anonymous consoles can report back. An anonymous request is only accepted for a notification sent to a publicly readable asset, and it must supply that notification's ID and its target ID.

Authenticated callers are limited to notifications sent to themselves or to assets in their realm, and restricted users to assets linked to them.

#### Groovy rules

Groovy rules are not sandboxed. They run with the manager's privileges and can access the file system, the network and the host process. Creating or modifying them is therefore restricted to superusers, regardless of the `write:rules` role, and a superuser is trusted with the whole manager. Deployments that do not need Groovy rules can disable their execution with `OR_RULES_GROOVY_EXECUTION_ENABLED=false`.

#### System logs

The `read:logs` role grants access to the manager-wide system log, including entries relating to other realms. It is not restricted to the user's realm, so only grant it to users trusted across the whole manager.

Reports showing any of the following are still in scope:

- Reaching one of these features without the role it requires, or from another realm.
- A response, credential or secret becoming readable by someone who could not read it otherwise.
- Bypassing a destination restriction that an operator has configured.
- Changing the delivery or acknowledgement state of a notification you could not otherwise act on, including as an authenticated user in the same realm, for example another user's notification or, as a restricted user, one sent to an asset not linked to you.
- Creating or modifying a Groovy ruleset without being a superuser.

### What To Include

- The version, release tag or commit hash you tested against. A floating tag such as `develop` does not identify a build, so we cannot tell what you were running.
- Steps to reproduce, and what you observed that shows the issue is real rather than theoretical.
- Confirmation that you reproduced the issue yourself, and whether AI tools were used to find it or write the report.
- Ideally, a test that fails because of the issue, written as described in the [Tests section of AGENTS.md](AGENTS.md#tests) and attached as a `git format-patch` file.
- The affected endpoint, class or file.
- What an attacker can achieve, and what the attack requires, such as a role, a setting or another user's action.
- The full CVSS vector rather than only a number, so the score can be checked. We prefer 4.0 over 3.1.
- A suggested fix, if you have one.

State each fact once, where it fits best, and refer back to it from the rest of the report, so a correction only has to be made once.

Leave out what only applies to your own test setup, such as cleanup steps, generated IDs and hostnames.

### Where To Send It

To report through email send an email to security@openremote.io

To report through GitHub go to [https://github.com/openremote/core/security/advisories/new](https://github.com/openremote/core/security/advisories/new)

If you have a patch for the issue please use `git format-patch` and attach to the email or issue. Please do not open a
pull request on GitHub as that may disclose sensitive details around the vulnerability.

### What Happens Next

| Step | Target |
|---|---|
| Acknowledgement | Within one working day |
| Triage outcome | Within 10 working days |
| Fix available (Critical) | 10 working days from acceptance |
| Fix available (High / Medium) | 30 working days from acceptance |
| Fix available (Low) | 60 working days from acceptance |
| Publication | When the fix is released, or at the end of the embargo, whichever comes first |

The embargo ends 90 days after we accept the report, unless we agree a later date with you. If we ask for an extension and you do not respond, the original date stands. If a vulnerability is actively exploited or becomes public before a fix is released, we may publish the advisory early with mitigations.

All communication happens in comments on the advisory, or by email if you reported by email. You are credited in the published advisory unless you ask not to be.

Your report is reviewed and you are told the outcome, whatever it is.

We reproduce the issue before writing a fix. If we cannot, we will come back to you rather than close it silently.

We agree the severity within the team and re-evaluate the vector you supplied. If we arrive at a different score from the one you assigned, we will provide a clear rationale for the change.

If your report turns out to describe the same vulnerability as another one, the reports are merged and everyone who found it is credited on the advisory that is published.

If a fix is planned, the advisory is published once a release containing it is publicly available. If we do not intend to fix the vulnerability, the advisory is published anyway, with the mitigations documented.

If you would like to write the fix yourself, say so on the advisory and we will add you as a collaborator on its temporary private fork. Your fix must include a test that fails without it, and must not mention the vulnerability anywhere in the code, including GHSA or CVE IDs. We review it in comments on the advisory, not on the fork's commits, because the fork is deleted when the advisory is published.

The process behind all of this is documented in section 6 of the OpenRemote handbook, [Vulnerability Management and Coordinated Disclosure](https://handbook.openremote.io/docs/vulnerability-management-and-coordinated-disclosure).
