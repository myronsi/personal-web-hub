#!/usr/bin/env python3
import ipaddress
import json
import re
import sys

PROJECT = "personal-web-hub"
MIB = 1024**2
MEMORY_BUDGET = 6 * 1024**3
SITE_PORTS = {"80", "443"}
OWNER_CONNECTION = re.compile(r"://own_[a-z][a-z0-9_]*[:@/]")
TAILNET = [ipaddress.ip_network("100.64.0.0/10"), ipaddress.ip_network("fd7a:115c:a1e0::/48")]

try:
    config = json.load(sys.stdin)
except json.JSONDecodeError:
    sys.exit("no compose configuration to check: docker compose config failed, see its error above")
problems = []

if config.get("name") != PROJECT:
    problems.append(f"project name is {config.get('name')}, expected {PROJECT}")

total = 0
for name, service in sorted(config["services"].items()):
    limit = service.get("mem_limit")
    if limit is None:
        problems.append(f"{name} has no memory limit")
    else:
        total += int(limit)
    if not name.endswith("-migrate"):
        for variable, value in sorted((service.get("environment") or {}).items()):
            if value and OWNER_CONNECTION.search(value):
                problems.append(f"{name} has the connection of an owner role in {variable}: only a -migrate step may use one")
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
