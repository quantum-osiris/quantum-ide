"""Minimal zero-dependency Python SDK for Quantum Agent Lab / OSIRIS (Sprint 5 / S5-06).

Example (<15 lines):
    from osiris_sdk import OsirisClient
    client = OsirisClient(token="...", org_id="...", workspace_id="...")
    bench = client.run_benchmark(source='OPENQASM 3.0; qubit[2] q; h q[0]; cx q[0], q[1];')
    proof = client.get_public_proof("00000000-0000-4000-8000-000000000000")
"""

from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional


class OsirisSdkError(RuntimeError):
    """Raised when an OSIRIS API endpoint returns an HTTP error."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(f"OSIRIS SDK HTTP {status}: {message}")
        self.status = status
        self.message = message


class OsirisClient:
    """Client wrapper for /api/osiris/*, /api/verify/*, and /api/mcp."""

    def __init__(
        self,
        base_url: str = "https://www.quantumagentlab.com",
        token: Optional[str] = None,
        org_id: Optional[str] = None,
        workspace_id: Optional[str] = None,
        timeout_sec: float = 30.0,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.org_id = org_id
        self.workspace_id = workspace_id
        self.timeout_sec = timeout_sec

    def _request(self, method: str, path: str, body: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"

        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(f"{self.base_url}{path}", data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_sec) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")
            try:
                parsed = json.loads(detail)
                msg = str(parsed.get("error") or detail)
            except Exception:
                msg = detail
            raise OsirisSdkError(exc.code, msg) from exc

    def run_benchmark(
        self,
        source: str,
        backends: Optional[List[str]] = None,
        shots: int = 1024,
        seed: int = 42,
        persist: bool = False,
        org_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "source": source,
            "shots": shots,
            "seed": seed,
            "persist": persist,
        }
        if backends:
            payload["backends"] = backends
        if org_id or self.org_id:
            payload["orgId"] = org_id or self.org_id
        return self._request("POST", "/api/osiris/benchmarks", payload)

    def run_cli(
        self,
        command: Dict[str, Any],
        org_id: Optional[str] = None,
        workspace_id: Optional[str] = None,
        approval_token: Optional[str] = None,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "orgId": org_id or self.org_id,
            "workspaceId": workspace_id or self.workspace_id,
            "command": command,
        }
        if approval_token:
            payload["approvalToken"] = approval_token
        return self._request("POST", "/api/osiris/cli", payload)

    def enqueue_cli_job(
        self,
        command: Dict[str, Any],
        plugin_slug: Optional[str] = None,
        org_id: Optional[str] = None,
        workspace_id: Optional[str] = None,
        approval_token: Optional[str] = None,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "orgId": org_id or self.org_id,
            "workspaceId": workspace_id or self.workspace_id,
            "command": command,
        }
        if plugin_slug:
            payload["pluginSlug"] = plugin_slug
        if approval_token:
            payload["approvalToken"] = approval_token
        return self._request("POST", "/api/osiris/cli/queue", payload)

    def search_research_radar(self, query: str, limit: int = 5, org_id: Optional[str] = None) -> Dict[str, Any]:
        payload: Dict[str, Any] = {"query": query, "limit": limit}
        if org_id or self.org_id:
            payload["orgId"] = org_id or self.org_id
        return self._request("POST", "/api/osiris/research-radar", payload)

    def get_public_proof(self, disposition_id: str) -> Dict[str, Any]:
        safe_id = urllib.parse.quote(disposition_id, safe="")
        return self._request("GET", f"/api/verify/{safe_id}")

    def call_mcp(self, method: str, params: Optional[Dict[str, Any]] = None, req_id: int = 1) -> Dict[str, Any]:
        return self._request(
            "POST",
            "/api/mcp",
            {"jsonrpc": "2.0", "id": req_id, "method": method, "params": params or {}},
        )
