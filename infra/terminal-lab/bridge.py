"""One authenticated WS and one ephemeral Ubuntu guest. Run through launch.sh only."""
import asyncio
import codecs
import contextlib
import ctypes
import fcntl
import hashlib
import hmac
import json
import logging
import os
from pathlib import Path
import re
import resource
import secrets
import signal
import socket
import stat
import struct
import sys
import termios
import time
from urllib.parse import urlsplit

ROOT = Path("/opt/qal")
WORK = Path("/workspace")
CGROUP = Path("/sys/fs/cgroup/qal-terminal")
UID = 60420
MAX_BATCH = 384 * 1024
MAX_COMMAND = 8192
MAX_STREAM = 2 * 1024 * 1024
IDLE_SECONDS = 180
JOB_SECONDS = 90
APPROVAL_SECONDS = 90
SAFE_PATH = "/usr/local/bin:/usr/bin:/bin"

# Never classify a shell string by its prefix. Only these complete literals
# map to execve vectors. No aliases, shell expansion, project rc files or PATH.
DIAGNOSTICS = {
    "pwd": ("/usr/bin/pwd",),
    "ls -la": ("/usr/bin/ls", "-la", "--", "/workspace"),
    "python3 --version": ("/usr/bin/python3", "-I", "--version"),
    "npm --version": ("/usr/local/bin/npm", "--version"),
    "node --version": ("/usr/local/bin/node", "--version"),
    "git --version": ("/usr/bin/git", "--version"),
    "apt-cache --version": ("/usr/bin/apt-cache", "--version"),
    "horus --version": ("/usr/local/bin/horus", "--version"),
}
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}")
PRIVATE_NAME = re.compile(r"(?:\.env(?:\.|$)|credentials|api[-_]?key|private[-_]?key|id_rsa|id_ed25519|\.pem$|\.key$|\.p12$)", re.I)
PRIVATE_DATA = re.compile(
    r"(?:-----BEGIN [A-Z ]*PRIVATE KEY|(?:gh[pousr]_|github_pat_|sk-[a-zA-Z]|AKIA|xox[baprs]-)[\w-]{12,}"
    r"|(?:authorization\s*:\s*(?:basic|bearer)|(?:api[-_]?key|password|access[_-]?token|private[_-]?key|client_secret)[\x22']?\s*[:=])\s*\S+"
    r"|(?:https?|postgres(?:ql)?)://[^/:\s@]+:[^/\s@]+@)", re.I)
INVISIBLE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]")


