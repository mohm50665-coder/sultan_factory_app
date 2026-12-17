"""Managed Preview interaction; EVERY API request is routed to an isolated server."""
import json
import os
import re
import shutil
import sys
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

base = os.environ.get("MANUS_WEBDEV_TEST_BASE_URL", "")
preview = sys.argv[1].rstrip("/") if len(sys.argv) > 1 else ""
api, origin = urlparse(base), urlparse(preview)
if os.environ.get("MANUS_WEBDEV_TEST_ACTIVE") != "1" or api.hostname not in ("127.0.0.1", "localhost") or api.port in (3000, 8081):
    raise SystemExit("Refusing any request outside isolated API harness")
if not origin.hostname or not origin.hostname.startswith("8328-") or not origin.hostname.endswith(".manus.computer"):
    raise SystemExit("Use the actual managed Preview origin from project config")
fixture = json.loads(Path("/tmp/order-tracking-ui-fixture.json").read_text())
order = fixture["order"]
expected_host = origin.hostname.replace("8328-", "3000-", 1)
errors, transfers, snapshots = [], [], []

def route_api(route):
    requested = urlparse(route.request.url)
    assert requested.hostname == expected_host, "Unexpected API destination"
    headers = {k: v for k, v in route.request.headers.items() if k.lower() not in ("host", "cookie", "content-length")}
    response = route.fetch(url=base + requested.path + ("?" + requested.query if requested.query else ""), headers=headers)
    if requested.path == "/api/trpc/operations.command":
        payload = route.request.post_data_json
        if payload.get("json", {}).get("action") == "stock.transfer":
            body = response.json()
            assert body.get("result"), json.dumps(body)
            result = body["result"]["data"]["json"]
            transfers.append(result)
    route.fulfill(response=response)

def login(page, username, home_button):
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(preview + "/login")
    page.get_by_placeholder("أدخل اسم المستخدم").fill(username)
    page.get_by_placeholder("أدخل كلمة المرور").fill("Sultan-Test-Only-2026!")
    page.get_by_text("تسجيل الدخول", exact=True).click()
    expect(page.get_by_role("button", name=home_button, exact=True)).to_be_visible(timeout=30000)

def draw(page):
    page.get_by_role("button", name="رسم التوقيع", exact=True).first.click()
    pad = page.get_by_text("وقّع هنا بإصبعك أو مؤشر الفأرة", exact=True).locator("..")
    pad.scroll_into_view_if_needed()
    box = pad.bounding_box()
    assert box
    page.mouse.move(box["x"] + 25, box["y"] + 35)
    page.mouse.down()
    page.mouse.move(box["x"] + 140, box["y"] + 65, steps=12)
    page.mouse.up()
    page.get_by_text("اعتماد التوقيع", exact=True).click()
    expect(page.get_by_text("التوقيع الإلكتروني · محفوظ مع الإجراء", exact=False).first).to_be_visible()

with sync_playwright() as p:
    bundled = Path(p.chromium.executable_path)
    executable = str(bundled) if bundled.exists() else (shutil.which("chromium") or shutil.which("chromium-browser") or shutil.which("google-chrome"))
    browser = p.chromium.launch(headless=True, executable_path=executable, args=["--no-sandbox"])
    storage_context = browser.new_context(viewport={"width": 390, "height": 844})
    storage_context.route("**/api/**", route_api)
    page = storage_context.new_page()
    login(page, "tracking-storage", "مراحل التصنيع")
    page.get_by_role("button", name="مراحل التصنيع", exact=True).click()
    expect(page.get_by_text("رقم الطلب: " + order["reference"], exact=True).first).to_be_visible(timeout=30000)
    expect(page.get_by_text(re.compile("^تاريخ الطلب:" )).first).to_be_visible()
    assert page.get_by_role("button", name="التحويل النهائي للعبوات المحددة إلى المخزون", exact=True).count() == 2
    Path(".webdev/validation").mkdir(parents=True, exist_ok=True)
    page.screenshot(path=".webdev/validation/order-tracking-storage-before.png", full_page=True)
    director_context = browser.new_context(viewport={"width": 1366, "height": 768})
    director_context.route("**/api/**", route_api)
    director = director_context.new_page()
    login(director, "tracking-director", "أمر إنتاج")
    director.get_by_role("button", name="أمر إنتاج", exact=True).click()
    expect(director.get_by_text("رقم الطلب: " + order["reference"], exact=True).first).to_be_visible()
    assert director.get_by_text(re.compile("الحالة: منتهي")).count() == 0
    for i in range(2):
        page.get_by_role("button", name="تحديد جميع العبوات غير المحولة", exact=True).first.click()
        page.get_by_role("button", name="أؤكد تركيب الملصقات فعليًا على العبوات المحددة", exact=True).first.click()
        draw(page)
        page.get_by_role("button", name="التحويل النهائي للعبوات المحددة إلى المخزون", exact=True).first.click()
        expect(page.get_by_role("button", name="التحويل النهائي للعبوات المحددة إلى المخزون", exact=True)).to_have_count(1 - i, timeout=30000)
        assert len(transfers) == i + 1
        transferred = transfers[-1]
        assert transferred["record"]["status"] == "stored"
        assert transferred["record"]["data"]["orderNumber"] == order["reference"]
        assert transferred["record"]["data"]["orderDate"] == order["createdAt"]
        assert not any(r["kind"] == "production_order" for r in transferred["snapshot"]["records"]), "Worker must not receive private parent"
        director.goto(preview + "/operations/orders")
        expect(director.get_by_text("رقم الطلب: " + order["reference"], exact=True).first).to_be_visible(timeout=30000)
        if i == 0:
            assert director.get_by_text(re.compile("الحالة: منتهي")).count() == 0, "Partial entry cannot close the order"
    expect(director.get_by_text(re.compile("الحالة: منتهي")).first).to_be_visible(timeout=30000)
    expect(director.get_by_role("button", name="إعادة إرسال وإشعار المستلم", exact=True)).to_be_disabled()
    expect(director.get_by_role("button", name="تعديل الأمر", exact=True)).to_be_disabled()
    expect(director.get_by_text(re.compile("وقت إنهاء الطلب:")).first).to_be_visible()
    director.screenshot(path=".webdev/validation/order-tracking-completed.png", full_page=True)
    assert not errors, json.dumps(errors)
    print(json.dumps({"actualManagedPreview": True, "allApiRequestsIsolated": True, "workerSeesOriginalNumberAndDateWithoutParent": True, "partialEntryKeepsOrderOpen": True, "fullEntryShowsCompleted": True, "twoTransfersOnce": True, "runtimeErrors": 0, "factoryWrites": 0}, ensure_ascii=False))
    browser.close()
