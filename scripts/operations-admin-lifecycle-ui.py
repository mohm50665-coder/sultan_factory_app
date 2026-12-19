"""Exercise administrative deletion/disable/restore in real Preview with isolated API/storage.

Run only through manus-webdev-test; this test never calls the factory API.
"""
import json
import os
import re
import shutil
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

base = os.environ.get("MANUS_WEBDEV_TEST_BASE_URL", "")
preview = sys.argv[1].rstrip("/") if len(sys.argv) > 1 else ""
api, origin = urlparse(base), urlparse(preview)
if os.environ.get("MANUS_WEBDEV_TEST_ACTIVE") != "1" or api.hostname not in ("127.0.0.1", "localhost") or api.port in (3000, 8081):
    raise SystemExit("Refusing requests outside isolated API harness")
if os.environ.get("MANUS_WEBDEV_TEST_STORAGE_ISOLATED") != "1":
    raise SystemExit("The API storage boundary must be isolated")
if not origin.hostname or not origin.hostname.startswith("8328-") or not origin.hostname.endswith(".manus.computer"):
    raise SystemExit("Provide the managed Preview origin from project config")
expected_host = origin.hostname.replace("8328-", "3000-", 1)
requests, results, headers_by_action, errors = {}, {}, {}, []

def route_api(route):
    requested = urlparse(route.request.url)
    assert requested.hostname == expected_host, "Never route to a different API host"
    target = base + requested.path + ("?" + requested.query if requested.query else "")
    headers = {k: v for k, v in route.request.headers.items() if k.lower() not in ("host", "cookie", "content-length")}
    response = route.fetch(url=target, headers=headers)
    if requested.path == "/api/trpc/operations.command":
        command = route.request.post_data_json["json"]
        action = command["action"]
        requests.setdefault(action, []).append(command)
        headers_by_action[action] = headers
        body = response.json()
        if body.get("result"):
            results.setdefault(action, []).append(body["result"]["data"]["json"])
        else:
            print("Isolated command error: " + json.dumps(body, ensure_ascii=False), flush=True)
    route.fulfill(response=response)

def login(page, username):
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(preview + "/login")
    page.get_by_placeholder("أدخل اسم المستخدم").fill(username)
    page.get_by_placeholder("أدخل كلمة المرور").fill("Sultan-Test-Only-2026!")
    page.get_by_text("تسجيل الدخول", exact=True).click()
    expect(page.get_by_role("button", name="أمر إنتاج", exact=True)).to_be_visible(timeout=30000)

def choose(page, label, value):
    page.get_by_role("button", name=label, exact=True).first.click()
    page.get_by_role("button", name=value, exact=True).first.click()

def sign(page):
    page.get_by_role("button", name="رسم التوقيع", exact=True).first.click()
    pad = page.get_by_text("وقّع هنا بإصبعك أو مؤشر الفأرة", exact=True).locator("..")
    pad.scroll_into_view_if_needed()
    box = pad.bounding_box()
    assert box
    page.mouse.move(box["x"] + 25, box["y"] + 40)
    page.mouse.down()
    page.mouse.move(box["x"] + 130, box["y"] + 65, steps=12)
    page.mouse.up()
    page.get_by_text("اعتماد التوقيع", exact=True).click()

def write_pdf(path):
    stream = b"BT /F1 18 Tf 32 120 Td (Isolated lifecycle test) Tj ET"
    objects = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>", b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 180] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>", b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream"]
    document, offsets = b"%PDF-1.4\n", [0]
    for index, content in enumerate(objects, 1):
        offsets.append(len(document))
        document += str(index).encode() + b" 0 obj\n" + content + b"\nendobj\n"
    xref = len(document)
    document += b"xref\n0 6\n0000000000 65535 f \n"
    for offset in offsets[1:]:
        document += f"{offset:010d} 00000 n \n".encode()
    document += f"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    path.write_bytes(document)

def snapshot(context, headers):
    response = context.request.get(base + "/api/trpc/operations.snapshot?input=%7B%22json%22%3A%7B%7D%7D", headers=headers)
    assert response.ok
    return response.json()["result"]["data"]["json"]

