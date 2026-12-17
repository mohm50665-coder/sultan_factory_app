"""Real managed Preview UI; all API calls routed to an isolated server, never the factory."""
import json
import os
import shutil
import sys
from tempfile import TemporaryDirectory
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

base = os.environ.get("MANUS_WEBDEV_TEST_BASE_URL", "")
preview = sys.argv[1].rstrip("/") if len(sys.argv) > 1 else ""
api, origin = urlparse(base), urlparse(preview)
if os.environ.get("MANUS_WEBDEV_TEST_ACTIVE") != "1" or api.hostname not in ("127.0.0.1", "localhost") or api.port in (3000, 8081):
    raise SystemExit("Refusing requests outside isolated API harness")
# The API harness must isolate storagePut/storageGet at the external storage boundary.
# Do not intercept operationsFiles.upload/auth/commands or substitute an upload response here.
if os.environ.get("MANUS_WEBDEV_TEST_STORAGE_ISOLATED") != "1":
    raise SystemExit("Isolate the API server's external storage dependency and set MANUS_WEBDEV_TEST_STORAGE_ISOLATED=1 before running this upload test")
if not origin.hostname or not origin.hostname.startswith("8328-") or not origin.hostname.endswith(".manus.computer"):
    raise SystemExit("Provide the managed Preview origin returned by project config")
expected_host = origin.hostname.replace("8328-", "3000-", 1)
submits, submit_requests, uploads, errors, dispatch_errors = [], [], [], [], []

def route_api(route):
    requested = urlparse(route.request.url)
    assert requested.hostname == expected_host, "Incorrect API host"
    target = base + requested.path + ("?" + requested.query if requested.query else "")
    headers = {k: v for k, v in route.request.headers.items() if k.lower() not in ("host", "cookie", "content-length")}
    response = route.fetch(url=target, headers=headers)
    if requested.path == "/api/trpc/operations.command":
        payload = route.request.post_data_json
        if payload.get("json", {}).get("action") == "order.submit":
            submit_requests.append(payload["json"])
            body = response.json()
            if body.get("result"):
                submits.append(body["result"]["data"]["json"]["record"])
            else:
                dispatch_errors.append(body.get("error", {}))
                print("Isolated dispatch error: " + json.dumps(dispatch_errors[-1], ensure_ascii=False), flush=True)
    if requested.path == "/api/trpc/operationsFiles.upload":
        payload = route.request.post_data_json["json"]
        assert payload["mime"] == "application/pdf" and payload["name"] == "order-product-design-test.pdf"
        body = response.json()
        assert body.get("result"), "Isolated upload failed: " + json.dumps(body, ensure_ascii=False)
        uploaded = body["result"]["data"]["json"]
        assert uploaded["key"].startswith("private/operations/")
        uploads.append(uploaded)
    route.fulfill(response=response)

def login(page, username):
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(preview + "/login")
    page.get_by_placeholder("أدخل اسم المستخدم").fill(username)
    page.get_by_placeholder("أدخل كلمة المرور").fill("Sultan-Test-Only-2026!")
    page.get_by_text("تسجيل الدخول", exact=True).click()
    expect(page.get_by_role("button", name="أمر إنتاج", exact=True)).to_be_visible(timeout=30000)

def write_test_pdf(path):
    """A tiny valid synthetic PDF, selected by the real device file picker."""
    stream = b"BT /F1 18 Tf 32 120 Td (Isolated production design test) Tj ET"
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 180] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
    ]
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

