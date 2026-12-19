"""Streamable-HTTP MCP client for the official mcp-grafana server."""
import json
from typing import Any

import httpx

from . import config


class GrafanaMcpClient:
    """Lightweight JSON-RPC 2.0 Streamable-HTTP client for mcp-grafana."""

    def __init__(self, url: str | None = None) -> None:
        self.url = url or config.MCP_GRAFANA_URL

    async def _post_rpc(
        self,
        client: httpx.AsyncClient,
        payload: dict[str, Any],
        session_id: str | None = None,
    ) -> tuple[dict[str, Any], str | None]:
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        if session_id:
            headers["Mcp-Session-Id"] = session_id
        resp = await client.post(self.url, headers=headers, json=payload)
        resp.raise_for_status()
        new_sid = resp.headers.get("mcp-session-id") or session_id
        if resp.status_code == 202 or not resp.text.strip():
            return {}, new_sid
        for line in resp.text.splitlines():
            if line.startswith("data:"):
                return json.loads(line[5:].strip()), new_sid
        return resp.json(), new_sid

    async def call_sequence(
        self, calls: list[tuple[str, dict[str, Any]]]
    ) -> tuple[bool, list[dict[str, Any]], str | None]:
        """Initialize an MCP session and run a list of read-only tool calls."""
        results: list[dict[str, Any]] = []
        try:
            async with httpx.AsyncClient(timeout=12.0, trust_env=False) as client:
                _, sid = await self._post_rpc(
                    client,
                    {
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "initialize",
                        "params": {
                            "protocolVersion": "2024-11-05",
                            "capabilities": {},
                            "clientInfo": {"name": "localpulse-2.0-ops", "version": "2.0.0"},
                        },
                    },
                )
                await self._post_rpc(
                    client,
                    {"jsonrpc": "2.0", "method": "notifications/initialized"},
                    session_id=sid,
                )
                for idx, (tool_name, args) in enumerate(calls, start=10):
                    raw, sid = await self._post_rpc(
                        client,
                        {
                            "jsonrpc": "2.0",
                            "id": idx,
                            "method": "tools/call",
                            "params": {"name": tool_name, "arguments": args},
                        },
                        session_id=sid,
                    )
                    res = raw.get("result", {})
                    is_err = bool(res.get("isError")) or ("error" in raw)
                    text_parts = [c.get("text", "") for c in res.get("content", []) if isinstance(c, dict)]
                    joined = "\n".join(p for p in text_parts if p)
                    parsed: Any = joined
                    if joined:
                        try:
                            parsed = json.loads(joined)
                        except ValueError:
                            parsed = joined
                    results.append(
                        {
                            "tool": tool_name,
                            "arguments": args,
                            "isError": is_err,
                            "data": parsed,
                            "rawError": raw.get("error"),
                        }
                    )
            return True, results, None
        except Exception as exc:
            return False, results, f"{type(exc).__name__}: {exc}"
