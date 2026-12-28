#!/usr/bin/env python3
"""Real attachment RPC E2E; run ONLY inside the existing isolated API harness.

Parent launches (never use the default managed-schema copy):
  manus-webdev-test run --schema scripts/operations-test-schema.sql \
    --env MANUS_WEBDEV_TEST_STORAGE_ISOLATED=1 \
    --env MANUS_WEBDEV_TEST_DOWNLOAD_ISOLATED=1 \
    --setup 'pnpm exec tsx scripts/operations-test-seed.ts' \
    --server 'node scripts/operations-test-api.mjs' \
    -- python3 scripts/operations-pdf-attachments-e2e.py

No seeding, DDL, browser bypass, external storage, paid APIs, or live requests.
Only successful uploads may add op_files metadata. Business rows are read-only.
"""

import base64
import json
import os
import struct
import subprocess
import sys
import uuid
import zlib
from pathlib import Path
from urllib.parse import urlsplit

import requests


class VerificationFailure(Exception):
    pass


def check(condition, message):
    if not condition:
        raise VerificationFailure(message)


def isolated_url(value, label, database=False):
    parsed = urlsplit(value)
    check(parsed.hostname in ("127.0.0.1", "localhost", "::1"), label + " must be loopback")
    check(parsed.port is not None and parsed.port > 0, label + " needs an explicit port")
    check(parsed.port not in (3000, 8081), label + " cannot target a resident server")
    if database:
        check(parsed.scheme in ("mysql", "mysql2"), "Expected isolated MySQL-compatible database")
        check(bool(parsed.path.strip("/")), "An isolated database name is required")
    else:
        check(parsed.scheme == "http", label + " must use isolated HTTP")
        check(not parsed.username and not parsed.password, label + " must not contain credentials")
    return parsed


def guard():
    for variable in ("MANUS_WEBDEV_TEST_ACTIVE", "MANUS_WEBDEV_TEST_STORAGE_ISOLATED", "MANUS_WEBDEV_TEST_DOWNLOAD_ISOLATED"):
        check(os.environ.get(variable) == "1", "Required isolation guard is not enabled: " + variable)
    base = os.environ.get("MANUS_WEBDEV_TEST_BASE_URL", "")
    parsed = isolated_url(base, "Injected API URL")
    check(parsed.path in ("", "/") and not parsed.query and not parsed.fragment, "Expected a bare isolated API origin")
    isolated_url(os.environ.get("DATABASE_URL", ""), "Injected database URL", database=True)
    return base.rstrip("/")


# Read-only SQL lives inline so this script is the only persistent artifact.
# Every invocation independently guards the inherited connection before importing mysql2.
SNAPSHOT_JS = r"""
import { createHash } from 'node:crypto';
const uri = process.env.DATABASE_URL;
const url = new URL(uri);
if (process.env.MANUS_WEBDEV_TEST_ACTIVE !== '1' ||
    process.env.MANUS_WEBDEV_TEST_STORAGE_ISOLATED !== '1' ||
    process.env.MANUS_WEBDEV_TEST_DOWNLOAD_ISOLATED !== '1' ||
    !['localhost','127.0.0.1','[::1]','::1'].includes(url.hostname) ||
    !url.port || ['3000','8081'].includes(url.port)) throw Error('Isolation refused');
const mysql = (await import('mysql2/promise')).default;
const connection = await mysql.createConnection(uri);
try {
  // Every statement below is SELECT-only. TiDB's isolated runner does not implement
  // START TRANSACTION READ ONLY (it reports ER_NOT_SUPPORTED_YET), so do not issue it.
  const [tables] = await connection.query('SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()');
  const names = tables.map(row => row.name).filter(name => /^op_[a-z0-9_]+$/.test(name)).sort();
  for (const required of ['op_documents','op_events','op_movements','op_meta','op_files'])
    if (!names.includes(required)) throw Error('Missing isolated seed table');
  const business = {};
  for (const name of names.filter(name => name !== 'op_files')) {
    const [rows] = await connection.query('SELECT * FROM `' + name + '`');
    const normalized = rows.map(row => JSON.stringify(row)).sort();
    business[name] = {count: rows.length, digest: createHash('sha256').update(JSON.stringify(normalized)).digest('hex')};
  }
  const [files] = await connection.query('SELECT file_key,owner_id,name,mime,byte_count,created_at FROM op_files ORDER BY file_key');
  const [actors] = await connection.query('SELECT id,username,role,isActive FROM users WHERE username = ?', ['operations-ui-test']);
  process.stdout.write(JSON.stringify({business,files,actors}));
} finally { await connection.end(); }
"""


