"""Loopback WebSockets with a real unprivileged PTY in a disposable test directory.

The fixture deliberately cannot bootstrap a VM or modify host cgroups. Only
fixed test inputs are used. Production has no switch to enable this runner.
"""
import asyncio
import contextlib
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import secrets
import signal
import sys
import tempfile
import unittest
from unittest.mock import patch

from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed, InvalidStatus

MODULE = Path(__file__).resolve().parents[1] / "infra" / "terminal-lab" / "bridge.py"
SPEC = importlib.util.spec_from_file_location("ubuntu_bridge", MODULE)
bridge = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bridge)

# Attach to the PTY without touching the host's tty owner, limits, or mounts.
BOOT = """
import fcntl, json, os, runpy, sys, termios
worker = runpy.run_path(sys.argv[1])
kind = sys.argv[2]
if kind == "io":
    try:
        print(json.dumps(worker["file_operation"](worker["decode"](sys.stdin.read()))))
    except Exception:
        sys.exit(1)
elif kind == "terminal":
    fcntl.ioctl(0, termios.TIOCSCTTY, 0)
    os.execv("/bin/bash", ["bash", "--noprofile", "--norc", "-i"])
else:
    cmd = sys.argv[3]
    if cmd in worker["DIAGNOSTICS"]:
        args = worker["DIAGNOSTICS"][cmd]
        os.execv(args[0], args)
    os.execv("/bin/bash", ["bash", "--noprofile", "--norc", "-o", "pipefail", "-c", cmd])
"""


class TestGuest:
    def __init__(self, work):
        self.work = work
        self.socket_path = work.parent / "test.sock"
        self.uid = os.getuid()
        self.children = []

    async def spawn(self, kind, *args, tty=None):
        pipe = asyncio.subprocess.PIPE
        process = await asyncio.create_subprocess_exec(
            sys.executable, "-ISB", "-c", BOOT, str(MODULE), kind, *args,
            cwd=self.work, env={**bridge.environment(), "HOME": str(self.work)}, start_new_session=True,
            stdin=tty if tty is not None else pipe if kind == "io" else asyncio.subprocess.DEVNULL,
            stdout=tty if tty is not None else pipe, stderr=tty if tty is not None else pipe,
        )
        self.children.append(process)
        return process

    def kill(self, kind, process):
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)


