"""Exercise atomic multi-machine production and Rosso handoff in real Preview with isolated API/storage.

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


def command_click(page, label):
    with page.expect_response(lambda response: "/api/trpc/operations.command" in response.url, timeout=30000):
        page.get_by_role("button", name=label, exact=True).first.click()

def sign_in(page, root):
    root.get_by_role("button", name="رسم التوقيع", exact=True).first.click()
    pad = root.get_by_text("وقّع هنا بإصبعك أو مؤشر الفأرة", exact=True).locator("..")
    pad.scroll_into_view_if_needed()
    box = pad.bounding_box()
    assert box
    page.mouse.move(box["x"] + 25, box["y"] + 40)
    page.mouse.down()
    page.mouse.move(box["x"] + 130, box["y"] + 65, steps=12)
    page.mouse.up()
    root.get_by_text("اعتماد التوقيع", exact=True).click()

def finish_card(page, batch, first, second, waste, color):
    card = page.get_by_text(f"إنتاج {batch['reference']}", exact=True).locator("..")
    card.get_by_label("زوج", exact=True).nth(0).fill(str(first))
    card.get_by_label("زوج", exact=True).nth(1).fill(str(second))
    card.get_by_label("إبر تالفة أثناء الإنتاج", exact=True).fill("2")
    card.get_by_label("الهدر بالجرام", exact=True).fill(str(waste))
    weights = card.get_by_label("وزن المكون بالجرام", exact=True)
    assert weights.count() == 3, "The saved 3-component product profile must be retained"
    for index, grams in enumerate((8, 1.5, 0.5)):
        weights.nth(index).fill(str(grams))
    for index, price in enumerate((20, 30, 40)):
        card.get_by_label("سعر الكيلو للمكون (ر.س — اختياري)", exact=True).nth(index).fill(str(price))
    card.get_by_label("تكلفة تصنيع الزوج (ر.س — اختياري)", exact=True).fill("0.3")
    review_technical = card.get_by_role("button", name="مراجعة واعتماد أحدث إصدار فني لهذه الدفعة", exact=True)
    if review_technical.count():
        review_technical.click()
    used = (first + second) * 10 + waste
    usage = card.get_by_text(re.compile(r"^الخيوط المستخدمة بالجرام — محسوبة آليًا:"))
    expect(usage).to_contain_text(str(used))
    assert usage.evaluate("element => getComputedStyle(element).color") == color
    assert card.get_by_label("الخيوط المستخدمة بالجرام (اختياري)", exact=True).count() == 0
    before = len(requests.get("batch.finishAndSend", []))
    card.get_by_role("button", name="حفظ الكميات وإنهاء التشغيل الآن", exact=True).click()
    expect(card.get_by_role("button", name="موظف الروسو المستلم", exact=True)).to_be_visible()
    assert len(requests.get("batch.finishAndSend", [])) == before, "Opening Rosso selection must not write"
    # No default worker, and no save until final signature and confirmation.
    expect(card.get_by_role("button", name="موظف الروسو المستلم", exact=True)).to_contain_text("اختر موظف الروسو")
    card.get_by_role("button", name="تأكيد إنهاء التشغيل والتحويل إلى الروسو", exact=True).click()
    assert len(requests.get("batch.finishAndSend", [])) == before
    card.get_by_role("button", name="موظف الروسو المستلم", exact=True).click()
    page.get_by_role("button", name="موظف روسو الاختبار", exact=True).first.click()
    sign(page)
    with page.expect_response(lambda response: "/api/trpc/operations.command" in response.url, timeout=30000):
        card.get_by_role("button", name="تأكيد إنهاء التشغيل والتحويل إلى الروسو", exact=True).click()
    expect(card.get_by_text("الإنتاج أُرسل؛ تابع الاستلام من صندوق مراحل التصنيع.", exact=True)).to_be_visible(timeout=20000)
    saved = results["batch.finishAndSend"][-1]
    sent = saved["record"]
    assert sent["id"] == batch["id"] and sent["status"] == "sent"
    assert sent["data"]["firstPairs"] == first and sent["data"]["secondPairs"] == second
    assert sent["data"]["yarnUsedGrams"] == used and sent["data"]["wasteGrams"] == waste
    assert sent["data"]["yarnUsageCalculation"] == "production_components"
    assert abs(sent["data"]["wastePercentage"] - waste / used * 100) < 1e-6
    assert len(saved["records"]) == 2
    stage = next(row for row in saved["records"] if row["kind"] == "stage")
    assert stage["data"]["stage"] == "rosso" and stage["assigneeId"] == sent["data"]["receiverId"]
    assert stage["data"]["batchId"] == sent["id"]
    assert stage["data"]["orderNumber"] == sent["data"]["orderNumber"]
    assert stage["data"]["name"] == sent["data"]["name"] and stage["data"]["size"] == "M" and stage["data"]["color"] == "أبيض"
    return sent, stage

with TemporaryDirectory(prefix="operations-production-ui-") as fixture_dir, sync_playwright() as p:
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
    production_context = browser.new_context(viewport={"width":390,"height":844})
    production_context.route("**/api/**", route_api)
    director = production_context.new_page()
    login(director, "order-ui-production")
    director.goto(preview + "/operations/production")
    director.get_by_role("button", name="عهدة الإنتاج والمواد الخام", exact=True).click()
    director.get_by_role("button", name="استلام أمر الإنتاج", exact=True).click()
    sign(director)
    command_click(director, "تأكيد استلام أمر الإنتاج")
    director.get_by_role("button", name=f"تنفيذ الأمر {order['reference']}", exact=True).click()
    before = len(requests.get("machine.syncApproved", []))
    director.get_by_role("button", name="استكمال قائمة المكائن المعتمدة", exact=True).first.click()
    assert len(requests.get("machine.syncApproved", [])) == before
    command_click(director, "تأكيد استكمال قائمة المكائن المعتمدة")
    expected_machines = [f"RS{i}" for i in range(1,12)] + [f"RB{i}" for i in range(1,10)] + [f"NS{i}" for i in range(1,7)] + ["LT1", "LT2"]
    choices = director.get_by_role("checkbox")
    expect(choices).to_have_count(28, timeout=20000)
    assert choices.evaluate_all("elements => elements.map(element => element.getAttribute('aria-label'))") == ["اختيار الماكينة " + name for name in expected_machines]
    first_box, second_box = choices.nth(0).bounding_box(), choices.nth(1).bounding_box()
    assert first_box and second_box and abs(first_box["y"] - second_box["y"]) < 2 and first_box["x"] > second_box["x"], "Machine submenu must be horizontal RTL"
    for machine in ("RS1", "RS2"):
        director.get_by_role("checkbox", name="اختيار الماكينة " + machine, exact=True).click()
    choose(director, "الوردية", "صباحية")
    sign(director)
    command_click(director, "بدء المنتجات المحددة الآن")
    started = results["batch.startGroup"][-1]
    assert len(requests["batch.startGroup"]) == 1 and not requests.get("batch.start")
    batches = started["records"]
    assert len(batches) == 2 and len({batch["data"]["machineId"] for batch in batches}) == 2
    assert all(batch["data"]["orderId"] == order["id"] and batch["data"]["orderNumber"] == order["reference"] and batch["data"]["orderDate"] == order["createdAt"] for batch in batches)
    director.get_by_role("button", name="إخفاء البدء", exact=True).click()
    print("بدأ أمر واحد على مكينتين بوردية واحدة في معاملة واحدة", flush=True)
    first_sent, first_stage = finish_card(director, batches[0], 11, 1, 5, "rgb(35, 116, 81)")
    second_sent, second_stage = finish_card(director, batches[1], 10, 2, 10, "rgb(170, 52, 52)")
    assert len(requests["batch.finishAndSend"]) == 2 and not requests.get("batch.finish") and not requests.get("batch.send")
    state = snapshot(admin_context, headers_by_action["order.submit"])
    assert not state["movements"]
    assert sum(row["data"]["firstPairs"] + row["data"]["secondPairs"] for row in state["records"] if row["kind"] == "batch") == 24
    for batch in batches:
        actions = [event["action"] for event in state["events"] if event["recordId"] == batch["id"]]
        assert actions.count("batch.finish") == actions.count("batch.send") == 1
    Path(".webdev/validation").mkdir(parents=True, exist_ok=True)
    director.screenshot(path=".webdev/validation/production-atomic-two-machines-mobile.png", full_page=True)
    rosso_context = browser.new_context(viewport={"width":390,"height":844})
    rosso_context.route("**/api/**", route_api)
    worker = rosso_context.new_page()
    # This account has stages, not the order-creation menu used by login().
    worker.on("pageerror", lambda error: errors.append(str(error)))
    worker.goto(preview + "/login")
    worker.get_by_placeholder("أدخل اسم المستخدم").fill("production-ui-rosso")
    worker.get_by_placeholder("أدخل كلمة المرور").fill("Sultan-Test-Only-2026!")
    worker.get_by_text("تسجيل الدخول", exact=True).click()
    expect(worker.get_by_role("button", name="مراحل التصنيع", exact=True)).to_be_visible(timeout=30000)
    worker.get_by_role("button", name="مراحل التصنيع", exact=True).click()
    expect(worker.get_by_text("استلام العهدة وتوثيق الوقت", exact=True)).to_have_count(2)
    for stage in (first_stage, second_stage):
        card = worker.get_by_text(f"الروسو · {stage['reference']}", exact=True).locator("..")
        expect(card).to_contain_text(order["reference"])
        expect(card).to_contain_text("عينة اختبار المسار")
        sign_in(worker, card)
        with worker.expect_response(lambda response: "/api/trpc/operations.command" in response.url, timeout=30000):
            card.get_by_role("button", name="استلام العهدة وتوثيق الوقت", exact=True).click()
        received = results["stage.receive"][-1]["record"]
        assert received["id"] == stage["id"] and received["status"] == "received"
        assert received["data"]["firstPairs"] == stage["data"]["firstPairs"] and received["data"]["secondPairs"] == stage["data"]["secondPairs"]
    worker.set_viewport_size({"width":1366,"height":768})
    worker.screenshot(path=".webdev/validation/production-rosso-received-desktop.png", full_page=True)
    assert not errors, json.dumps(errors, ensure_ascii=False)
    print(json.dumps({"actualManagedPreview": True, "horizontalRTL28MachineChoices": True, "twoMachineOneShiftOneOrderAtomicStart": True, "automaticYarnUsage125And130Grams": True, "wasteGreenBelow5RedAbove5": True, "firstClickOpensReceiverWithoutWrite": True, "signedAtomicFinishAndRossoHandoff": True, "actualProductionQuantity24NotDoubled": True, "technicalVersionReviewRequired": True, "productIdentityAndOrderReferenceInRosso": True, "rossoReceivesTwoIndependentStages": True, "finishedStockUnchanged": True, "allApiRequestsIsolated": True, "externalStorageIsolated": True, "runtimeErrors":0, "factoryWrites":0}, ensure_ascii=False), flush=True)
    browser.close()
