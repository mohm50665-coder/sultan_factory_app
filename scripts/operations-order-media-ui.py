"""Original order photo + independent execution photo through real isolated Preview.

Setup: operations-test-seed.ts, operations-order-test-seed.ts, and
operations-production-test-seed.ts. Set MANUS_WEBDEV_TEST_DOWNLOAD_ISOLATED=1.
Only the external file provider is doubled; auth, file permissions, commands,
transactions and persisted records are the real application implementations.
"""
import ast
import base64
import json
import re
import shutil
import sys
import uuid
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import quote, urlparse

source = Path(__file__).with_name("operations-production-ui.py")
nodes = []
for node in ast.parse(source.read_text(), filename=str(source)).body:
    if isinstance(node, (ast.With, ast.AsyncWith)):
        break
    nodes.append(node)
else:
    raise SystemExit("Shared helper has no scenario boundary")
exec(compile(ast.Module(body=nodes, type_ignores=[]), str(source), "exec"), globals())
if os.environ.get("MANUS_WEBDEV_TEST_DOWNLOAD_ISOLATED") != "1":
    raise SystemExit("Real private-image permission checks require isolated downloads")

fixture_signature = "data:image/svg+xml;charset=utf-8," + quote('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>', safe="")
auth, downloads, api_paths, violations, image_evidence = {}, {}, [], [], []
validation = Path(__file__).resolve().parents[1] / ".webdev" / "validation"


def routed(actor):
    def handle(route):
        parsed = urlparse(route.request.url)
        if parsed.hostname != expected_host:
            violations.append(parsed.hostname)
            route.abort()
            return
        api_paths.append(parsed.path)
        headers = {k: v for k, v in route.request.headers.items() if k.lower() not in ("host", "cookie", "content-length")}
        if parsed.path == "/api/trpc/operations.snapshot":
            auth[actor] = headers
        if parsed.path.startswith("/api/isolated-file/"):
            original = downloads.get(route.request.url)
            assert original and urlparse(original).hostname == "127.0.0.1"
            assert urlparse(original).port not in (3000, 8081)
            response = route.fetch(url=original, headers={})
            assert response.ok
            route.fulfill(response=response)
            return
        response = route.fetch(url=base + parsed.path + ("?" + parsed.query if parsed.query else ""), headers=headers)
        if parsed.path == "/api/trpc/operations.command":
            command = route.request.post_data_json["json"]
            action = command["action"]
            requests.setdefault(action, []).append(command)
            headers_by_action[action] = headers
            body = response.json()
            assert response.ok and body.get("result"), json.dumps(body, ensure_ascii=False)
            results.setdefault(action, []).append(body["result"]["data"]["json"])
        if parsed.path == "/api/trpc/operationsFiles.open" and response.ok:
            body = response.json()
            data = body["result"]["data"]["json"]
            original = data["url"]
            remote = urlparse(original)
            assert remote.hostname == "127.0.0.1" and remote.port not in (3000, 8081)
            assert remote.path.startswith("/isolated-file/")
            local = "https://" + expected_host + "/api/isolated-file/" + remote.path.rsplit("/", 1)[1]
            downloads[local] = original
            data["url"] = local
            route.fulfill(response=response, json=body)
            return
        route.fulfill(response=response)
    return handle


def rpc(context, procedure, payload, headers):
    assert headers.get("x-session-id") or headers.get("authorization")
    response = context.request.post(base + "/api/trpc/" + procedure, headers=headers, data={"json": payload})
    body = response.json()
    assert response.ok and body.get("result"), json.dumps({"procedure": procedure, "body": body}, ensure_ascii=False)
    return body["result"]["data"]["json"]


def command(context, headers, action, data, record_id=None):
    payload = {"key": str(uuid.uuid4()), "action": action, "data": data}
    if record_id:
        row = next(row for row in snapshot(context, headers)["records"] if row["id"] == record_id)
        payload.update(id=record_id, version=row["version"])
    return rpc(context, "operations.command", payload, headers)


def stable(state):
    return {key: value for key, value in state.items() if key != "serverTime"}


def photo_visible(page, label):
    image = page.get_by_role("img", name=label, exact=True).first
    expect(image).to_be_visible(timeout=30000)
    page.wait_for_function("element => { const image = element.matches('img') ? element : element.querySelector('img'); return image && image.complete && image.naturalWidth > 0 && image.naturalHeight > 0; }", arg=image.element_handle(), timeout=30000)
    box = image.bounding_box()
    assert box and box["width"] >= 120 and box["height"] >= 120
    image_evidence.append({"label": label, "viewport": page.viewport_size["width"], "loaded": True})
    return image


def screenshot_media(page, name):
    photo_visible(page, "صورة أمر الإنتاج الأصلية").scroll_into_view_if_needed()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
    validation.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(validation / name), animations="disabled", full_page=True)