class BridgeTest(unittest.IsolatedAsyncioTestCase):
    origin = "https://lab.invalid"

    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.work = Path(self.tmp.name) / "workspace"
        self.work.mkdir()
        self.guest = TestGuest(self.work)
        self.token = secrets.token_hex(32)
        cfg = {"port": 0, "origin": self.origin, "ticketHash": hashlib.sha256(self.token.encode()).hexdigest()}
        started = asyncio.get_running_loop().create_future()
        self.server = asyncio.create_task(bridge.serve(cfg, self.guest, started))
        port = await asyncio.wait_for(started, 4)
        self.url = f"ws://127.0.0.1:{port}/terminal"
        self.ws = None
        self.auth = {"type": "auth", "ticket": self.token, "rows": 27, "cols": 90}

    async def asyncTearDown(self):
        if self.ws:
            await self.ws.close()
            await asyncio.wait_for(self.server, 4)
        else:
            self.server.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self.server
        self.tmp.cleanup()
        self.assertTrue(all(child.returncode is not None for child in self.guest.children))

    async def open(self):
        self.ws = await connect(self.url, origin=self.origin, proxy=None)
        await self.ws.send(json.dumps(self.auth))
        self.assertEqual((await self.recv("ready"))["cwd"], "/workspace")
        await self.pty("researcher@horus")

    async def send(self, action, **kw):
        await self.ws.send(json.dumps({"type": action, **kw}))

    async def recv(self, event):
        while True:
            msg = json.loads(await asyncio.wait_for(self.ws.recv(), 4))
            if msg["type"] == "pty" and event != "pty":
                continue
            self.assertEqual(msg["type"], event, msg)
            return msg

    async def pty(self, target):
        output = ""
        async with asyncio.timeout(5):
            while target not in output:
                output += (await self.recv("pty"))["data"]
        return output

    async def review(self, **actions):
        await self.send("propose", **actions)
        proposal = await self.recv("proposal")
        if "command" in actions:
            self.assertEqual(proposal["command"], actions["command"])
        if "files" in actions:
            self.assertEqual(proposal["files"], actions["files"])
        return proposal["id"]

    async def test_private_home_and_unprivileged_terminal_only(self):
        self.assertEqual(bridge.environment()["HOME"], "/tmp/researcher")
        self.assertNotEqual(bridge.environment()["HOME"], str(bridge.WORK))
        self.assertNotIn("HORUS_QAL_TERMINAL", bridge.environment(True))
        self.assertEqual(bridge.environment()["HORUS_QAL_TERMINAL"], "1")

    async def query(self, obj):
        reader, writer = await asyncio.open_unix_connection(self.guest.socket_path)
        self.addCleanup(writer.close)
        writer.write(json.dumps(obj).encode() + b"\n")
        await writer.drain()
        return reader, writer

    async def test_cli_review_is_one_use_and_never_reaches_the_shell(self):
        await self.open()
        reader, _ = await self.query({"request": "Explain |00⟩"})
        review = await self.recv("assist")
        self.assertEqual(review["request"], "Explain |00⟩")
        self.assertEqual(set(review), {"id", "type", "request"})
        await self.send("assist-reply", id="bad", answer="spoof")
        await self.recv("error")
        await self.send("assist-reply", id=review["id"], answer="touch must-not-run")
        self.assertEqual(json.loads(await asyncio.wait_for(reader.readline(), 3)), {"answer": "touch must-not-run"})
        self.assertFalse((self.work / "must-not-run").exists())
        await self.send("assist-reply", id=review["id"], answer="replay")
        await self.recv("error")
        reader, writer = await self.query({"request": "Stop me"})
        review = await self.recv("assist")
        writer.close()
        self.assertEqual((await self.recv("assist-close"))["id"], review["id"])

    async def test_cli_rejects_unreviewed_payloads_and_cancels(self):
        await self.open()
        for obj in [{"request":"sk-abcdefghijklmnopqrst"}, {"request":"file", "file": "hidden"},
                    {"request":"x"*3001}, {"request":"\x1b[31m"}, {"request":" "}]:
            reader, _ = await self.query(obj)
            self.assertIn("error", json.loads(await asyncio.wait_for(reader.readline(), 3)))
        reader, _ = await self.query({"request":"Review this"})
        review = await self.recv("assist")
        other, _ = await self.query({"request":"Other"})
        self.assertIn("error", json.loads(await asyncio.wait_for(other.readline(), 3)))
        await self.send("assist-reply", id=review["id"], error="Declined")
        self.assertEqual(json.loads(await asyncio.wait_for(reader.readline(), 3)), {"error":"Declined"})

    async def test_invalid_matching_answer_ends_review_without_waiting_for_timeout(self):
        await self.open()
        for payload in ({"answer":"\x1b[1m"}, {"answer":"ok", "tool":"ls"}, {"answer":"x"*48001}):
            reader, _ = await self.query({"request": "Explain"})
            review = await self.recv("assist")
            await self.send("assist-reply", id=review["id"], **payload)
            self.assertEqual(json.loads(await asyncio.wait_for(reader.readline(), 3)),
                             {"error": "Invalid or sensitive OSIRIS reply withheld."})

    async def test_auth_origin_denial_and_ticket_replay(self):
        with self.assertRaises(InvalidStatus):
            async with connect(self.url, origin="https://other.invalid", proxy=None):
                self.fail("Accepted another origin")
        for frame in [{**self.auth, "ticket": "wrong"*9}, {**self.auth, "cols": True}, {"type": "input", "data": "ls"}]:
            async with connect(self.url, origin=self.origin, proxy=None) as ws:
                await ws.send(json.dumps(frame))
                with self.assertRaises(ConnectionClosed):
                    await ws.recv()
        self.assertFalse(self.guest.children)
        await self.open()
        async with connect(self.url, origin=self.origin, proxy=None) as ws:
            with self.assertRaises(ConnectionClosed):
                await ws.send(json.dumps(self.auth))
                await ws.recv()
        self.assertEqual(len(self.guest.children), 1)

    async def test_terminal_resize_completion_color_signal_and_shutdown(self):
        (self.work / "completion-ok").write_text("TAB_OK")
        await self.open()
        await self.send("input", data="stty size\r")
        await self.pty("27 90")
        await self.send("resize", cols=106, rows=36)
        await self.send("input", data="stty size\r")
        await self.pty("36 106")
        await self.send("input", data="cat completi\t\r")
        await self.pty("TAB_OK")
        await self.send("input", data=r"printf '\033[32mANSI\033[0m\n'" + "\r")
        await self.pty("\x1b[32mANSI\x1b[0m")
        # Wait for a foreground child, not the terminal echo of the command.
        await self.send("input", data="bash -c 'echo job-''active; exec sleep 20'\r")
        await self.pty("job-active")
        await self.send("interrupt")
        await self.pty("researcher@horus")
        await self.send("input", data="echo signal-$?\r")
        await self.pty("signal-130")
        await self.send("close")
        await self.recv("closed")
        self.assertFalse((self.work / ".bash_history").exists())

    async def test_exact_auto_diagnostics_and_approval_cannot_be_substituted(self):
        await self.open()
        await self.send("propose", command="python3 --version")
        began = await self.recv("start")
        self.assertEqual(began["command"], "python3 --version")
        out = await self.recv("output")
        self.assertIn("Python 3", out["data"])
        done = await self.recv("exit")
        self.assertEqual((done["id"], done["code"]), (began["id"], 0))
        self.assertEqual(done["stdoutSha256"], hashlib.sha256(out["data"].encode()).hexdigest())
        bad = "python3 --version; touch blocked"
        ref = await self.review(command=bad)
        await self.send("approve", id=ref, command="touch overridden")
        await self.recv("error")
        await self.send("approve", id="unissued")
        await self.recv("error")
        await self.send("approve", id=ref)
        await self.recv("error")
        for command in ("apt install jq", "git push", "pwd | tee blocked", "curl https://example.invalid", "echo $(touch blocked)"):
            ref = await self.review(command=command)
            await self.send("reject", id=ref)
            await self.send("approve", id=ref)
            await self.recv("error")
        self.assertEqual(list(self.work.iterdir()), [])

    async def test_streams_exit_digests_and_single_approval(self):
        await self.open()
        ref = await self.review(command="printf hello; sleep 0.15; printf problem >&2; false | true")
        await self.send("approve", id=ref)
        await self.recv("start")
        stdout = await self.recv("output")
        stderr = await self.recv("output")
        self.assertEqual((stdout["stream"], stdout["data"]), ("stdout", "hello"))
        self.assertEqual((stderr["stream"], stderr["data"]), ("stderr", "problem"))
        done = await self.recv("exit")
        self.assertEqual(done["code"], 1)
        for key, chunk in (("stdout", stdout), ("stderr", stderr)):
            self.assertEqual(done[key+"Sha256"], hashlib.sha256(chunk["data"].encode()).hexdigest())
        await self.send("approve", id=ref)
        await self.recv("error")

    async def test_files_are_shared_with_pty_and_require_review(self):
        await self.open()
        files = [{"path": "main.py", "content": "import arithmetic\nprint(arithmetic.value)\n"},
                 {"path": "arithmetic.py", "content": "value = 6 * 7\n"}]
        ref = await self.review(files=files)
        self.assertFalse((self.work / "main.py").exists())
        await self.send("approve", id=ref)
        await self.recv("start")
        done = await self.recv("exit")
        self.assertEqual(done["code"], 0)
        self.assertEqual(done["files"][0]["sha256"], hashlib.sha256(files[0]["content"].encode()).hexdigest())
        await self.send("input", data="/usr/bin/python3 main.py\r")
        await self.pty("42")
        await self.send("read", path="main.py")
        self.assertEqual((await self.recv("file"))["content"], files[0]["content"])
        await self.send("input", data="echo ok > example.txt; echo file-ready-$((2+3))\r")
        await self.pty("file-ready-5")
        await self.send("read", path="example.txt")
        self.assertEqual((await self.recv("file"))["content"], "ok\n")

    async def test_invalid_paths_secret_guards_and_symlinks(self):
        await self.open()
        for path in ("../unsafe", ".env", "/root/key", "secret.pem", "credentials.json", "apikey.json", "a/b", "bad\n"):
            await self.send("read", path=path)
            await self.recv("error")
            await self.send("propose", files=[{"path": path, "content": "text"}])
            await self.recv("error")
        await self.send("propose", command="export API_KEY=not-a-real-key")
        await self.recv("error")
        target = self.work / "target"
        target.write_text("original")
        (self.work / "link").symlink_to(target)
        await self.send("read", path="link")
        await self.recv("error")
        ref = await self.review(files=[{"path": "link", "content": "replacement"}])
        await self.send("approve", id=ref)
        await self.recv("start")
        self.assertNotEqual((await self.recv("exit"))["code"], 0)
        self.assertEqual(target.read_text(), "original")
        self.assertNotIn("TOKEN", bridge.environment())

    async def test_interrupt_stops_the_tool_and_keeps_the_shell(self):
        await self.open()
        ref = await self.review(command="printf waiting; sleep 20")
        await self.send("approve", id=ref)
        await self.recv("start")
        await self.recv("output")
        await self.send("interrupt")
        self.assertEqual((await self.recv("exit"))["code"], 130)
        await self.send("input", data="echo shell-$((1+2))\r")
        await self.pty("shell-3")

    async def test_expiry_and_ambiguous_payloads_fail_closed(self):
        await self.open()
        with patch.object(bridge, "APPROVAL_SECONDS", 0):
            ref = await self.review(command="touch expired")
            await self.send("approve", id=ref)
            await self.recv("error")
        await self.ws.send('{"type":"propose","command":"pwd","command":"touch denied"}')
        await self.recv("error")
        for files in ([{"path": "a", "content": "1"}] * 2,
                      [{"path": "a", "content": "\u202e"}],
                      [{"path": "a", "content": "α" * (bridge.MAX_BATCH // 2 + 1)}]):
            await self.send("propose", files=files)
            await self.recv("error")
        self.assertEqual(list(self.work.iterdir()), [])

    async def test_overflow_and_timeout_cleanup_without_losing_the_shell(self):
        await self.open()
        for limit, value, command, status in (
                ("MAX_STREAM", 0, "yes limit", 125),
                ("JOB_SECONDS", 0.15, "sleep 20", 124)):
            with patch.object(bridge, limit, value):
                ref = await self.review(command=command)
                await self.send("approve", id=ref)
                await self.recv("start")
                self.assertEqual((await self.recv("exit"))["code"], status)
                self.assertIsNotNone(self.guest.children[-1].returncode)
        await self.send("input", data="echo alive-$((1+2))\r")
        await self.pty("alive-3")

    async def test_immediate_interrupt_and_disconnect_reap_workers(self):
        await self.open()
        ref = await self.review(command="sleep 20")
        await self.send("approve", id=ref)
        await self.send("interrupt")
        await self.recv("start")
        self.assertEqual((await self.recv("exit"))["code"], 130)
        ref = await self.review(command="printf began; sleep 20")
        await self.send("approve", id=ref)
        await self.recv("start")
        await self.recv("output")
        await self.ws.close()
        # asyncTearDown verifies every spawned process has an exit status.
