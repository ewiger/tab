#!/usr/bin/env python3
"""The recording page: python3 record.py, then open http://localhost:7440.

Serves one page on loopback, and writes what it records into a folder outside
every Git tree. The browser opens the microphone, and only when the person
presses Record. Nothing leaves the machine.
"""
import argparse
import hashlib
import json
import re
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPT = json.loads((HERE / "script.json").read_text())
BLOCKS = {b["id"]: b for part in SCRIPT.values() for b in part}
MAX_BYTES = 200 * 1024 * 1024
TEXTS = {"reference", "claude-code"}


def write(path, data):
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(data)
    tmp.replace(path)


class Handler(BaseHTTPRequestHandler):
    out = None
    port = None

    def log_message(self, *args):
        pass

    def answer(self, code, body=b"", kind="application/json"):
        if not isinstance(body, bytes):
            body = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy",
                         "default-src 'self' 'unsafe-inline' blob: data:; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(body)

    def allowed(self, writing=False):
        hosts = {f"localhost:{self.port}", f"127.0.0.1:{self.port}"}
        if self.headers.get("Host") not in hosts:
            return False
        origin = self.headers.get("Origin")
        return origin in {f"http://{h}" for h in hosts} or (origin is None and not writing)

    def block(self, path, prefix):
        match = re.fullmatch(prefix + r"/([a-z]\d)", path)
        return match[1] if match and match[1] in BLOCKS else None

    def do_GET(self):
        if not self.allowed():
            return self.answer(403)
        path = self.path.split("?")[0]
        if path == "/":
            return self.answer(200, (HERE / "page.html").read_bytes(), "text/html; charset=utf-8")
        if path == "/state":
            state = {}
            for id in BLOCKS:
                state[id] = {"audio": (self.out / f"{id}.wav").exists()}
                for kind in TEXTS:
                    f = self.out / f"{id}.{kind}.txt"
                    state[id][kind] = f.read_text().strip() if f.exists() else None
            return self.answer(200, {"script": SCRIPT, "state": state, "folder": str(self.out)})
        id = self.block(path, "/audio")
        if id and (self.out / f"{id}.wav").exists():
            return self.answer(200, (self.out / f"{id}.wav").read_bytes(), "audio/wav")
        self.answer(404)

    def do_POST(self):
        if not self.allowed(writing=True):
            return self.answer(403)
        size = int(self.headers.get("Content-Length") or 0)
        if not 0 <= size <= MAX_BYTES:
            return self.answer(413)
        body = self.rfile.read(size)
        id = self.block(self.path, "/audio")
        if id:
            return self.save_audio(id, body)
        id = self.block(self.path, "/text")
        if id:
            data = json.loads(body)
            if set(data) - TEXTS:
                return self.answer(400)
            for kind, text in data.items():
                f = self.out / f"{id}.{kind}.txt"
                if text.strip():
                    write(f, (text.strip() + "\n").encode())
                else:  # an emptied field is a missing text, not a text of no words
                    f.unlink(missing_ok=True)
            return self.answer(200, {})
        self.answer(404)

    def save_audio(self, id, body):
        path = self.out / f"{id}.wav"
        new = self.out / f"{id}.wav.tmp"
        new.write_bytes(body)
        try:
            with wave.open(str(new)) as w:
                rate = w.getframerate()
                seconds = w.getnframes() / rate
        except (wave.Error, EOFError, ZeroDivisionError):
            new.unlink()
            return self.answer(400, {"error": "not a WAV file"})
        # Recording again replaces the take, and the texts that belonged to it.
        for kind in TEXTS:
            (self.out / f"{id}.{kind}.txt").unlink(missing_ok=True)
        new.replace(path)
        if "sentences" in BLOCKS[id]:
            write(self.out / f"{id}.reference.txt",
                  (" ".join(BLOCKS[id]["sentences"]) + "\n").encode())
        meta = {"seconds": round(seconds, 1), "rate": rate, "recorded": time.strftime("%F %T"),
                "sha256": hashlib.sha256(body).hexdigest()}
        write(self.out / f"{id}.json", json.dumps(meta, indent=1).encode())
        self.answer(200, meta)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=7440)
    p.add_argument("--out", type=Path, default=HERE.parents[3] / "voice-recordings")
    a = p.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)
    a.out = a.out.resolve()
    for folder in (a.out, *a.out.parents):
        if (folder / ".git").exists():
            p.error(f"{a.out} is inside a Git tree; recordings stay out of Git")
    Handler.out, Handler.port = a.out, a.port
    server = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    print(f"Open http://localhost:{a.port}  (recordings go to {a.out})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
