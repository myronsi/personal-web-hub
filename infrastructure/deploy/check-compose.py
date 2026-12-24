#!/usr/bin/env python3
import json
import sys

PROJECT = "personal-web-hub"
MEMORY_BUDGET_MIB = 6 * 1024
EVERY_ADDRESS = {"", "0.0.0.0", "::"}
SITE_PORTS = {"80", "443"}

config = json.load(sys.stdin)
problems = []

if config.get("name") != PROJECT:
    problems.append(f"project name is {config.get('name')}, expected {PROJECT}")

total_mib = 0
for name, service in sorted(config["services"].items()):
    limit = service.get("mem_limit")
    if limit is None:
        problems.append(f"{name} has no memory limit")
    else:
        total_mib += int(limit) // (1024 * 1024)
    for port in service.get("ports", []):
        published = str(port.get("published", ""))
        host_ip = port.get("host_ip", "")
        if host_ip in EVERY_ADDRESS:
            problems.append(
                f"{name} publishes {published} on {host_ip or 'every address'}: bind it to 127.0.0.1 or the Tailscale address"
            )
        if published in SITE_PORTS:
            problems.append(f"{name} publishes {published}, a port of the public sites")

print(f"memory limits: {total_mib} MiB of {MEMORY_BUDGET_MIB} MiB")
if total_mib >= MEMORY_BUDGET_MIB:
    problems.append(f"memory limits reach {total_mib} MiB, the budget is under {MEMORY_BUDGET_MIB} MiB")

for problem in problems:
    print(problem)
sys.exit(1 if problems else 0)
