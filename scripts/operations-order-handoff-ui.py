"""Real managed Preview UI; all API calls routed to an isolated server, never the factory."""
import json
import os
import shutil
import sys
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

base = os.environ.get("MANUS_WEBDEV_TEST_BASE_URL", "")
preview = sys.argv[1].rstrip("/") if len(sys.argv) > 1 else ""
api, origin = urlparse(base), urlparse(preview)
if os.environ.get("MANUS_WEBDEV_TEST_ACTIVE") != "1" or api.hostname not in ("127.0.0.1", "localhost") or api.port in (3000, 8081):
    raise SystemExit("Refusing requests outside isolated API harness")
if not origin.hostname or not origin.hostname.startswith("8328-") or not origin.hostname.endswith(".manus.computer"):
    raise SystemExit("Provide the managed Preview origin returned by project config")
expected_host = origin.hostname.replace("8328-", "3000-", 1)
submits, errors, dispatch_errors = [], [], []

def route_api(route):
    requested = urlparse(route.request.url)
    assert requested.hostname == expected_host, "Incorrect API host"
    target = base + requested.path + ("?" + requested.query if requested.query else "")
    headers = {k: v for k, v in route.request.headers.items() if k.lower() not in ("host", "cookie", "content-length")}
    response = route.fetch(url=target, headers=headers)
    if requested.path == "/api/trpc/operations.command":
        payload = route.request.post_data_json
        if payload.get("json", {}).get("action") == "order.submit":
            body = response.json()
            if body.get("result"):
                submits.append(body["result"]["data"]["json"]["record"])
            else:
                dispatch_errors.append(body.get("error", {}))
                print("Isolated dispatch error: " + json.dumps(dispatch_errors[-1], ensure_ascii=False), flush=True)
    route.fulfill(response=response)

def login(page, username):
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(preview + "/login")
    page.get_by_placeholder("أدخل اسم المستخدم").fill(username)
    page.get_by_placeholder("أدخل كلمة المرور").fill("Sultan-Test-Only-2026!")
    page.get_by_text("تسجيل الدخول", exact=True).click()
    expect(page.get_by_role("button", name="أمر إنتاج", exact=True)).to_be_visible(timeout=30000)