with TemporaryDirectory(prefix="order-design-ui-") as fixture_dir, sync_playwright() as p:
    pdf = Path(fixture_dir) / "order-product-design-test.pdf"
    write_test_pdf(pdf)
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
    expect(page.get_by_role("button", name="المقاس", exact=True)).to_contain_text("اختر من القائمة")
    page.get_by_role("button", name="المقاس", exact=True).click()
    page.get_by_role("button", name="FREE SIZE", exact=True).click()
    expect(page.get_by_role("button", name="المقاس", exact=True)).to_contain_text("FREE SIZE")
    page.get_by_role("button", name="المقاس", exact=True).click()
    page.get_by_role("button", name="M", exact=True).click()
    page.get_by_label("اسم اللون", exact=True).fill("أبيض")
    page.get_by_label("رقم اللون", exact=True).fill("0012")
    page.get_by_label("درزن", exact=True).fill("1.11")
    expect(page.get_by_label("زوج", exact=True)).to_have_value("23")
    page.get_by_label("زوج", exact=True).fill("13")
    expect(page.get_by_label("درزن", exact=True)).to_have_value("1.1")
    page.get_by_label("زوج", exact=True).fill("24")
    expect(page.get_by_label("درزن", exact=True)).to_have_value("2")
    page.get_by_label("درزن", exact=True).fill("3")
    expect(page.get_by_label("زوج", exact=True)).to_have_value("36")
    expected_composition = [
        {"name": "قطن ممشط", "percentage": 80},
        {"name": "نايلون", "percentage": 15},
        {"name": "اسباندكس 70/40", "percentage": 5},
    ]
    technical_summary = "المواصفات الفنية: قطن ممشط 80% + نايلون 15% + اسباندكس 70/40 5%"
    expect(page.get_by_role("button", name="نوع الخيط 1", exact=True)).to_contain_text("اختر من القائمة")
    expect(page.get_by_label("النسبة المئوية 1", exact=True)).to_have_value("")
    for index, component in enumerate(expected_composition, 1):
        if index > 1:
            page.get_by_role("button", name="إضافة نوع خيط", exact=True).click()
        page.get_by_role("button", name=f"نوع الخيط {index}", exact=True).click()
        page.get_by_role("button", name=component["name"], exact=True).click()
        expect(page.get_by_role("button", name=f"نوع الخيط {index}", exact=True)).to_contain_text(component["name"])
        expect(page.get_by_role("button", name="إغلاق", exact=True)).to_have_count(0)
        page.get_by_label(f"النسبة المئوية {index}", exact=True).fill(str(component["percentage"]))
    expect(page.get_by_text("مجموع النسب: 100%", exact=True)).to_be_visible()
    expect(page.get_by_text(technical_summary, exact=True)).to_be_visible()
    expect(page.locator('input[aria-label="المواصفات الفنية"], textarea[aria-label="المواصفات الفنية"]')).to_have_count(0)
    receipt_date = page.get_by_label("تاريخ الاستلام المطلوب", exact=True)
    receipt_time = page.get_by_label("وقت الاستلام المطلوب", exact=True)
    expect(receipt_date).to_have_attribute("type", "date")
    expect(receipt_time).to_have_attribute("type", "time")
    expect(receipt_date).to_have_value("")
    expect(receipt_time).to_have_value("")
    expect(page.get_by_label("مدة التنفيذ بالساعات", exact=True)).to_have_count(0)
    receipt_date.fill("2026-12-22")
    receipt_time.fill("14:30")
    page.get_by_role("button", name="مصدر الطلب", exact=True).click()
    page.get_by_role("button", name="تصنيع خاص / عميل", exact=True).click()
    page.get_by_label("اسم العميل", exact=True).fill("عميل عينة اختبار")
    page.get_by_label("الشخص المسؤول", exact=True).fill("مسؤول عميل العينة")
    page.get_by_label("رقم الجوال", exact=True).fill("0500000000")
    for removed_label in ("الجوال", "الاسم التجاري", "السجل التجاري", "الرقم الضريبي", "البريد الإلكتروني", "المسؤول عن الطلب"):
        expect(page.get_by_label(removed_label, exact=True)).to_have_count(0)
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
    expect(page.get_by_text("التصميم أو صورة المنتج إلزامي", exact=False)).to_be_visible()
    assert not submit_requests, "A missing attachment must not reach order.submit"
    expect(page.get_by_text("التصميم أو صورة المنتج — إلزامي", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="الكاميرا", exact=True)).to_be_enabled()
    with page.expect_file_chooser() as selected:
        page.get_by_role("button", name="من الجهاز", exact=True).click()
    selected.value.set_files(str(pdf))
    expect(page.get_by_role("button", name=pdf.name, exact=True)).to_be_visible(timeout=30000)
    assert len(uploads) == 1 and uploads[0]["mime"] == "application/pdf"
    page.get_by_label("النسبة المئوية 1", exact=True).fill("79")
    expect(page.get_by_text("مجموع النسب: 99%", exact=True)).to_be_visible()
    page.get_by_role("button", name="حفظ وإرسال أمر الإنتاج", exact=True).click()
    expect(page.get_by_text("مجموع نسب الخيوط يجب أن يساوي 100% بالضبط", exact=True)).to_be_visible()
    assert not submit_requests, "A 99% composition must be rejected before order.submit"
    expect(page.get_by_label("النسبة المئوية 1", exact=True)).to_have_value("79")
    expect(page.get_by_label("اسم المنتج", exact=True)).to_have_value("عينة اختبار المسار")
    expect(page.get_by_text("التوقيع الإلكتروني · محفوظ مع الإجراء", exact=False)).to_be_visible()
    page.get_by_label("النسبة المئوية 1", exact=True).fill("80")
    expect(page.get_by_text("مجموع النسب: 100%", exact=True)).to_be_visible()
    page.get_by_role("button", name="حفظ وإرسال أمر الإنتاج", exact=True).click()
    expect(page.get_by_text("طلب المواد الخام اختياري", exact=False)).to_be_visible(timeout=30000)
    assert len(submits) == 1 and len(submit_requests) == 1
    sent_data = submit_requests[0]["data"]
    assert "durationHours" not in sent_data and "receiptDate" not in sent_data and "receiptTime" not in sent_data
    assert sent_data["dueAt"] == "2026-12-22T11:30:00.000Z"
    assert sent_data["size"] == "M" and sent_data["color"] == "أبيض" and sent_data["colorNumber"] == "0012"
    assert sent_data["yarnComposition"] == expected_composition
    expected_customer = {"name": "عميل عينة اختبار", "responsible": "مسؤول عميل العينة", "phone": "0500000000"}
    assert list(sent_data["customer"]) == ["name", "responsible", "phone"]
    assert sent_data["customer"] == expected_customer
    saved = submits[0]
    assert saved["status"] == "sent" and saved["assigneeId"] == 2 and saved["data"]["orderKind"] == "sample"
    assert saved["data"]["pairs"] == 36
    assert saved["reference"] and saved["data"]["orderNumber"] == saved["reference"]
    assert saved["data"]["orderDate"] == saved["createdAt"]
    assert saved["data"]["sentAt"] == saved["updatedAt"] and saved["data"]["sendCount"] == 1
    assert saved["data"]["size"] == "M" and saved["data"]["color"] == "أبيض" and saved["data"]["colorNumber"] == "0012"
    assert saved["data"]["yarnComposition"] == expected_composition
    assert saved["data"]["technicalSpecifications"] == technical_summary.removeprefix("المواصفات الفنية: ")
    assert set(saved["data"]["customer"]) == {"name", "responsible", "phone"}
    assert saved["data"]["customer"] == expected_customer
    assert saved["data"]["dueAt"] == sent_data["dueAt"]
    assert saved["data"]["attachments"][0]["key"] == uploads[0]["key"]
    expect(page.get_by_text(technical_summary, exact=True)).to_be_visible()
    page.get_by_role("button", name="أوامر الإنتاج", exact=True).click()
    expect(page.get_by_text(technical_summary, exact=True)).to_be_visible()
    page.get_by_role("button", name="عهدة الإنتاج والمواد الخام", exact=True).click()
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
    expect(director.get_by_text("موعد الاستلام المطلوب:", exact=False)).to_be_visible()
    expect(director.get_by_text("عميل عينة اختبار", exact=False)).to_be_visible()
    expect(director.get_by_text("الشخص المسؤول: مسؤول عميل العينة", exact=False)).to_be_visible()
    expect(director.get_by_text("رقم الجوال: 0500000000", exact=False)).to_be_visible()
    expect(director.get_by_text("اسم اللون: أبيض", exact=True)).to_be_visible()
    expect(director.get_by_text("رقم اللون: 0012", exact=True)).to_be_visible()
    expect(director.get_by_text(technical_summary, exact=True)).to_be_visible()
    expect(director.get_by_role("button", name=f"فتح المرفق: {pdf.name}", exact=True)).to_be_visible()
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
    print(json.dumps({"actualManagedPreview": True, "allApiRequestsIsolated": True, "externalStorageIsolated": True, "rtlIconOrderThreeSizes": True, "emptySeparateReceiptPickers": True, "riyadhReceiptDateTime": sent_data["dueAt"], "requiredCustomerSaved": True, "customerKeysExactlyThree": True, "customerResponsibleInDirectorInbox": True, "missingDesignBlockedBeforeApi": True, "composition99BlockedBeforeApi": True, "composition100Saved": expected_composition, "derivedTechnicalSummaryReadOnly": True, "savedTechnicalSummaryOnCardAndDetails": True, "technicalSummaryInDirectorInbox": True, "pdfUploadedThroughAttachments": len(uploads), "durationAbsentFromPayload": True, "sampleSaveAndSendOnce": True, "fullDetailsInDirectorInbox": True, "optionalMaterialsPrefilled": True, "directExecutionOrderPrefilled": True, "runtimeErrors": 0, "factoryWrites": 0}, ensure_ascii=False))
    browser.close()