def object_only(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError()
    return result


def decode(raw):
    if not isinstance(raw, str):
        raise ValueError()
    obj = json.loads(raw, object_pairs_hook=object_only)
    if type(obj) is not dict or not isinstance(obj.get("type"), str):
        raise ValueError()
    return obj


def dimensions(obj):
    rows, cols = obj.get("rows"), obj.get("cols")
    if type(rows) is not int or type(cols) is not int or not (1 <= rows <= 512 and 1 <= cols <= 1024):
        raise ValueError()
    return struct.pack("HHHH", rows, cols, 0, 0)


def name(path):
    if not isinstance(path, str) or not NAME.fullmatch(path) or PRIVATE_NAME.search(path):
        raise ValueError()
    return path


def checked_files(files):
    if type(files) is not list or not 1 <= len(files) <= 12:
        raise ValueError()
    paths, total = set(), 0
    for entry in files:
        if type(entry) is not dict or entry.keys() != {"path", "content"}:
            raise ValueError()
        path, content = name(entry["path"]), entry["content"]
        if path in paths or type(content) is not str or INVISIBLE.search(content) or PRIVATE_DATA.search(content):
            raise ValueError()
        total += len(content.encode())
        if total > MAX_BATCH:
            raise ValueError()
        paths.add(path)
    return files


def regular(path):
    info = os.lstat(path)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > MAX_BATCH:
        raise ValueError()


def file_operation(request):
    """Executed after dropping privileges. Paths are single dirents in the guest cwd."""
    if request["type"] == "read":
        path = name(request["path"])
        regular(path)
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError()
            data = stream.read(MAX_BATCH + 1)
        if len(data) > MAX_BATCH or b"\0" in data or PRIVATE_DATA.search(data.decode()):
            raise ValueError()
        return {"type": "file", "path": path, "content": data.decode()}
    entries = checked_files(request["files"])
    for entry in entries:
        with contextlib.suppress(FileNotFoundError):
            regular(entry["path"])
    # Never follow or truncate a user-provided symlink or hard link.
    written = []
    for entry in entries:
        path, data = entry["path"], entry["content"].encode()
        tmp = ".qal-tmp-" + secrets.token_hex(16)
        try:
            with open(tmp, "xb") as stream:
                stream.write(data)
            os.replace(tmp, path)
        finally:
            with contextlib.suppress(FileNotFoundError):
                os.unlink(tmp)
        written.append({"path": path, "sha256": hashlib.sha256(data).hexdigest()})
    return {"files": written}


def environment(diagnostic=False):
    return {
        **({} if diagnostic else {"LD_LIBRARY_PATH": "/workspace/.packages/usr/lib/x86_64-linux-gnu:/workspace/.packages/usr/lib/aarch64-linux-gnu"}),
        "PATH": SAFE_PATH if diagnostic else SAFE_PATH + ":/workspace/.packages/usr/bin:/tmp/researcher/.local/bin:/workspace/.local/bin",
        "TERM": "xterm-256color", "COLORTERM": "truecolor", "LANG": "C.UTF-8",
        "USER": "researcher", "LOGNAME": "researcher", "HOME": "/var/empty" if diagnostic else "/tmp/researcher",
        "PS1": r"\[\e[36m\]researcher@horus\[\e[0m\]:\w\$ ",
        "HISTFILE": "/dev/null", "HISTSIZE": "0", "HISTFILESIZE": "0",
        "PYTHONHISTORY": "/dev/null", "NODE_REPL_HISTORY": "", "GIT_TERMINAL_PROMPT": "0",
        "NPM_CONFIG_LOGS_MAX": "0", "NPM_CONFIG_UPDATE_NOTIFIER": "false",
        "NPM_CONFIG_USERCONFIG": "/dev/null", "PIP_DISABLE_PIP_VERSION_CHECK": "1",
        "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUNBUFFERED": "1",
        **({"PYTHONNOUSERSITE": "1", "PYTHONSAFEPATH": "1"} if diagnostic else {"HORUS_QAL_TERMINAL": "1"}),
    }


def enter_guest(kind, args):
    """Root-only bootstrap in a fresh interpreter; no threaded preexec_fn."""
    if os.geteuid() != 0 or kind not in {"terminal", "tool", "io"}:
        raise ValueError()
    (CGROUP / kind / "cgroup.procs").write_text(str(os.getpid()))
    if kind == "terminal":
        fcntl.ioctl(0, termios.TIOCSCTTY, 0)
        os.fchown(0, UID, UID)
    if ctypes.CDLL(None).prctl(38, 1, 0, 0, 0) != 0:  # PR_SET_NO_NEW_PRIVS
        raise PermissionError()
    for key, cap in ((resource.RLIMIT_FSIZE, 64 << 20), (resource.RLIMIT_NOFILE, 256),
                     (resource.RLIMIT_NPROC, 120), (resource.RLIMIT_CORE, 0)):
        resource.setrlimit(key, (cap, cap))
    os.setgroups([])
    os.setresgid(UID, UID, UID)
    os.setresuid(UID, UID, UID)
    os.umask(0o077)
    os.chdir(WORK)
    if kind == "io":
        result = file_operation(decode(sys.stdin.read(MAX_BATCH * 6 + 4096)))
        print(json.dumps(result, ensure_ascii=False))
        return
    diag = kind == "tool" and args[0] in DIAGNOSTICS
    if diag:
        argv = DIAGNOSTICS[args[0]]
        if args[0] != "pwd":
            os.chdir("/")
    elif kind == "terminal":
        argv = ("/bin/bash", "--noprofile", "--norc", "-i")
    else:
        argv = ("/bin/bash", "--noprofile", "--norc", "-o", "pipefail", "-c", args[0])
    os.execve(argv[0], argv, environment(diag))


class Guest:
    uid = UID
    socket_path = Path("/tmp/horus-assist.sock")

    async def spawn(self, kind, *args, tty=None):
        pipe = asyncio.subprocess.PIPE
        return await asyncio.create_subprocess_exec(
            "/usr/bin/python3", "-I", "-S", "-B", str(ROOT / "bridge.py"), "--child", kind, *args,
            start_new_session=True, close_fds=True, env={"PATH": SAFE_PATH, "LANG": "C.UTF-8"},
            stdin=tty if tty is not None else pipe if kind == "io" else asyncio.subprocess.DEVNULL,
            stdout=tty if tty is not None else pipe, stderr=tty if tty is not None else pipe,
        )

    def kill(self, kind, process):
        # Includes commands that forked or created new process groups.
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
        (CGROUP / kind / "cgroup.kill").write_text("1")


async def wait_fd(fd, writing=False):
    loop = asyncio.get_running_loop()
    future = loop.create_future()
    add, remove = (loop.add_writer, loop.remove_writer) if writing else (loop.add_reader, loop.remove_reader)
    add(fd, lambda: not future.done() and future.set_result(None))
    try:
        await future
    finally:
        remove(fd)


class Session:
    def __init__(self, ws, guest):
        self.ws = ws
        self.guest = guest
        self.pending = self.job = None
        self.fd = None
        self.assist = None
        self.last_input = time.monotonic()

    async def emit(self, event, **payload):
        await self.ws.send(json.dumps({"type": event, **payload}, ensure_ascii=False))

    async def error(self, message="Invalid or sensitive request. Check the fields and remove credentials."):
        await self.emit("error", message=message)

    async def write_pty(self, data):
        view = memoryview(data.encode())
        while view:
            try:
                view = view[os.write(self.fd, view):]
            except BlockingIOError:
                await wait_fd(self.fd, True)

    async def pump(self):
        decoder = codecs.getincrementaldecoder("utf-8")("replace")
        remaining = 16 << 20
        while remaining > 0:
            try:
                raw = os.read(self.fd, 8192)
            except BlockingIOError:
                await wait_fd(self.fd)
                continue
            except OSError:
                return
            if not raw:
                return
            remaining -= len(raw)
            text = decoder.decode(raw)
            if PRIVATE_DATA.search(text):
                text = "\r\n[potential credential withheld]\r\n"
            await self.emit("pty", data=text)
        await self.error("Terminal output limit reached.")

    @contextlib.asynccontextmanager
    async def worker(self, kind, *args):
        # Keep a handle even if Stop arrives while asyncio creates the process.
        # A process with a full pipe can block wait() until the pipe is drained.
        spawning = asyncio.create_task(self.guest.spawn(kind, *args))
        try:
            yield await asyncio.shield(spawning)
        finally:
            process = await spawning
            self.guest.kill(kind, process)
            await asyncio.gather(process.stdout.read(), process.stderr.read(), process.wait())

    async def transfer(self, payload):
        async with self.worker("io") as process:
            output, _ = await asyncio.wait_for(process.communicate(json.dumps(payload, ensure_ascii=False).encode()), 10)
            if process.returncode != 0:
                raise ValueError()
            return json.loads(output)

    async def start(self, proposal):
        self.job = asyncio.create_task(self.execute(proposal))
        # Enter the coroutine before a queued interrupt can cancel the task.
        await asyncio.sleep(0)

    async def execute(self, proposal):
        id_, command, files, _ = proposal
        started = time.monotonic()
        hashes = {stream: hashlib.sha256() for stream in ("stdout", "stderr")}
        remaining = MAX_STREAM
        code, result = 1, {}

        async def pump(stream, pipe):
            nonlocal remaining
            decoder = codecs.getincrementaldecoder("utf-8")("replace")
            while True:
                raw = await pipe.read(8192)
                remaining -= len(raw)
                if remaining < 0:
                    raise OverflowError()
                data = decoder.decode(raw, final=not raw)
                if data:
                    if PRIVATE_DATA.search(data):
                        data = "[potential credential withheld]\n"
                    hashes[stream].update(data.encode())
                    await self.emit("output", id=id_, stream=stream, data=data)
                if not raw:
                    return

        try:
            await self.emit("start", id=id_, command=command)
            if files is not None:
                result = await self.transfer({"type": "write", "files": files})
                code = 0
            else:
                async with self.worker("tool", command) as process, asyncio.timeout(JOB_SECONDS):
                    async with asyncio.TaskGroup() as group:
                        group.create_task(pump("stdout", process.stdout))
                        group.create_task(pump("stderr", process.stderr))
                        await process.wait()
                    code = process.returncode if process.returncode >= 0 else 128 - process.returncode
        except asyncio.CancelledError:
            code = 130
        except TimeoutError:
            code = 124
        except Exception:
            code = 125
        await self.emit("exit", id=id_, code=code, durationMs=int((time.monotonic()-started)*1000),
                        stdoutSha256=hashes["stdout"].hexdigest(), stderrSha256=hashes["stderr"].hexdigest(), **result)

    async def cli(self, reader, writer):
        # The VM has one researcher, but any program it runs could be the
        # caller. Never grant credentials, run tools or infer from PTY bytes.
        reply = {"error": "Invalid or sensitive HORUS request."}
        try:
            peer = writer.get_extra_info("socket").getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
            if struct.unpack("3i", peer)[1] != self.guest.uid:
                return
            async with asyncio.timeout(3):
                raw = await reader.readuntil(b"\n")
            msg = json.loads(raw.decode(), object_pairs_hook=object_only)
            if not isinstance(msg, dict) or set(msg) != {"request"}:
                return
            text = msg["request"]
            if (type(text) is not str or not text.strip() or len(text) > 3000 or "\r" in text
                    or INVISIBLE.search(text) or PRIVATE_DATA.search(text)):
                return
            text.encode()  # reject unpaired surrogates before transmitting
            key = secrets.token_hex(16)
            result = asyncio.get_running_loop().create_future()
            self.assist = (key, result)
            eof = asyncio.create_task(reader.read(1))
            try:
                await self.emit("assist", id=key, request=text)
                done, _ = await asyncio.wait([result, eof], timeout=150, return_when=asyncio.FIRST_COMPLETED)
                if result in done:
                    reply = result.result()
                else:
                    reply = {"error": "Request expired or disconnected."}
                    await self.emit("assist-close", id=key)
            finally:
                self.assist = None
                eof.cancel()
                await asyncio.gather(eof, return_exceptions=True)
        except (OSError, ValueError, RecursionError, asyncio.LimitOverrunError, asyncio.IncompleteReadError):
            pass
        finally:
            with contextlib.suppress(OSError):
                writer.write(json.dumps(reply, ensure_ascii=False).encode() + b"\n")
                await asyncio.wait_for(writer.drain(), 1)
            writer.close()

    def assist_reply(self, msg):
        if not self.assist or self.assist[0] != msg.get("id") or self.assist[1].done():
            raise ValueError()
        kind = "answer" if "answer" in msg else "error"
        value = msg.get(kind)
        result = self.assist[1]
        if (set(msg) != {"type", "id", kind} or type(value) is not str or not value.strip()
                or re.search(r"[\ud800-\udfff]", value)
                or len(value.encode()) > (48000 if kind == "answer" else 512)
                or INVISIBLE.search(value) or PRIVATE_DATA.search(value) or "\r" in value):
            # A matching reply consumes the request even if the content is unsafe.
            result.set_result({"error": "Invalid or sensitive OSIRIS reply withheld."})
            return
        result.set_result({kind: value})

    async def request(self, msg):
        action = msg["type"]
        if action == "assist-reply":
            self.assist_reply(msg)
        elif action == "input" and msg.keys() == {"type", "data"}:
            data = msg["data"]
            if type(data) is not str or len(data.encode()) > 65536 or PRIVATE_DATA.search(data):
                raise ValueError()
            await asyncio.wait_for(self.write_pty(data), 5)
        elif action == "resize" and msg.keys() == {"type", "cols", "rows"}:
            fcntl.ioctl(self.fd, termios.TIOCSWINSZ, dimensions(msg))
        elif action == "interrupt" and len(msg) == 1:
            if self.job and not self.job.done():
                if not self.job.cancelling():
                    self.job.cancel()
            else:
                await self.write_pty("\x03")
        elif self.job and not self.job.done():
            await self.error("Wait for the active command or interrupt it first.")
        elif action in ("approve", "reject") and msg.keys() == {"type", "id"}:
            pending = self.pending
            self.pending = None
            if not pending or pending[0] != msg["id"] or pending[3] <= time.monotonic():
                await self.error("Approval expired or invalid. Review the command again.")
            elif action == "approve":
                await self.start(pending)
        elif self.pending:
            await self.error("Review the pending action before starting another.")
        elif action == "read" and msg.keys() == {"type", "path"}:
            reply = await self.transfer({"type": action, "path": name(msg["path"])})
            await self.emit("file", path=reply["path"], content=reply["content"])
        elif action == "propose" and msg.keys() in ({"type", "command"}, {"type", "files"}):
            files = None
            if "files" in msg:
                files = checked_files(msg["files"])
                command = "Write " + ", ".join(f["path"] for f in files)
            else:
                command = msg["command"]
                if (type(command) is not str or not command.strip() or len(command.encode()) > MAX_COMMAND
                        or "\r" in command or INVISIBLE.search(command)
                        or PRIVATE_DATA.search(command)):
                    raise ValueError()
            id_ = secrets.token_hex(16)
            proposal = (id_, command, files, time.monotonic() + APPROVAL_SECONDS)
            if files is None and command in DIAGNOSTICS:
                await self.start(proposal)
            else:
                self.pending = proposal
                # The review UI displays this exact frozen payload, even if
                # the browser draft changes before the approval arrives.
                await self.emit("proposal", id=id_, command=command, **({"files": files} if files else {}))
        else:
            raise ValueError()

    async def receive(self):
        async for raw in self.ws:
            try:
                msg = decode(raw)
                if msg == {"type": "close"}:
                    return
                await self.request(msg)
                self.last_input = time.monotonic()
            except (ValueError, RecursionError, UnicodeError, TimeoutError):
                await self.error()

    async def watchdog(self):
        while True:
            remaining = self.last_input + IDLE_SECONDS - time.monotonic()
            if remaining <= 0:
                await self.error("Session expired after three minutes of inactivity.")
                return
            await asyncio.sleep(remaining)

    async def run(self, size):
        # Bind before starting untrusted code. The socket in the sticky VM
        # tmpfs belongs to root and only the researcher's group can connect.
        clients = set()

        def connect(reader, writer):
            if clients:
                writer.write(b'{"error":"Another request is active."}\n')
                writer.close()
                return
            task = asyncio.create_task(self.cli(reader, writer))
            clients.add(task)
            task.add_done_callback(clients.discard)

        path = self.guest.socket_path
        async with await asyncio.start_unix_server(connect, path=path, limit=36864, backlog=2) as server:
            try:
                os.chown(path, -1, self.guest.uid)
                path.chmod(0o660)
                await self.terminal(size)
            finally:
                server.close()
                clients_to_close = tuple(clients)
                for task in clients_to_close:
                    task.cancel()
                await asyncio.gather(*clients_to_close, return_exceptions=True)

    async def terminal(self, size):
        self.fd, slave = os.openpty()
        shell, tasks = None, []
        try:
            os.set_blocking(self.fd, False)
            fcntl.ioctl(slave, termios.TIOCSWINSZ, size)
            try:
                shell = await self.guest.spawn("terminal", tty=slave)
            finally:
                os.close(slave)
            await self.emit("ready", cwd="/workspace")
            tasks = [asyncio.create_task(coro()) for coro in (self.pump, self.receive, self.watchdog)]
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in tasks:
                task.cancel()
            if self.job:
                if not self.job.cancelling():
                    self.job.cancel()
                tasks.append(self.job)
            if shell:
                self.guest.kill("terminal", shell)
                await shell.wait()
            os.close(self.fd)
            await asyncio.gather(*tasks, return_exceptions=True)
            with contextlib.suppress(Exception):
                await self.emit("closed")


def handler(config, guest, consumed, finished):
    async def connect(ws):
        try:
            if ws.request.path != "/terminal" or consumed.is_set():
                raise ValueError()
            auth = decode(await asyncio.wait_for(ws.recv(), 5))
            if (auth.keys() != {"type", "ticket", "rows", "cols"} or auth["type"] != "auth"
                    or type(auth["ticket"]) is not str or not 32 <= len(auth["ticket"]) <= 256
                    or not hmac.compare_digest(hashlib.sha256(auth["ticket"].encode()).hexdigest(), config["ticketHash"])):
                raise ValueError()
            size = dimensions(auth)
            if consumed.is_set():
                raise ValueError()
        except Exception:
            await ws.close(1008, "Session denied")
            return
        consumed.set()
        del auth
        try:
            await Session(ws, guest).run(size)
        finally:
            finished.set()
    return connect


async def serve(config, guest, started=None):
    from websockets.asyncio.server import serve as websocket_server
    consumed, finished = asyncio.Event(), asyncio.Event()
    logger = logging.getLogger("qal.ws")
    logger.disabled = True  # Never log frames, ticket, headers or terminal data.
    async with websocket_server(handler(config, guest, consumed, finished), "0.0.0.0" if started is None else "127.0.0.1",
                                config["port"], origins=[config["origin"]], max_size=MAX_BATCH*6+4096,
                                max_queue=4, compression=None, logger=logger, close_timeout=2, open_timeout=5) as server:
        if started is not None:
            started.set_result(server.sockets[0].getsockname()[1])
        await asyncio.wait_for(consumed.wait(), 90)
        await asyncio.wait_for(finished.wait(), 900)


def configuration():
    path = ROOT / "session.json"
    info = path.lstat()
    if os.geteuid() or not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
        raise PermissionError()
    data = json.loads(path.read_bytes(), object_pairs_hook=object_only)
    if (data.get("runtime") != "vercel-firecracker" or data.get("port") != 4000
            or not re.fullmatch("[a-f0-9]{64}", data.get("ticketHash", ""))
            or not re.fullmatch(r"(?:https://[a-zA-Z0-9.-]+(?::[0-9]{1,5})?|http://(?:localhost|127\.0\.0\.1):[0-9]{1,5})", data.get("origin", ""))
            or not urlsplit(data["origin"]).hostname):
        raise ValueError()
    return data


if __name__ == "__main__":
    try:
        if len(sys.argv) >= 3 and sys.argv[1] == "--child":
            enter_guest(sys.argv[2], sys.argv[3:])
        elif sys.argv[1:] == ["--check"]:
            configuration()
        elif len(sys.argv) == 1 and os.getpid() == 1:
            sys.path.insert(0, str(ROOT / "vendor"))
            asyncio.run(serve(configuration(), Guest()))
        else:
            raise ValueError()
    except Exception:
        sys.exit(1)
