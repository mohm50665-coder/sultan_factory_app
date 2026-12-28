#!/usr/bin/env python3
"""Offline Chromium check of the actual shared attachment reader; no app data or API calls."""
import base64
import json
import subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]

def main():
    built = subprocess.run([
        str(ROOT / "node_modules/.bin/esbuild"), "lib/attachment-upload.ts",
        "--bundle", "--platform=browser", "--format=iife", "--global-name=AttachmentReader",
    ], cwd=ROOT, capture_output=True, text=True, check=True)
    original = b"\xef\xbb\xbf \r\n%PDF-1.4\n% original binary \x00\xff\n%%EOF\n"
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path="/usr/bin/chromium", headless=True, args=["--no-sandbox"])
        page = browser.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.set_content('<!doctype html><html><body><input type="file" accept="application/pdf"></body></html>')
        page.add_script_tag(content=built.stdout)
        page.locator("input").set_input_files({"name": "تصميم.PDF", "mimeType": "application/octet-stream", "buffer": original})
        result = page.evaluate("""async () => {
          const file = document.querySelector('input').files[0];
          let fetches = 0;
          window.fetch = async () => { fetches++; throw new Error('Must not fetch the File URL'); };
          const prepared = await AttachmentReader.readAttachmentUpload({
            uri: 'blob:not-refetched', name: file.name, size: file.size, mimeType: 'image/jpeg', file,
          });
          return {prepared, fetches, size: file.size};
        }""")
        assert result["prepared"]["name"] == "تصميم.PDF"
        assert result["prepared"]["mime"] == "application/pdf"
        assert base64.b64decode(result["prepared"]["base64"]) == original
        assert result["fetches"] == 0 and result["size"] == len(original)
        rejected = page.evaluate("""async () => {
          window.fetch = async () => new Response('not a document', {status: 404});
          try { await AttachmentReader.readAttachmentUpload({uri:'file:missing', name:'missing.pdf'}); return false; }
          catch (error) { return error.message === 'تعذرت قراءة الملف المحلي'; }
        }""")
        assert rejected, "Failed HTTP response must not be read/uploaded as PDF"
        assert not errors, json.dumps(errors)
        browser.close()
    print('[attachment-browser] PASS: native web File + actual FileReader; exact original bytes, uppercase PDF, misleading MIME; no refetch, no app requests, no page errors', flush=True)

if __name__ == '__main__':
    main()