def create_order(page, pdf, first=False):
    page.goto(preview + "/operations/orders")
    page.get_by_role("button", name="أمر إنتاج جديد", exact=True).click()
    choose(page, "نوع أمر الإنتاج", "عينة")
    page.get_by_label("بحث عن منتج محفوظ", exact=True).fill("عينة")
    page.get_by_role("button", name="المنتج المحفوظ", exact=True).click()
    page.get_by_role("button", name=re.compile(r"^عينة اختبار المسار · M · أبيض")).click()
    if first:
        choose(page, "نوع المنتج", "رياضي")
        page.get_by_label("رقم اللون", exact=True).fill("0012")
        for index, (name, percentage) in enumerate((("قطن ممشط", 80), ("نايلون", 15), ("اسباندكس 70/40", 5)), 1):
            if index > 1:
                page.get_by_role("button", name="إضافة نوع خيط", exact=True).click()
            choose(page, f"نوع الخيط {index}", name)
            page.get_by_label(f"النسبة المئوية {index}", exact=True).fill(str(percentage))
    page.get_by_label("زوج", exact=True).fill("24")
    page.get_by_label("تاريخ الاستلام المطلوب", exact=True).fill("2026-12-23")
    page.get_by_label("وقت الاستلام المطلوب", exact=True).fill("15:30")
    page.get_by_label("اسم العميل", exact=True).fill("عميل اختبار الإدارة المعزول")
    page.get_by_label("رقم الجوال", exact=True).fill("0500000000")
    with page.expect_file_chooser() as selected:
        page.get_by_role("button", name="من الجهاز", exact=True).click()
    selected.value.set_files(str(pdf))
    expect(page.get_by_role("button", name=pdf.name, exact=True)).to_be_visible(timeout=30000)
    sign(page)
    with page.expect_response(lambda response: "/api/trpc/operations.command" in response.url, timeout=30000):
        page.get_by_role("button", name="حفظ وإرسال أمر الإنتاج", exact=True).click()
    expect(page.get_by_text("طلب المواد الخام اختياري", exact=False)).to_be_visible(timeout=30000)
    return results["order.submit"][-1]["record"]

def manage(page, record, action, reason, state=None):
    page.goto(preview + "/operations/orders")
    page.get_by_role("button", name="حذف أو تعطيل عمل", exact=True).click()
    if state:
        choose(page, "حالة الأعمال", state)
    page.get_by_label("بحث في الأعمال", exact=True).fill(record["reference"])
    page.get_by_role("button", name="العمل المطلوب إدارته", exact=True).click()
    page.get_by_role("button", name=re.compile(re.escape(record["reference"]))).click()
    choose(page, "الإجراء الإداري", action)
    page.get_by_label("سبب الحذف أو التعطيل", exact=True).fill(reason)
    sign(page)
    action_count = sum(len(value) for key, value in requests.items() if key.startswith("record."))
    page.get_by_role("button", name="مراجعة الإجراء", exact=True).click()
    assert action_count == sum(len(value) for key, value in requests.items() if key.startswith("record.")), "Review must never write"
    confirmation = {"حذف العمل غير المنفذ": "تأكيد حذف العمل غير المنفذ", "تعطيل العمل مع حفظ آثاره": "تأكيد تعطيل العمل مع حفظ آثاره", "إعادة تفعيل العمل": "تأكيد إعادة تفعيل العمل"}[action]
    with page.expect_response(lambda response: "/api/trpc/operations.command" in response.url, timeout=30000):
        page.get_by_role("button", name=confirmation, exact=True).click()
    expected_action = {"حذف العمل غير المنفذ": "record.delete", "تعطيل العمل مع حفظ آثاره": "record.disable", "إعادة تفعيل العمل": "record.restore"}[action]
    assert results.get(expected_action), "Administrative command did not succeed"
    return results[expected_action][-1]["record"]