def snapshot():
    completed = subprocess.run(
        ["node", "--input-type=module", "-e", SNAPSHOT_JS],
        cwd=Path(__file__).resolve().parents[1],
        capture_output=True, text=True, timeout=30, check=False,
    )
    # Do not expose SQL, DSNs, stderr, business data, or account/session secrets.
    if completed.returncode != 0:
        detail = (completed.stderr or "").strip().splitlines()[-8:]
        safe = " | ".join(detail).replace(os.environ.get("DATABASE_URL", ""), "[redacted-db]")
        raise VerificationFailure("Read-only isolated database snapshot failed: " + (safe[:800] if safe else "no diagnostic"))
    try:
        return json.loads(completed.stdout)
    except (ValueError, TypeError):
        raise VerificationFailure("Invalid isolated snapshot result") from None


def valid_pdf(label, prefix=b""):
    """One-page document with generated byte offsets, complete xref and trailer."""
    stream = ("BT /F1 12 Tf 24 100 Td (" + label + ") Tj ET\n").encode("ascii")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 160] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"endstream",
    ]
    content = prefix + b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"
    offsets = [0]
    for number, body in enumerate(objects, 1):
        offsets.append(len(content))
        content += str(number).encode() + b" 0 obj\n" + body + b"\nendobj\n"
    xref = len(content)
    content += b"xref\n0 6\n0000000000 65535 f \n"
    content += b"".join(f"{offset:010d} 00000 n \n".encode() for offset in offsets[1:])
    content += b"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + str(xref).encode() + b"\n%%EOF\n"
    check(content[xref:xref + 4] == b"xref", "Generated PDF xref fixture is invalid")
    for number, offset in enumerate(offsets[1:], 1):
        check(content[offset:].startswith(f"{number} 0 obj\n".encode()), "Generated PDF object offset is invalid")
    return content


def tiny_png():
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xffffffff)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(b"\x00\xff\x00\x00\xff")) + chunk(b"IEND", b""))


class Client:
    def __init__(self, base):
        self.base = base
        self.http = requests.Session()
        self.http.trust_env = False  # Never forward loopback traffic through proxy env vars.
        self.upload_attempts = 0

    def rpc(self, procedure, payload, session=None, query=False, error=False):
        if procedure == "operationsFiles.upload":
            self.upload_attempts += 1
            check(self.upload_attempts < 12, "Upload request budget exceeded")
        headers = {"Accept": "application/json"}
        if session:
            headers["x-session-id"] = session
        # Cookie-free by design: authentication must be the actual returned mobile session.
        self.http.cookies.clear()
        url = self.base + "/api/trpc/" + procedure
        if query:
            response = self.http.get(url, params={"input": json.dumps({"json": payload})}, headers=headers, timeout=30, allow_redirects=False)
        else:
            response = self.http.post(url, json={"json": payload}, headers=headers, timeout=30, allow_redirects=False)
        try:
            body = response.json()
        except ValueError:
            raise VerificationFailure(procedure + " did not return a JSON RPC response") from None
        if error:
            check(response.status_code >= 400 and isinstance(body.get("error"), dict), procedure + " unexpectedly succeeded")
            detail = body["error"].get("json", body["error"])
            code = detail.get("data", {}).get("code")
            check(code != "TOO_MANY_REQUESTS" and response.status_code != 429, "Rate limiting masked a validation assertion")
            return code, response.status_code
        check(response.ok and "result" in body and "error" not in body, procedure + " failed")
        data = body["result"]["data"]
        return data.get("json", data) if isinstance(data, dict) else data

    def download(self, session, key, expected, mime):
        opened = self.rpc("operationsFiles.open", {"key": key}, session, query=True)
        check(isinstance(opened, dict) and isinstance(opened.get("url"), str), "Missing authorized download URL")
        parsed = isolated_url(opened["url"], "Returned download URL")
        check(parsed.port != urlsplit(self.base).port, "Expected independent fake storage provider")
        check(parsed.path.startswith("/isolated-file/") and len(parsed.path.rsplit("/", 1)[-1]) == 36,
              "Expected harness short-lived signed download route")
        # Never send the application's session credential to a storage provider.
        self.http.cookies.clear()
        response = self.http.get(opened["url"], timeout=30, allow_redirects=False)
        check(response.status_code == 200, "Authorized isolated download failed")
        check(response.content == expected, "Downloaded attachment bytes changed or were overwritten")
        check(response.headers.get("Content-Type", "").split(";", 1)[0] == mime, "Downloaded MIME is not canonical")
        check("no-store" in response.headers.get("Cache-Control", ""), "Private test download must not be cached")


