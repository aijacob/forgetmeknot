"""Small Python client for the forgetmeknot HTTP API. Standard library only.

    from forgetmeknot import Client
    memory = Client(token="fmk_...")
    memory.retain("my-bank", "Alice prefers short answers")
    memory.recall("my-bank", "How does Alice like answers?")
"""
import json
import os
import urllib.error
import urllib.request
from urllib.parse import quote, urlsplit


class ForgetmeknotError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # a redirect would carry the token elsewhere
        return None


class Client:
    def __init__(self, url="http://127.0.0.1:7433", token=None, timeout=60):
        parts = urlsplit(url)
        if parts.scheme != "https" and parts.hostname not in ("127.0.0.1", "localhost", "::1"):
            raise ValueError("use https for a server that is not on this machine")
        self.url, self.timeout = url.rstrip("/"), timeout
        self.token = token or os.environ.get("FORGETMEKNOT_TOKEN")
        if not self.token:
            raise ValueError("pass token= or set FORGETMEKNOT_TOKEN")
        self._open = urllib.request.build_opener(_NoRedirect).open

    def _call(self, method, path, body=None):
        data = None if body is None else json.dumps({k: v for k, v in body.items() if v is not None}).encode()
        req = urllib.request.Request(self.url + path, data=data, method=method, headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"})
        try:
            with self._open(req, timeout=self.timeout) as res:
                return json.load(res)
        except urllib.error.HTTPError as e:
            try:
                message = json.load(e).get("error", str(e))
            except ValueError:
                message = str(e)
            raise ForgetmeknotError(e.code, message) from None

    def _bank(self, bank, rest=""):
        return f"/v1/banks/{quote(bank, safe='')}{rest}"

    def banks(self):
        return self._call("GET", "/v1/banks")

    def create_bank(self, name, **options):
        return self._call("POST", "/v1/banks", {"name": name, **options})

    def retain(self, bank, content, **options):
        return self._call("POST", self._bank(bank, "/retain"), {"content": content, **options})

    def recall(self, bank, query, **options):
        return self._call("POST", self._bank(bank, "/recall"), {"query": query, **options})

    def reflect(self, bank, query, **options):
        return self._call("POST", self._bank(bank, "/reflect"), {"query": query, **options})

    def forget(self, bank, **what):
        return self._call("POST", self._bank(bank, "/forget"), what)

    def page(self, bank, name):
        return self._call("GET", self._bank(bank, f"/pages/{quote(name, safe='')}"))

    def add_document(self, bank, title, text, **options):
        return self._call("POST", self._bank(bank, "/knowledge"), {"title": title, "text": text, **options})
