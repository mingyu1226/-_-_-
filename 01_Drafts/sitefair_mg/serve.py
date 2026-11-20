"""Optional localhost API bridge. The HTML app can also run directly from disk."""
import json
import mimetypes
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent
HOST = "127.0.0.1"
PORT = 8765
ORIGIN = f"http://{HOST}:{PORT}"
KEY = os.environ.get("OPENAI_API_KEY", "").strip()
MODEL = os.environ.get("SITEFAIR_OPENAI_MODEL", "gpt-5-mini").strip() or "gpt-5-mini"
STATIC = {
    "/": "index.html",
    "/index.html": "index.html",
    "/style.css": "style.css",
    "/app.js": "app.js",
    "/engine.js": "engine.js",
    "/plan-files.js": "plan-files.js",
    "/replay.js": "replay.js",
    "/data/cases.js": "data/cases.js",
}
SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "proposals": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "a": {"type": "integer"},
                    "b": {"type": "integer"},
                    "reason": {"type": "string"},
                },
                "required": ["a", "b", "reason"],
            },
        },
        "missing": {"type": "array", "items": {"type": "string"}},
        "memo": {"type": "string"},
    },
    "required": ["proposals", "missing", "memo"],
}


def ask_model(prompt):
    body = {
        "model": MODEL,
        "store": False,
        "input": prompt,
        "max_output_tokens": 2200,
        "text": {"format": {"type": "json_schema", "name": "sitefair_proposals", "strict": True, "schema": SCHEMA}},
    }
    request = Request(
        "https://api.openai.com/v1/responses",
        data=json.dumps(body).encode("utf-8"),
        headers={"Authorization": "Bearer " + KEY, "Content-Type": "application/json"},
        method="POST",
    )
    with urlopen(request, timeout=40) as reply:
        output = json.load(reply)
    if output.get("status") != "completed":
        raise ValueError("모델 응답이 완료되지 않았습니다. 재시도하거나 수동 연결을 이용하세요.")
    messages = [
        item["text"]
        for message in output.get("output", [])
        if message.get("type") == "message"
        for item in message.get("content", [])
        if item.get("type") == "output_text"
    ]
    if not messages:
        raise ValueError("모델이 검증할 수 있는 조정안을 반환하지 않았습니다.")
    return {"result": json.loads("".join(messages)), "model": output.get("model", MODEL)}


class Handler(BaseHTTPRequestHandler):
    def respond(self, status, content, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(content)

    def send_json(self, status, data):
        self.respond(status, json.dumps(data, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    def trusted_host(self):
        return self.headers.get("Host") == f"{HOST}:{PORT}"

    def do_GET(self):
        if not self.trusted_host():
            self.send_json(403, {"error": "로컬 주소에서 열어주세요."})
        elif self.path == "/api/status":
            self.send_json(200, {"enabled": bool(KEY)})
        elif self.path in STATIC:
            path = ROOT / STATIC[self.path]
            mime = mimetypes.guess_type(path)[0] or "application/octet-stream"
            self.respond(200, path.read_bytes(), mime + "; charset=utf-8")
        else:
            self.send_json(404, {"error": "파일을 찾을 수 없습니다."})

    def do_POST(self):
        if not self.trusted_host() or self.headers.get("Origin") != ORIGIN:
            self.send_json(403, {"error": "같은 로컬 앱에서 요청하세요."})
            return
        if self.path != "/api/suggest":
            self.send_json(404, {"error": "요청 경로를 찾을 수 없습니다."})
            return
        if not KEY:
            self.send_json(503, {"error": "이 서버에 OPENAI_API_KEY가 설정되어 있지 않습니다."})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if self.headers.get_content_type() != "application/json" or not 0 < size <= 64_000:
                raise ValueError
            data = json.loads(self.rfile.read(size))
            prompt = data.get("prompt") if isinstance(data, dict) else None
            if not isinstance(prompt, str) or not 0 < len(prompt.strip()) <= 18_000:
                raise ValueError
        except (ValueError, UnicodeError):
            self.send_json(400, {"error": "JSON 요청이나 프롬프트 크기를 확인하세요."})
            return
        try:
            self.send_json(200, ask_model(prompt))
        except HTTPError as error:
            self.send_json(502, {"error": f"OpenAI API 오류 (HTTP {error.code}). 모델 접근 권한, 키, 사용량을 확인하세요."})
        except (URLError, TimeoutError):
            self.send_json(502, {"error": "OpenAI API 연결이 실패했습니다. 인터넷과 API 상태를 확인하세요."})
        except (ValueError, KeyError, TypeError) as error:
            message = str(error) if type(error) is ValueError else "모델 응답 형식을 확인할 수 없습니다."
            self.send_json(502, {"error": message})


if __name__ == "__main__":
    print(f"SiteFair AI: {ORIGIN}", flush=True)
    try:
        with ThreadingHTTPServer((HOST, PORT), Handler) as server:
            server.serve_forever()
    except KeyboardInterrupt:
        pass
