"""Use the real managed Preview UI, routing API requests to an isolated real server only."""
import json
import os
import shutil
import sys
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

base = os.environ.get("MANUS_WEBDEV_TEST_BASE_URL", "")
preview = sys.argv[1].rstrip("/") if len(sys.argv) > 1 else ""
isolated = urlparse(base)
origin = urlparse(preview)
if os.environ.get("MANUS_WEBDEV_TEST_ACTIVE") != "1" or isolated.hostname not in ("127.0.0.1", "localhost") or isolated.port in (3000, 8081):
    raise SystemExit("Refusing requests outside isolated API harness")
if not origin.hostname or not origin.hostname.startswith("8328-") or not origin.hostname.endswith(".manus.computer"):
    raise SystemExit("Provide current managed Preview origin from project config")
expected_api = origin.hostname.replace("8328-", "3000-", 1)
with sync_playwright() as p:
    bundled = Path(p.chromium.executable_path)
    executable = str(bundled) if bundled.exists() else (shutil.which("chromium") or shutil.which("chromium-browser") or shutil.which("google-chrome"))
    browser = p.chromium.launch(headless=True, executable_path=executable, args=["--no-sandbox"])
    page = browser.new_page(viewport={"width": 390, "height": 844})
    seen = []
    forced_gateway_error = [False]
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    def isolated_api(route):
        requested = urlparse(route.request.url)
        seen.append({"host": requested.hostname, "path": requested.path})
        # Intercept ALL API calls before any request can reach the factory server.
        # Assert the corrected UI selected the declared API endpoint, not Preview.
        if requested.hostname != expected_api:
            route.fulfill(status=404, body="Not found", content_type="text/plain")
            return
        if requested.path == "/api/trpc/auth.login" and not forced_gateway_error[0]:
            forced_gateway_error[0] = True
            route.fulfill(status=404, body="Not found", content_type="text/plain")
            return
        target = base + requested.path + ("?" + requested.query if requested.query else "")
        headers = {k:v for k,v in route.request.headers.items() if k.lower() not in ("host", "cookie", "content-length")}
        response = route.fetch(url=target, headers=headers)
        route.fulfill(response=response)
    page.route("**/api/**", isolated_api)
    page.goto(preview + "/login")
    page.get_by_placeholder("أدخل اسم المستخدم").fill("operations-ui-test")
    page.get_by_placeholder("أدخل كلمة المرور").fill("Wrong-Test-Password")
    page.get_by_text("تسجيل الدخول", exact=True).click()
    expect(page.get_by_role("alert")).to_contain_text("تعذر الوصول إلى مسار الخدمة", timeout=20000)
    expect(page.get_by_placeholder("أدخل اسم المستخدم")).to_have_value("operations-ui-test")
    expect(page.get_by_placeholder("أدخل كلمة المرور")).to_have_value("Wrong-Test-Password")
    page.get_by_text("تسجيل الدخول", exact=True).click()
    expect(page.get_by_role("alert")).not_to_contain_text("تعذر الوصول إلى مسار الخدمة", timeout=20000)
    expect(page.get_by_role("alert")).to_be_visible()
    expect(page.get_by_placeholder("أدخل كلمة المرور")).to_have_value("Wrong-Test-Password")
    page.get_by_placeholder("أدخل كلمة المرور").fill("Sultan-Test-Only-2026!")
    page.get_by_text("تسجيل الدخول", exact=True).click()
    expect(page.get_by_role("button", name="أمر إنتاج", exact=True)).to_be_visible(timeout=30000)
    expect(page.get_by_role("button", name="المبيعات والتحصيل", exact=True)).to_be_visible()
    assert any(r["path"] == "/api/trpc/auth.login" for r in seen)
    assert all(r["host"] == expected_api for r in seen), "API request still sent to interface server"
    assert any(r["path"] == "/api/trpc/operations.snapshot" for r in seen)
    assert not errors, "Browser JavaScript errors: " + json.dumps(errors)
    Path(".webdev/validation").mkdir(parents=True, exist_ok=True)
    page.screenshot(path=".webdev/validation/managed-preview-login-fixed.png")
    print(json.dumps({"actualManagedPreview":True,"allApiRequestsIsolated":True,"gatewayErrorRetained":True,"wrongPasswordRetained":True,"loginSucceeded":True,"correctApiHost":True,"operationsSnapshot":True,"runtimeErrors":0,"factoryWrites":0}, ensure_ascii=False))
    browser.close()
