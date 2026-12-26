"""The server of a box of compute() on Forgeron Cloud, for one job.

PUT /files/<name>      a file the script starts with, `input.json` among them
PUT /script            the script
POST /run?seconds=60   starts it, once
GET /status            {"state": "waiting" | "running" | "done" | "failed", ...}
GET /files/<name>      a file it left

The script could change this server, which runs beside it: Forgeron Cloud trusts nothing it says.
"""

import json
import os
import re
import shutil
import stat
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

WORK = os.environ.get("STACKFORGE_BOX_WORK", "/work")
SCRIPT = os.environ.get("STACKFORGE_BOX_SCRIPT", "/tmp/script.py")
LOG_BYTES = 16_384
NAME = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}")

lock = threading.Lock()
status = {"state": "waiting"}


def last_line(log):
    lines = [line.strip() for line in log.splitlines() if line.strip()]
    return lines[-1] if lines else ""


def sizes():
    """The plain files of the folder: a link could show another file in its place."""
    found = {}
    for entry in os.scandir(WORK):
        about = entry.stat(follow_symlinks=False)
        if stat.S_ISREG(about.st_mode):
            found[entry.name] = about.st_size
    return found


def run(seconds):
    global status
    began = time.monotonic()
    child = subprocess.Popen(
        [sys.executable, SCRIPT],
        cwd=WORK,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        start_new_session=True,
    )
    kept = bytearray()

    def read():
        while piece := child.stderr.read1(4096):
            kept.extend(piece)
            del kept[:-LOG_BYTES]

    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    late = False
    try:
        code = child.wait(seconds)
    except subprocess.TimeoutExpired:
        late = True
        os.killpg(child.pid, 9)
        code = child.wait()
    reader.join(5)
    log = bytes(kept).decode("utf-8", "replace").strip()
    ended = {"seconds": int(time.monotonic() - began) + 1}
    if late:
        ended |= {"state": "failed", "reason": "timeout", "log": log}
    elif code == 0:
        ended |= {"state": "done", "files": sizes()}
    elif code == -9:
        ended |= {"state": "failed", "reason": "memory", "log": log}
    else:
        why = last_line(log) or f"it ended with the code {code}"
        ended |= {"state": "failed", "reason": "script", "error": why, "log": log}
    with lock:
        status = ended


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def answer(self, code, body=b""):
        self.send_response(code)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def file(self):
        name = urlsplit(self.path).path.removeprefix("/files/")
        return os.path.join(WORK, name) if NAME.fullmatch(name) else None

    def do_PUT(self):
        path = SCRIPT if self.path == "/script" else self.file()
        if path is None or status["state"] != "waiting":
            self.close_connection = True
            return self.answer(409)
        with open(path, "wb") as out:
            if self.headers.get("transfer-encoding", "").lower() == "chunked":
                while size := int(self.rfile.readline().split(b";")[0], 16):
                    self.copy(out, size)
                    self.rfile.readline()
                self.rfile.readline()
            else:
                self.copy(out, int(self.headers.get("content-length", 0)))
        self.answer(204)

    def copy(self, out, size):
        while size > 0:
            piece = self.rfile.read(min(size, 1 << 20))
            if not piece:
                raise ConnectionError("cut")
            out.write(piece)
            size -= len(piece)

    def do_POST(self):
        global status
        url = urlsplit(self.path)
        with lock:
            if url.path != "/run" or status["state"] != "waiting":
                return self.answer(409)
            status = {"state": "running"}
        seconds = int(parse_qs(url.query)["seconds"][0])
        threading.Thread(target=run, args=(seconds,), daemon=True).start()
        self.answer(202)

    def do_GET(self):
        if self.path == "/status":
            return self.answer(200, json.dumps(status).encode())
        path = self.file()
        try:
            source = os.open(path or "", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except OSError:
            return self.answer(404)
        with os.fdopen(source, "rb") as file:
            about = os.fstat(file.fileno())
            if not stat.S_ISREG(about.st_mode):
                return self.answer(404)
            self.send_response(200)
            self.send_header("content-length", str(about.st_size))
            self.end_headers()
            shutil.copyfileobj(file, self.wfile, 1 << 20)


if __name__ == "__main__":
    server = ThreadingHTTPServer(("", int(os.environ.get("STACKFORGE_BOX_PORT", "8080"))), Handler)
    print(json.dumps({"port": server.server_port}), flush=True)
    server.serve_forever()