def main():
    base = guard()  # All network and DB work must follow every isolation check.
    before = snapshot()
    check(len(before["actors"]) == 1, "Expected exactly one externally seeded synthetic login account")
    actor = before["actors"][0]
    check(actor["isActive"] == 1 and actor["role"] == "admin", "Synthetic seed account must be active admin")
    client = Client(base)
    expected = {}
    run_id = uuid.uuid4().hex[:12]
    try:
        login = client.rpc("auth.login", {"username": "operations-ui-test", "password": "Sultan-Test-Only-2026!"})
        check(login.get("success") is True and login.get("user", {}).get("id") == actor["id"], "Real login returned an unexpected actor")
        session = login.get("sessionId")
        check(isinstance(session, str) and bool(session), "Real login did not return a mobile session credential")
        print("[pdf-e2e] Real isolated login succeeded; credentials omitted", flush=True)

        first_key = None
        first_bytes = None
        cases = [
            ("plain.pdf", "application/pdf", valid_pdf("plain PDF"), "application/pdf", "pdf"),
            ("mobile-camera.PDF", "image/jpeg", valid_pdf("BOM and whitespace PDF", b"\xef\xbb\xbf \t\r\n"), "application/pdf", "pdf"),
            ("mobile-binary.PDF", "application/octet-stream", valid_pdf("whitespace PDF", b" \t\r\n"), "application/pdf", "pdf"),
            ("legacy-image.png", "image/png", tiny_png(), "image/png", "png"),
        ]
        for suffix, supplied_mime, content, canonical_mime, extension in cases:
            name = "isolated-" + run_id + "-" + suffix
            uploaded = client.rpc("operationsFiles.upload", {"name": name, "mime": supplied_mime, "base64": base64.b64encode(content).decode("ascii")}, session)
            key = uploaded.get("key", "")
            check(key.startswith(f"private/operations/{actor['id']}/") and key.endswith("." + extension), "Upload did not use the canonical private key")
            check(key not in expected and ".." not in key, "Upload reused a private object key")
            check(uploaded.get("name") == name and uploaded.get("mime") == canonical_mime and uploaded.get("size") == len(content), "Upload metadata was not canonical or byte-accurate")
            expected[key] = {"file_key": key, "owner_id": actor["id"], "name": name, "mime": canonical_mime, "byte_count": len(content)}
            client.download(session, key, content, canonical_mime)
            if first_key is None:
                first_key, first_bytes = key, content
        # Re-open the first PDF after the subsequent PDF/image uploads, proving no overwrite.
        client.download(session, first_key, first_bytes, "application/pdf")
        print("[pdf-e2e] Plain/mobile PDFs and legacy PNG preserved exact bytes and canonical private metadata", flush=True)

        oversized = valid_pdf("oversized PDF")
        oversized += b" " * (10 * 1024 * 1024 + 1 - len(oversized))
        negatives = [
            ("html-prefix.pdf", b"<!doctype html><html>%PDF-1.4\nnot a PDF</html>"),
            ("wrong-header.PDF", b"%PDF-not-a-version\nnot a PDF\n%%EOF\n"),
            ("empty.pdf", b""),
            ("oversize.pdf", oversized),
        ]
        for name, content in negatives:
            code, status = client.rpc("operationsFiles.upload", {"name": "isolated-" + run_id + "-" + name, "mime": "application/pdf", "base64": base64.b64encode(content).decode("ascii")}, session, error=True)
            check(status not in (401, 403) and code not in ("UNAUTHORIZED", "FORBIDDEN"), "Authentication masked content rejection")
        code, status = client.rpc("operationsFiles.upload", {"name": "unauthenticated.pdf", "mime": "application/pdf", "base64": base64.b64encode(first_bytes).decode("ascii")}, error=True)
        check(status == 401 and code == "UNAUTHORIZED", "Unauthenticated upload was not denied by authentication")
        code, status = client.rpc("operationsFiles.open", {"key": first_key}, query=True, error=True)
        check(status == 401 and code == "UNAUTHORIZED", "Unauthenticated open was not denied by authentication")
        print("[pdf-e2e] HTML/header/empty/oversize uploads rejected; unauthenticated upload/open denied", flush=True)
    finally:
        after = snapshot()
        check(before["business"] == after["business"], "Operations documents/events/movements or other business tables changed")
        previous = {row["file_key"]: row for row in before["files"]}
        current = {row["file_key"]: row for row in after["files"]}
        check(all(current.get(key) == row for key, row in previous.items()), "A pre-existing file metadata row changed or disappeared")
        added = {key: row for key, row in current.items() if key not in previous}
        check(set(added) == set(expected), "Rejected/unauthenticated upload created metadata, or successful metadata is missing")
        for key, metadata in expected.items():
            check(all(added[key].get(field) == value for field, value in metadata.items()), "Persisted attachment metadata is incorrect")
        client.http.close()
    print("[pdf-e2e] PASS: 4 private attachments; 9 upload attempts; unchanged business tables and prior file metadata", flush=True)


if __name__ == "__main__":
    try:
        main()
    except VerificationFailure as error:
        print("[pdf-e2e] FAIL: " + str(error), file=sys.stderr)
        sys.exit(1)
    except Exception as error:
        # Exception messages can contain connection strings or signed download URLs.
        print("[pdf-e2e] FAIL: unexpected " + type(error).__name__ + "; private details omitted", file=sys.stderr)
        sys.exit(1)