with sync_playwright() as p:
    bundled = Path(p.chromium.executable_path)
    executable = str(bundled) if bundled.exists() else (shutil.which("chromium") or shutil.which("chromium-browser") or shutil.which("google-chrome"))
    browser = p.chromium.launch(headless=True, executable_path=executable, args=["--no-sandbox"])
    context = browser.new_context(viewport={"width": 390, "height": 844})
    context.route("**/api/**", route_api)
    page = context.new_page()
    login(page, "operations-ui-test")
    for width, height in [(390, 844), (768, 1024), (1366, 768)]:
        page.set_viewport_size({"width": width, "height": height})
        page.wait_for_timeout(350)
        first = page.get_by_role("button", name="أمر إنتاج", exact=True).bounding_box()
        second = page.get_by_role("button", name="الإنتاج", exact=True).bounding_box()
        assert first and second
        if not (first["y"] < second["y"] - 2 or (abs(first["y"] - second["y"]) < 2 and first["x"] > second["x"])):
            Path(".webdev/validation").mkdir(parents=True, exist_ok=True)
            page.screenshot(path=".webdev/validation/order-icon-diagnostic.png", full_page=True)
            raise AssertionError("Arabic icon order: " + json.dumps({"width": width, "order": first, "production": second, "grid": page.get_by_role("button", name="أمر إنتاج", exact=True).evaluate("el => ({direction: getComputedStyle(el.parentElement).direction, flex: getComputedStyle(el.parentElement).flexDirection})")}))
    page.set_viewport_size({"width": 390, "height": 844})
    page.get_by_role("button", name="أمر إنتاج", exact=True).click()
    page.get_by_role("button", name="أمر إنتاج جديد", exact=True).click()
    page.get_by_role("button", name="نوع أمر الإنتاج", exact=True).click()
    page.get_by_role("button", name="عينة", exact=True).click()
    page.get_by_label("اسم المنتج", exact=True).fill("عينة اختبار المسار")
    page.get_by_label("المقاس", exact=True).fill("M")
    page.get_by_label("اللون", exact=True).fill("أبيض")
    page.get_by_label("درزن", exact=True).fill("3")
    page.get_by_label("زوج", exact=True).fill("0")
    page.get_by_label("موعد التسليم — بتوقيت الرياض", exact=True).fill("2026-12-22T14:30")
    page.get_by_label("مدة التنفيذ بالساعات", exact=True).fill("48")
    page.get_by_label("تعليمات ومواصفات التنفيذ", exact=True).fill("تعليمات العينة كاملة لمدير الإنتاج")
    page.get_by_role("button", name="رسم التوقيع", exact=True).click()
    pad = page.get_by_text("وقّع هنا بإصبعك أو مؤشر الفأرة", exact=True).locator("..")
    pad.scroll_into_view_if_needed()
    box = pad.bounding_box()
    assert box
    page.mouse.move(box["x"] + 25, box["y"] + 40)
    page.mouse.down()
    page.mouse.move(box["x"] + 130, box["y"] + 65, steps=12)
    page.mouse.up()
    page.get_by_text("اعتماد التوقيع", exact=True).click()
    expect(page.get_by_text("التوقيع الإلكتروني · محفوظ مع الإجراء", exact=False)).to_be_visible()
    page.get_by_role("button", name="حفظ وإرسال أمر الإنتاج", exact=True).click()
    expect(page.get_by_text("طلب المواد الخام اختياري", exact=False)).to_be_visible(timeout=30000)
    assert len(submits) == 1
    saved = submits[0]
    assert saved["status"] == "sent" and saved["assigneeId"] == 2 and saved["data"]["orderKind"] == "sample"
    assert saved["data"]["pairs"] == 36
    expect(page.get_by_role("button", name=f"تنفيذ الأمر {saved['reference']}", exact=True)).to_be_visible()
    Path(".webdev/validation").mkdir(parents=True, exist_ok=True)
    page.screenshot(path=".webdev/validation/order-sample-saved-to-production.png", full_page=True)

    production_context = browser.new_context(viewport={"width": 390, "height": 844})
    production_context.route("**/api/**", route_api)
    director = production_context.new_page()
    login(director, "order-ui-production")
    director.get_by_role("button", name="الإنتاج", exact=True).click()
    director.get_by_role("button", name="عهدة الإنتاج والمواد الخام", exact=True).click()
    expect(director.get_by_text("تعليمات العينة كاملة لمدير الإنتاج", exact=False)).to_be_visible()
    director.get_by_role("button", name=f"طلب مواد خام للأمر {saved['reference']}", exact=True).click()
    expect(director.get_by_role("button", name="أمر الإنتاج المرتبط", exact=True)).to_contain_text(saved["reference"])
    director.get_by_role("button", name=f"تنفيذ الأمر {saved['reference']}", exact=True).click()
    expect(director.get_by_role("button", name="أمر الإنتاج", exact=True)).to_contain_text(saved["reference"], timeout=20000)
    expect(director.get_by_role("button", name="عهدة خيوط مستلمة مرتبطة", exact=True)).to_contain_text("إنتاج مباشر")
    director.get_by_role("button", name="الماكينة", exact=True).first.click()
    director.get_by_role("button", name="RB1", exact=True).click()
    director.get_by_role("button", name="الوردية", exact=True).first.click()
    director.get_by_role("button", name="صباحية", exact=True).click()
    assert not errors, json.dumps(errors)
    print(json.dumps({"actualManagedPreview": True, "allApiRequestsIsolated": True, "rtlIconOrderThreeSizes": True, "sampleSaveAndSendOnce": True, "fullDetailsInDirectorInbox": True, "optionalMaterialsPrefilled": True, "directExecutionOrderPrefilled": True, "runtimeErrors": 0, "factoryWrites": 0}, ensure_ascii=False))
    browser.close()
