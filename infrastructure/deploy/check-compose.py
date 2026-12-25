#!/usr/bin/env python3
import ipaddress
import json
import sys

PROJECT = "personal-web-hub"
MIB = 1024**2
MEMORY_BUDGET = 6 * 1024**3
SITE_PORTS = {"80", "443"}
TAILNET = [ipaddress.ip_network("100.64.0.0/10"), ipaddress.ip_network("fd7a:115c:a1e0::/48")]

try:
    config = json.load(sys.stdin)
except json.JSONDecodeError:
    sys.exit("no compose configuration to check: docker compose config failed, see its error above")
problems = []

if config.get("name") != PROJECT:
    problems.append(f"project name is {config.get('name')}, expected {PROJECT}")

waited_for = {
    dependency
    for service in config["services"].values()
    for dependency, condition in (service.get("depends_on") or {}).items()
    if condition.get("condition") == "service_completed_successfully"
}

total = 0
for name, service in sorted(config["services"].items()):
    restart = service.get("restart")
    if restart is None:
        problems.append(f"{name} has no restart policy: a long-running service needs one, a one-shot step sets no")
    elif restart == "no" and name not in waited_for:
        problems.append(f"{name} has restart no, but no service waits for it with service_completed_successfully")
    limit = service.get("mem_limit")
    if limit is None:
        problems.append(f"{name} has no memory limit")
    else:
        total += int(limit)
    if service.get("network_mode") == "host":
        problems.append(f"{name} uses the host network")
    for port in service.get("ports", []):
        published = str(port.get("published", ""))
        host_ip = port.get("host_ip", "")
        address = ipaddress.ip_address(host_ip.strip("[]")) if host_ip else None
        if not (address and (address.is_loopback or any(address in net for net in TAILNET))):
            problems.append(
                f"{name} publishes {published} on {host_ip or 'every address'}: bind it to 127.0.0.1 or the Tailscale address"
            )
        if published in SITE_PORTS:
            problems.append(f"{name} publishes {published}, a port of the public sites")

print(f"memory limits: {total / MIB:.1f} MiB of {MEMORY_BUDGET // MIB} MiB")
if total >= MEMORY_BUDGET:
    problems.append(f"memory limits reach {total / MIB:.1f} MiB, the budget is under {MEMORY_BUDGET // MIB} MiB")

for problem in problems:
    print(problem)
sys.exit(1 if problems else 0)