with TemporaryDirectory(prefix="operations-admin-ui-") as fixture_dir, sync_playwright() as p:
    pdf = Path(fixture_dir) / "order-product-design-test.pdf"
    write_pdf(pdf)
    bundled = Path(p.chromium.executable_path)
    executable = str(bundled) if bundled.exists() else (shutil.which("chromium") or shutil.which("chromium-browser") or shutil.which("google-chrome"))
    browser = p.chromium.launch(headless=True, executable_path=executable, args=["--no-sandbox"])
    context = browser.new_context(viewport={"width": 390, "height": 844})
    context.route("**/api/**", route_api)
    page = context.new_page()
    login(page, "operations-ui-test")
    first = create_order(page, pdf, first=True)
    deleted = manage(page, first, "حذف العمل غير المنفذ", "حذف أمر اختبار لم يبدأ تنفيذه")
    assert deleted["data"]["adminLifecycle"]["state"] == "deleted"
    assert deleted["status"] == first["status"] and deleted["reference"] == first["reference"]
    page.goto(preview + "/operations/orders")
    expect(page.get_by_role("button", name="حذف أو تعطيل عمل", exact=True)).to_be_visible(timeout=20000)
    expect(page.get_by_text(first["reference"], exact=True)).to_have_count(0)
    page.get_by_role("button", name="حذف أو تعطيل عمل", exact=True).click()
    choose(page, "حالة الأعمال", "المحذوفة")
    page.get_by_label("بحث في الأعمال", exact=True).fill(first["reference"])
    page.get_by_role("button", name="العمل المطلوب إدارته", exact=True).click()
    expect(page.get_by_role("button", name=re.compile(re.escape(first["reference"])))).to_be_visible()
    page.get_by_role("button", name=re.compile(re.escape(first["reference"])) ).click()
    expect(page.get_by_text("حذف أمر اختبار لم يبدأ تنفيذه", exact=False).first).to_be_visible()
    Path(".webdev/validation").mkdir(parents=True, exist_ok=True)
    page.screenshot(path=".webdev/validation/admin-deleted-order-mobile.png", full_page=True)
    second = create_order(page, pdf)
    assert second["reference"] != first["reference"] and second["id"] != first["id"]
    production = browser.new_context(viewport={"width": 390, "height": 844})
    production.route("**/api/**", route_api)
    director = production.new_page()
    login(director, "order-ui-production")
    director.get_by_role("button", name="الإنتاج", exact=True).click()
    expect(director.get_by_role("button", name="حذف أو تعطيل عمل", exact=True)).to_have_count(0)
    director.get_by_role("button", name="عهدة الإنتاج والمواد الخام", exact=True).click()
    director.get_by_role("button", name="استلام أمر الإنتاج", exact=True).click()
    sign(director)
    director.get_by_role("button", name="تأكيد استلام أمر الإنتاج", exact=True).click()
    execute = director.get_by_role("button", name=f"تنفيذ الأمر {second['reference']}", exact=True)
    expect(execute).to_be_enabled(timeout=20000)
    execute.click()
    choose(director, "الماكينة", "RB1")
    choose(director, "الوردية", "صباحية")
    sign(director)
    director.get_by_role("button", name="بدء المنتجات المحددة الآن", exact=True).click()
    expect(director.get_by_role("button", name="حفظ الكميات وإنهاء التشغيل الآن", exact=True)).to_be_visible(timeout=20000)
    director.get_by_role("button", name="إخفاء البدء", exact=True).click()
    director.get_by_label("زوج", exact=True).nth(0).fill("12")
    director.get_by_label("الهدر بالجرام", exact=True).fill("0")
    sign(director)
    with director.expect_response(lambda response: "/api/trpc/operations.command" in response.url, timeout=30000):
        director.get_by_role("button", name="حفظ الكميات وإنهاء التشغيل الآن", exact=True).click()
    expect(director.get_by_role("button", name="تعديل الكميات والمكونات قبل الإرسال", exact=True)).to_be_visible(timeout=20000)
    before = snapshot(context, headers_by_action["order.submit"])
    batch = results["batch.finish"][-1]["record"]
    assert batch["data"]["firstPairs"] == 12
    disabled = manage(page, second, "تعطيل العمل مع حفظ آثاره", "إيقاف المتابعة مع حفظ الإنتاج السابق")
    assert disabled["data"]["adminLifecycle"]["state"] == "disabled"
    after = snapshot(context, headers_by_action["order.submit"])
    assert after["movements"] == before["movements"]
    assert next(row for row in after["records"] if row["id"] == batch["id"]) == batch
    assert [event for event in after["events"] if event["action"] not in ("record.disable",)] == before["events"]
    director.goto(preview + "/operations/production")
    expect(director.get_by_role("button", name="حذف أو تعطيل عمل", exact=True)).to_have_count(0)
    expect(director.get_by_role("button", name="تعديل الكميات والمكونات قبل الإرسال", exact=True)).to_have_count(0)
    denied = production.request.post(base + "/api/trpc/operations.command", headers=headers_by_action["batch.finish"], data={"json": {"action":"batch.finish", "key":"isolated-ui-disabled-batch", "id":batch["id"], "version":batch["version"], "data": requests["batch.finish"][-1]["data"]}})
    assert not denied.ok and re.search("معطل|محذوف|إداري", denied.text()), "Direct API must not bypass disabled ancestor"
    forbidden = production.request.post(base + "/api/trpc/operations.command", headers=headers_by_action["batch.finish"], data={"json":{"action":"record.disable", "key":"isolated-ui-not-admin", "id":batch["id"], "version":batch["version"], "data":{"reason":"محاولة غير مخولة", "signature":requests["batch.finish"][-1]["data"]["signature"]}}})
    assert not forbidden.ok, "Only admin may disable any work"
    restored = manage(page, disabled, "إعادة تفعيل العمل", "السماح باستكمال الإنتاج السابق", "المعطلة")
    assert restored["data"]["adminLifecycle"]["state"] == "active"
    director.goto(preview + "/operations/production")
    expect(director.get_by_role("button", name="تعديل الكميات والمكونات قبل الإرسال", exact=True)).to_be_visible(timeout=20000)
    page.set_viewport_size({"width":1366,"height":768})
    page.screenshot(path=".webdev/validation/admin-restored-order-desktop.png", full_page=True)
    assert not errors, json.dumps(errors, ensure_ascii=False)
    print(json.dumps({"actualManagedPreview":True,"adminDeleteUnexecutedOrder":True,"deletedOrderNotOperational":True,"deletedAuditPreserved":True,"referenceNotReused":True,"adminDisableExecutedOrder":True,"batchQuantitiesAndMovementsUnchanged":True,"historyPreserved":True,"reviewNeverWrites":True,"disabledAncestorBlockedByApi":True,"nonAdminCannotManage":True,"signedRestoreWorks":True,"allApiRequestsIsolated":True,"externalStorageIsolated":True,"runtimeErrors":0,"factoryWrites":0}, ensure_ascii=False), flush=True)
    browser.close()