def sign_media(page, root=None):
    root = root or page
    root.get_by_role("button", name="رسم التوقيع", exact=True).first.click()
    canvas = root.get_by_text("وقّع هنا بإصبعك أو مؤشر الفأرة", exact=True).locator("..")
    canvas.scroll_into_view_if_needed()
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    box = canvas.bounding_box()
    assert box and box["height"] >= 150
    surface = canvas.element_handle()
    assert surface
    page.mouse.move(box["x"] + box["width"] * 0.2, box["y"] + box["height"] * 0.4)
    page.mouse.down()
    for step in range(1, 13):
        page.mouse.move(box["x"] + box["width"] * (0.2 + step * 0.04), box["y"] + box["height"] * (0.4 + step * 0.015))
        page.wait_for_timeout(25)
    page.mouse.up()
    # The hint disappears on the first stroke. Retain the actual canvas element,
    # not a locator whose ancestry depends on that deliberately removed hint.
    page.wait_for_function("element => element.querySelectorAll('svg path').length === 1", arg=surface)
    root.get_by_text("اعتماد التوقيع", exact=True).click()
    expect(root.get_by_text("التوقيع الإلكتروني · محفوظ مع الإجراء", exact=False).first).to_be_visible()


with TemporaryDirectory(prefix="operations-order-media-ui-") as folder, diagnostic_playwright() as p:
    original_path, actual_path = Path(folder) / "original-order-photo.png", Path(folder) / "actual-execution-photo.png"
    write_product_photo(original_path)
    write_product_photo(actual_path)
    bundled = Path(p.chromium.executable_path)
    executable = str(bundled) if bundled.exists() else (shutil.which("chromium") or shutil.which("chromium-browser") or shutil.which("google-chrome"))
    browser = p.chromium.launch(headless=True, executable_path=executable, args=["--no-sandbox"])
    admin_context = browser.new_context(viewport={"width": 390, "height": 844}, service_workers="block")
    admin_context.route("**/api/**", routed("admin"))
    admin = admin_context.new_page()
    login(admin, "operations-ui-test")
    admin.goto(preview + "/operations/orders")
    expect(admin.get_by_role("button", name="أمر إنتاج جديد", exact=True)).to_be_visible(timeout=30000)
    headers = auth["admin"]
    before = snapshot(admin_context, headers)
    assert not before["records"] and not before["events"] and not before["movements"], "Use an empty synthetic operations namespace"
    uploaded = rpc(admin_context, "operationsFiles.upload", {"name": original_path.name, "mime": "image/png", "base64": base64.b64encode(original_path.read_bytes()).decode()}, headers)
    basics = {"name": "جورب صور المسار المعزول", "size": "M", "color": "أبيض", "colorNumber": "001", "type": "رياضي", "yarnComposition": [{"name": "قطن ممشط", "percentage": 100}]}
    product = command(admin_context, headers, "product.save", {**basics, "signature": fixture_signature})["record"]
    order = command(admin_context, headers, "order.submit", {**basics, "productId": product["id"], "productVersion": product["version"], "pairs": 36, "source": "warehouse", "customer": {"name": "عميل صور الاختبار", "phone": "0500000000"}, "dueAt": "2026-12-23T11:30:00.000Z", "orderKind": "product", "attachments": [uploaded], "assigneeId": 2, "signature": fixture_signature})["record"]
    assert order["data"]["orderMediaSnapshot"]["image"]["key"] == uploaded["key"]
    machine = command(admin_context, headers, "machine.save", {"name": "RS1"})["record"]
    second_machine = command(admin_context, headers, "machine.save", {"name": "RS2"})["record"]
    shift = command(admin_context, headers, "shift.save", {"name": "صباحية"})["record"]
    director_context = browser.new_context(viewport={"width": 390, "height": 844}, service_workers="block")
    director_context.route("**/api/**", routed("director"))
    director = director_context.new_page()
    login(director, "order-ui-production")
    director.goto(preview + "/operations/production")
    expect(director.get_by_role("button", name="عهدة الإنتاج والمواد الخام", exact=True)).to_be_visible(timeout=30000)
    director_headers = auth["director"]
    command(director_context, director_headers, "order.receive", {"signature": fixture_signature}, order["id"])
    director.reload()
    director.get_by_role("button", name="عهدة الإنتاج والمواد الخام", exact=True).click()
    director.get_by_role("button", name="تنفيذ الأمر " + order["reference"], exact=True).click()
    baseline = snapshot(admin_context, headers)
    expect(director.get_by_role("button", name="إضافة منتج للتشغيل نفسه", exact=True)).to_have_count(0)
    for width, height in [(390, 844), (1366, 768)]:
        director.set_viewport_size({"width": width, "height": height})
        screenshot_media(director, "order-original-start-" + str(width) + ".png")
    assert stable(snapshot(admin_context, headers)) == stable(baseline), "Viewing original photo must not write"
    director.set_viewport_size({"width": 390, "height": 844})
    director.get_by_role("checkbox", name="اختيار الماكينة RS1", exact=True).click()
    director.get_by_role("checkbox", name="اختيار الماكينة RS2", exact=True).click()
    director.get_by_label("حصة الماكينة RS1 (زوج)", exact=True).fill("14")
    director.get_by_label("حصة الماكينة RS2 (زوج)", exact=True).fill("22")
    choose(director, "الوردية", "صباحية")
    start_count = len(requests.get("batch.startGroup", []))
    before_start = stable(snapshot(admin_context, headers))
    for rejected_share in [21, 23]:
        director.get_by_label("حصة الماكينة RS2 (زوج)", exact=True).fill(str(rejected_share))
        director.get_by_role("button", name="بدء المنتجات المحددة الآن", exact=True).click()
        expect(director.get_by_role("button", name="تأكيد بدء المكائن بالحصص المحددة", exact=True)).to_have_count(0)
        assert len(requests.get("batch.startGroup", [])) == start_count
        assert stable(snapshot(admin_context, headers)) == before_start
    director.get_by_label("حصة الماكينة RS2 (زوج)", exact=True).fill("22")
    director.get_by_role("button", name="بدء المنتجات المحددة الآن", exact=True).click()
    expect(director.get_by_role("button", name="تأكيد بدء المكائن بالحصص المحددة", exact=True)).to_be_visible()
    assert len(requests.get("batch.startGroup", [])) == start_count
    sign_media(director)
    command_click(director, "تأكيد بدء المكائن بالحصص المحددة")
    started = [row for row in results["batch.startGroup"][-1]["records"] if row["kind"] == "batch"]
    assert len(started) == 2
    batch = next(row for row in started if row["data"]["machineId"] == machine["id"])
    other_batch = next(row for row in started if row["data"]["machineId"] == second_machine["id"])
    assert batch["data"]["plannedPairs"] == 14 and other_batch["data"]["plannedPairs"] == 22
    assert all(row["data"]["productionAllocationVersion"] == 1 for row in started)
    assert batch["data"]["orderMediaSnapshot"] == order["data"]["orderMediaSnapshot"]
    director.get_by_role("button", name="إخفاء البدء", exact=True).click()
    card = director.get_by_text("إنتاج " + batch["reference"], exact=True).locator("..")
    card.get_by_label("زوج", exact=True).nth(0).fill("14")
    card.get_by_label("زوج", exact=True).nth(1).fill("0")
    expect(card.get_by_label("عدد الإبر المستخدمة في الإنتاج", exact=True)).to_have_count(0)
    card.get_by_label("إبر تالفة أثناء الإنتاج", exact=True).fill("0")
    card.get_by_label("الهدر بالجرام", exact=True).fill("5")
    card.get_by_label("وزن المكون بالجرام", exact=True).fill("10")
    technical = card.get_by_role("button", name="مراجعة واعتماد أحدث إصدار فني لهذه الدفعة", exact=True)
    if technical.count():
        technical.click()
    count = len(requests.get("batch.finishAndSend", []))
    card.get_by_role("button", name="حفظ الكميات وإنهاء التشغيل الآن", exact=True).click()
    assert len(requests.get("batch.finishAndSend", [])) == count
    expect(card.get_by_role("button", name="موظف الروسو المستلم", exact=True)).to_have_count(0)
    with director.expect_file_chooser() as chooser:
        card.get_by_role("button", name="من الجهاز", exact=True).click()
    chooser.value.set_files(str(actual_path))
    expect(card.get_by_role("button", name=actual_path.name, exact=True)).to_be_visible(timeout=30000)
    selector = card.get_by_role("button", name="صورة المنتج الفعلية من المرفقات الخاصة", exact=True)
    if selector.count():
        selector.click()
        director.get_by_role("button", name=actual_path.name, exact=True).last.click()
    photo_visible(director, "صورة التنفيذ الفعلية")
    screenshot_media(director, "order-two-photos-execution-mobile.png")
    quantity_baseline = stable(snapshot(admin_context, headers))
    finish = card.get_by_role("button", name="حفظ الكميات وإنهاء التشغيل الآن", exact=True)
    for rejected_pairs in [13, 15]:
        card.get_by_label("زوج", exact=True).nth(0).fill(str(rejected_pairs))
        if finish.is_enabled():
            finish.click()
        expect(card.get_by_role("button", name="موظف الروسو المستلم", exact=True)).to_have_count(0)
        expect(card.get_by_label("زوج", exact=True).nth(0)).to_have_value(str(rejected_pairs))
        assert len(requests.get("batch.finishAndSend", [])) == count
        assert stable(snapshot(admin_context, headers)) == quantity_baseline, "Rejected quantity must not mutate persisted state"
    card.get_by_label("زوج", exact=True).nth(0).fill("14")
    card.get_by_role("button", name="حفظ الكميات وإنهاء التشغيل الآن", exact=True).click()
    choose(director, "موظف الروسو المستلم", "موظف روسو الاختبار")
    sign_media(director, card)
    command_click(director, "تأكيد إنهاء التشغيل والتحويل إلى الروسو")
    saved = results["batch.finishAndSend"][-1]
    sent = saved["record"]
    stage = next(row for row in saved["records"] if row["kind"] == "stage")
    assert sent["data"]["image"] != uploaded["key"]
    assert sent["data"]["orderMediaSnapshot"] == order["data"]["orderMediaSnapshot"]
    assert stage["data"]["orderMediaSnapshot"] == sent["data"]["orderMediaSnapshot"]
    assert stage["data"]["image"] == sent["data"]["image"]
    assert sent["data"]["firstPairs"] == sent["data"]["plannedPairs"] == 14
    still_running = next(row for row in snapshot(admin_context, headers)["records"] if row["id"] == other_batch["id"])
    assert still_running["status"] == "running" and still_running["data"]["plannedPairs"] == 22
    worker_context = browser.new_context(viewport={"width": 390, "height": 844}, service_workers="block")
    worker_context.route("**/api/**", routed("worker"))
    worker = worker_context.new_page()
    worker.on("pageerror", lambda error: errors.append(str(error)))
    worker.goto(preview + "/login")
    worker.get_by_placeholder("أدخل اسم المستخدم").fill("production-ui-rosso")
    worker.get_by_placeholder("أدخل كلمة المرور").fill("Sultan-Test-Only-2026!")
    worker.get_by_text("تسجيل الدخول", exact=True).click()
    expect(worker.get_by_role("button", name="مراحل التصنيع", exact=True)).to_be_visible(timeout=30000)
    worker.get_by_role("button", name="مراحل التصنيع", exact=True).click()
    photo_visible(worker, "صورة التنفيذ الفعلية")
    screenshot_media(worker, "order-two-photos-rosso-mobile.png")
    worker_state = snapshot(worker_context, auth["worker"])
    assert not any(row["kind"] in ("production_order", "batch") for row in worker_state["records"]), "Do not broaden the stage worker's record access for photos"
    assert all("customer" not in row["data"] for row in worker_state["records"] if row["kind"] == "stage")
    baseline = snapshot(admin_context, headers)
    worker.set_viewport_size({"width": 1366, "height": 768})
    photo_visible(worker, "صورة التنفيذ الفعلية")
    screenshot_media(worker, "order-two-photos-rosso-desktop.png")
    assert stable(snapshot(admin_context, headers)) == stable(baseline), "Viewing both inherited photos must be read-only"
    stage_card = worker.get_by_text("الروسو · " + stage["reference"], exact=True).locator("..")
    sign_media(worker, stage_card)
    command_click(worker, "استلام العهدة وتوثيق الوقت")
    for stage_name in ["rosso", "qalb", "kawiya", "inspection", "packing", "storage"]:
        state = snapshot(admin_context, headers)
        current = next(row for row in state["records"] if row["kind"] == "stage" and row["data"].get("batchId") == sent["id"] and row["data"].get("stage") == stage_name)
        assert current["data"]["orderMediaSnapshot"] == order["data"]["orderMediaSnapshot"]
        assert current["data"]["image"] == sent["data"]["image"]
        if stage_name != "rosso":
            command(admin_context, headers, "stage.receive", {"signature": fixture_signature}, current["id"])
        if stage_name != "storage":
            command(admin_context, headers, "stage.deliver", {"firstPairs": 14, "secondPairs": 0, "receiverId": 1, "signature": fixture_signature}, current["id"])
    state = snapshot(admin_context, headers)
    assert not state["movements"], "Receiving the storage stage alone must not invent finished stock"
    assert not violations and not errors, json.dumps({"violations": violations, "errors": errors}, ensure_ascii=False)
    print(json.dumps({"actualManagedPreview": True, "preallocatedMachinePairs": [14, 22], "underAndOverQuotaRejectedWithoutWrites": True, "oneMachineSentIndependentlyOtherStillRunning": True, "originalAutoVisibleBeforeStart": True, "manualProductAdditionRemoved": True, "originalNotAcceptedAsExecutionPhoto": True, "twoIndependentPrivatePhotos": True, "rossoWorkerSeesPhotosWithoutOrderOrCustomerAccess": True, "originalAndExecutionRetainedAcrossSixStages": True, "readOnlyViewing": True, "loadedImageEvidence": image_evidence, "allApiAndDownloadsIsolated": True, "runtimeErrors": 0, "factoryWrites": 0}, ensure_ascii=False), flush=True)
    browser.close()
