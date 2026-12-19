"""Exercise yarn and raw-material request workflow in real Preview with isolated API/storage.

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

# The end-to-end flow is added after the material UI labels are finalized.

from datetime import datetime, timedelta, timezone

def material_requests_count():
    return sum(len(value) for key, value in requests.items() if key.startswith("yarn."))

def command_click(page, label):
    with page.expect_response(lambda response: "/api/trpc/operations.command" in response.url, timeout=30000):
        page.get_by_role("button", name=label, exact=True).first.click()

def load_materials(page):
    page.goto(preview + "/operations/production")
    page.get_by_role("button", name="عهدة الإنتاج والمواد الخام", exact=True).click()

def independent_deadline(sent_at):
    # Independent minute-by-minute check; production uses the TypeScript business-hours helper.
    zone = timezone(timedelta(hours=3))
    instant = datetime.fromisoformat(sent_at.replace("Z", "+00:00")).astimezone(zone)
    remaining = 8 * 60
    for _ in range(30 * 24 * 60):
        if instant.weekday() in (6, 0, 1, 2, 3) and 10 <= instant.hour < 19:
            remaining -= 1
        instant += timedelta(minutes=1)
        if not remaining:
            return instant
    raise AssertionError("Business-hours deadline did not converge")

def submit_materials(page, order, raw_only=False):
    load_materials(page)
    page.get_by_role("button", name=f"طلب مواد خام للأمر {order['reference']}", exact=True).click()
    choose(page, "محتوى طلب المواد", "مواد خام فقط" if raw_only else "خيوط ومواد خام")
    expect(page.get_by_role("button", name="أمر الإنتاج المرتبط", exact=True)).to_contain_text(order["reference"])
    if not raw_only:
        for label, value in (("اسم صنف الخيط 1", "قطن ممشط"), ("رقم صنف الخيط 1", "00100"), ("لون الخيط 1", "أبيض"), ("رقم لون الخيط 1", "00012"), ("كمية الخيط بالجرام 1", "1000")):
            page.get_by_label(label, exact=True).fill(value)
    page.get_by_label("اسم المادة الخام 1", exact=True).fill("عبوات تجهيز" if raw_only else "صناديق تغليف")
    page.get_by_label("رقم صنف المادة الخام 1", exact=True).fill("000M2" if raw_only else "000M1")
    page.get_by_label("كمية المادة الخام 1", exact=True).fill("3" if raw_only else "5")
    choose(page, "وحدة المادة الخام 1", "أخرى" if raw_only else "كرتون")
    if raw_only:
        page.get_by_label("اسم الوحدة الأخرى 1", exact=True).fill("عبوة")
    choose(page, "مدير المستودعات المستلم", "مدير مستودعات الاختبار")
    before = material_requests_count()
    review = page.get_by_role("button", name="مراجعة طلب المواد", exact=True)
    if review.is_enabled():
        review.click()
    else:
        expect(review).to_be_disabled()
    assert material_requests_count() == before
    page.get_by_label("ملاحظات الطلب والإجراءات", exact=True).fill("تأمين مواد خام فقط لهذا الأمر" if raw_only else "طلب تأمين الخيوط والصناديق لأمر الإنتاج المرفق")
    page.get_by_role("button", name="مراجعة طلب المواد", exact=True).click()
    assert material_requests_count() == before, "Review must not submit"
    sign(page)
    command_click(page, "تأكيد إرسال طلب المواد للمستودعات")
    expect(page.get_by_text("طلب خيوط الإنتاج والمواد الخام", exact=False).first).to_be_visible(timeout=20000)
    saved = results["yarn.submit"][-1]["record"]
    assert saved["status"] == "sent" and saved["assigneeId"] == 3
    assert saved["data"]["productionOrderId"] == order["id"]
    assert saved["data"]["orderNumber"] == order["reference"] and saved["data"]["orderDate"] == order["createdAt"]
    assert saved["data"]["productionManagerId"] == 2 and saved["data"]["warehouseManagerId"] == 3
    assert not saved["data"].get("attachments"), "A material photo is optional"
    deadline = datetime.fromisoformat(saved["data"]["supplyDeadlineAt"].replace("Z", "+00:00"))
    assert abs((deadline - independent_deadline(saved["data"]["sentAt"])).total_seconds()) <= 60
    return saved

def warehouse_accept(page, record):
    load_materials(page)
    before = material_requests_count()
    page.get_by_role("button", name="استلام طلب المواد", exact=True).first.click()
    assert material_requests_count() == before
    page.get_by_label("ملاحظات وإجراءات استلام المستودع", exact=True).first.fill("استلم المستودع الطلب وبدأ فحص توفر الأصناف")
    sign(page)
    command_click(page, "تأكيد استلام المستودع")
    accepted = results["yarn.warehouseReceive"][-1]["record"]
    assert accepted["id"] == record["id"] and accepted["status"] == "warehouse_received"
    assert accepted["data"]["warehouseReceivedBy"] == 3
    return accepted

def warehouse_reply(page, full=False):
    page.get_by_role("button", name="تجهيز طلب المواد", exact=True).first.click()
    choose(page, "حالة توفر الطلب", "متوفر كامل" if full else "متوفر جزئي")
    if not full:
        page.get_by_label("كمية صرف الخيط 1 بالجرام", exact=True).first.fill("400")
        page.get_by_label("كمية صرف المادة الخام 1", exact=True).first.fill("2")
        expect(page.get_by_label("تاريخ توفير النواقص", exact=True).first).to_have_value("")
        expect(page.get_by_label("وقت توفير النواقص", exact=True).first).to_have_value("")
        page.get_by_label("تاريخ توفير النواقص", exact=True).first.fill("2026-12-29")
        page.get_by_label("وقت توفير النواقص", exact=True).first.fill("16:45")
    page.get_by_label("ملاحظات التجهيز والرد", exact=True).first.fill("تم توفير كامل المتبقي وتسليمه للإنتاج" if full else "المتاح 400 جرام وكرتونان؛ طلب شراء النواقص وتأمينها في الموعد المحدد")
    sign(page)
    command_click(page, "تأكيد التجهيز وإرسال الرد للإنتاج")
    replied = results["yarn.issue"][-1]["record"]
    assert replied["status"] == ("issued" if full else "partial") and replied["assigneeId"] == 2
    return replied

def production_accept(page, final=False):
    load_materials(page)
    page.get_by_role("button", name="تم الاستلام", exact=True).first.click()
    before = material_requests_count()
    sign(page)
    confirm = page.get_by_role("button", name="تأكيد استلام الإنتاج وحفظ الملاحظات", exact=True).first
    if confirm.is_enabled():
        confirm.click()
        assert material_requests_count() == before, "Missing receipt notes must never reach API"
    else:
        expect(confirm).to_be_disabled()
    page.get_by_label("ملاحظات وإجراءات استلام الإنتاج", exact=True).first.fill("تم استلام كامل الأصناف ومطابقتها" if final else "استلمنا المتاح وطابقناه؛ متابعة الباقي حسب الموعد المدون")
    command_click(page, "تأكيد استلام الإنتاج وحفظ الملاحظات")
    received = results["yarn.receive"][-1]["record"]
    assert received["data"]["receivedBy"] == 2
    assert received["data"]["receivedResponseCount"] == received["data"]["responseCount"]
    return received

def failed_test(exc_type, value, traceback):
    for name in ("admin", "director", "warehouse"):
        page = globals().get(name)
        if not page:
            continue
        try:
            Path(f"/tmp/materials-{name}-failure.txt").write_text(page.locator("body").inner_text())
            page.screenshot(path=f"/tmp/materials-{name}-failure.png", full_page=True)
        except Exception:
            pass
    sys.__excepthook__(exc_type, value, traceback)

sys.excepthook = failed_test

with TemporaryDirectory(prefix="operations-materials-ui-") as fixture_dir, sync_playwright() as p:
    pdf = Path(fixture_dir) / "order-product-design-test.pdf"
    write_pdf(pdf)
    bundled = Path(p.chromium.executable_path)
    executable = str(bundled) if bundled.exists() else (shutil.which("chromium") or shutil.which("chromium-browser") or shutil.which("google-chrome"))
    browser = p.chromium.launch(headless=True, executable_path=executable, args=["--no-sandbox"])
    admin_context = browser.new_context(viewport={"width":390,"height":844})
    admin_context.route("**/api/**", route_api)
    admin = admin_context.new_page()
    login(admin, "operations-ui-test")
    order = create_order(admin, pdf, first=True)
    print("طلب اختبار مرتبط بأمر إنتاج فعلي في العزل", flush=True)
    production_context = browser.new_context(viewport={"width":390,"height":844})
    production_context.route("**/api/**", route_api)
    director = production_context.new_page()
    login(director, "order-ui-production")
    load_materials(director)
    director.get_by_role("button", name="استلام أمر الإنتاج", exact=True).click()
    sign(director)
    command_click(director, "تأكيد استلام أمر الإنتاج")
    expect(director.get_by_role("button", name=f"طلب مواد خام للأمر {order['reference']}", exact=True)).to_be_enabled(timeout=20000)
    mixed = submit_materials(director, order)
    assert len(mixed["data"]["lines"]) == len(mixed["data"]["materials"]) == 1
    assert mixed["data"]["lines"][0]["colorNumber"] == "00012"
    print("أُرسل طلب مختلط موقع، والمهلة مطابقة لدوام المستودعات", flush=True)
    warehouse_context = browser.new_context(viewport={"width":390,"height":844})
    warehouse_context.route("**/api/**", route_api)
    warehouse = warehouse_context.new_page()
    login(warehouse, "materials-ui-warehouse")
    warehouse_accept(warehouse, mixed)
    partial = warehouse_reply(warehouse)
    assert partial["data"]["lines"][0]["issuedGrams"] == 400
    assert partial["data"]["materials"][0]["issuedQuantity"] == 2
    assert partial["data"]["shortageDueAt"] == "2026-12-29T13:45:00.000Z"
    state = snapshot(admin_context, headers_by_action["order.submit"])
    purchase = next(row for row in state["records"] if row["kind"] == "purchase_request" and row["data"]["yarnRequestId"] == mixed["id"])
    assert purchase["data"]["productionOrderId"] == order["id"] and purchase["data"]["materials"][0]["unit"] == "كرتون"
    assert not state["movements"], "Receiving materials must never create finished-product warehouse stock"
    before_received = production_accept(director)
    assert before_received["status"] == "partial" and before_received["assigneeId"] == 3
    assert before_received["data"]["receivedGrams"] == 400
    assert before_received["data"]["materials"][0]["receivedQuantity"] == 2
    denied = production_context.request.post(base + "/api/trpc/operations.command", headers=headers_by_action["yarn.receive"], data={"json":{"action":"yarn.issue","key":"materials-ui-no-warehouse-bypass","id":before_received["id"],"version":before_received["version"],"data":{"mode":"full","notes":"محاولة ليست لمدير المستودع","signature":requests["yarn.receive"][-1]["data"]["signature"],"lines":[{"index":0,"issuedGrams":600}],"materials":[{"index":0,"issuedQuantity":3}]}}})
    assert not denied.ok, "Production cannot issue in place of the warehouse director"
    load_materials(warehouse)
    fulfilled = warehouse_reply(warehouse, full=True)
    assert fulfilled["data"]["responseCount"] == 2
    assert fulfilled["data"]["lines"][0]["issuedGrams"] == 1000
    assert fulfilled["data"]["materials"][0]["issuedQuantity"] == 5
    final = production_accept(director, final=True)
    assert final["status"] == "received"
    assert final["data"]["receivedGrams"] == 1000 and final["data"]["materials"][0]["receivedQuantity"] == 5
    Path(".webdev/validation").mkdir(parents=True, exist_ok=True)
    director.screenshot(path=".webdev/validation/materials-mixed-completed-mobile.png", full_page=True)
    print("اكتملت دورتا الجزئي والتكميلي بملاحظات الطرفين دون مضاعفة الصرف", flush=True)
    raw = submit_materials(director, order, raw_only=True)
    assert not raw["data"]["lines"] and raw["data"]["materials"][0]["otherUnit"] == "عبوة"
    warehouse_accept(warehouse, raw)
    warehouse_reply(warehouse, full=True)
    received_raw = production_accept(director, final=True)
    assert received_raw["status"] == "received" and received_raw["data"].get("receivedGrams",0) == 0
    state = snapshot(admin_context, headers_by_action["order.submit"])
    purchases = [row for row in state["records"] if row["kind"] == "purchase_request" and row["data"].get("yarnRequestId") == mixed["id"]]
    assert len(purchases) == 1 and purchases[0]["status"] == "fulfilled"
    assert not state["movements"]
    history = [event for event in state["events"] if event["recordId"] == mixed["id"]]
    assert [event["action"] for event in history].count("yarn.issue") == 2
    assert [event["action"] for event in history].count("yarn.receive") == 2
    assert len({event["key"] for event in history}) == len(history)
    director.set_viewport_size({"width":1366,"height":768})
    director.screenshot(path=".webdev/validation/materials-raw-completed-desktop.png", full_page=True)
    assert not errors, json.dumps(errors, ensure_ascii=False)
    print(json.dumps({"actualManagedPreview":True,"mixedRequestAndRawOnly":True,"optionalMaterialPhoto":True,"linkedOrderNumberAndDate":True,"yarnColorNumberLeadingZeroPreserved":True,"workingHoursDeadlineValidated":True,"warehouseReceiptBeforeIssue":True,"partialWithElectronicPromise":True,"singlePurchaseForShortage":True,"mandatoryNotesBeforeApi":True,"twoSignedProductionReceipts":True,"cumulativeQuantitiesNotDuplicated":True,"unitsNotMixedWithGrams":True,"assignedDirectorAuthority":True,"historyPreserved":True,"finishedStockUnchanged":True,"allApiRequestsIsolated":True,"externalStorageIsolated":True,"runtimeErrors":0,"factoryWrites":0}, ensure_ascii=False), flush=True)
    browser.close()
