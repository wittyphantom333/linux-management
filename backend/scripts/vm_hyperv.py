#!/usr/bin/env python3
"""Collect Hyper-V VMs from a remote host over WinRM and print JSON.
Env: HYPERV_HOST, HYPERV_USER, HYPERV_PASS, HYPERV_TRANSPORT(ntlm|basic)
Output: JSON list on stdout; errors to stderr + non-zero exit.
"""
import os, sys, json

def main():
    host = os.environ.get("HYPERV_HOST", "")
    user = os.environ.get("HYPERV_USER", "")
    pw   = os.environ.get("HYPERV_PASS", "")
    transport = os.environ.get("HYPERV_TRANSPORT", "ntlm")
    if not (host and user and pw):
        print("missing HYPERV_* env", file=sys.stderr); return 2
    try:
        import winrm
    except Exception as e:
        print(f"pywinrm not available: {e}", file=sys.stderr); return 3

    ps = r"""
$ErrorActionPreference='Stop'
Get-VM | ForEach-Object {
  [pscustomobject]@{
    Name=$_.Name; Id=$_.Id.ToString(); State=$_.State.ToString();
    Gen=$_.Generation; vCPU=$_.ProcessorCount;
    MemMB=[int]($_.MemoryStartup/1MB);
    IP=(($_.NetworkAdapters | ForEach-Object { $_.IPAddresses }) | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' } | Select-Object -First 1)
  }
} | ConvertTo-Json -Depth 3
"""
    s = winrm.Session(f"http://{host}:5985/wsman", auth=(user, pw), transport=transport)
    r = s.run_ps(ps)
    if r.status_code != 0:
        print(r.std_err.decode(errors="replace")[:500], file=sys.stderr); return 4
    out = r.std_out.decode(errors="replace").strip()
    if not out:
        print("[]"); return 0
    data = json.loads(out)
    if isinstance(data, dict): data = [data]
    print(json.dumps(data))
    return 0

if __name__ == "__main__":
    sys.exit(main())
