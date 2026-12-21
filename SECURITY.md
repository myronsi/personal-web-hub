# Security policy

Personal Web Hub holds very personal data, so security reports are welcome.

## Reporting a vulnerability

Please report vulnerabilities **privately** through GitHub:
**Security → Report a vulnerability** on this repository (GitHub private vulnerability
reporting). Do not open a public issue, pull request or discussion for a vulnerability.

Include what you can: the affected component (service, package, infrastructure file),
steps to reproduce, the impact you expect, and a suggested fix if you have one. Use only
synthetic data in reports; never send real personal data, tokens or keys.

You can expect an acknowledgement within 7 days. Fixes land on `main`; there are no
maintained release branches.

## Scope

In scope: code and configuration in this repository — services, `packages/*`,
`infrastructure/*`, CI workflows and the client apps.

Out of scope: third-party dependencies themselves (report upstream; we will update),
findings that require an already compromised host or Tailscale account, and
denial-of-service by volume.

## Handling secrets

Secrets are never committed: `.env` is ignored, only `.env.example` with empty values is in
the repository, gitleaks runs in CI and as an optional pre-commit hook, and GitHub secret
scanning with push protection is enabled on the repository.
