"""Read only our child window. Never discover other windows or send input."""
import json
import subprocess
import sys
from pathlib import Path

helper = ("/Applications/Agent Neo Dev.app/Contents/Resources/scripts/"
          "Agent Neo Computer Use Dev.app/Contents/Resources/agent-neo-computer-use-mcp.sh")
output = Path(sys.argv[1])


def rpc(method, params, number=None):
    message = dict(jsonrpc="2.0", method=method, params=params)
    if number is not None:
        message["id"] = number
    print(json.dumps(message), file=driver.stdin, flush=True)
    if number is not None:
        for line in driver.stdout:
            reply = json.loads(line)
            if reply.get("id") == number:
                return reply["result"]
        raise RuntimeError("MCP closed before reply")


with subprocess.Popen([helper], stdin=-1, stdout=-1, text=True) as driver:
    server = rpc("initialize", dict(protocolVersion="2024-11-05", capabilities={},
                                    clientInfo=dict(name="handback", version="1")), 1)["serverInfo"]
    rpc("notifications/initialized", {})
    for number, state in enumerate(["empty", "masked"], 2):
        with subprocess.Popen(["./PasswordHandbackFixture", state], stdout=-1) as fixture:
            try:
                info = json.loads(fixture.stdout.readline())
                if info["pid"] != fixture.pid or info["window_id"] <= 0 or fixture.poll() is not None:
                    raise RuntimeError("Invalid fixture identity")
                args = dict(pid=fixture.pid, window_id=info["window_id"], include_screenshot=False)
                result = rpc("tools/call", dict(name="get_window_state", arguments=args), number)
                if result.get("isError") or [c["type"] for c in result["content"]] != ["text"]:
                    raise RuntimeError("Expected a single AX text response")
                capture = dict(server=server, fixture=info, args=args, result=result)
                (output / (state + ".json")).write_text(json.dumps(capture, ensure_ascii=False, indent=2))
            finally:
                fixture.terminate()
