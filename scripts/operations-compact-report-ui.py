"""Focused real Preview regression: one actual photo per order and compact printing.

All APIs, storage, downloads and users belong to manus-webdev-test only.
Reuses guarded fixture helpers, never runs their longer factory-cycle scenario.
"""
import ast
import base64
import json
import shutil
import uuid
from pathlib import Path
from tempfile import TemporaryDirectory

source = Path(__file__).with_name("operations-order-media-ui.py")
nodes = []
for node in ast.parse(source.read_text(), filename=str(source)).body:
    if isinstance(node, (ast.With, ast.AsyncWith)):
        break
    nodes.append(node)
else:
    raise SystemExit("Missing guarded fixture boundary")
exec(compile(ast.Module(body=nodes, type_ignores=[]), str(source), "exec"), globals())


def capture_print(page, card, output_name):
    page.evaluate("""() => {
      window.__reportPrinted = null;
      window.__printCapture = setInterval(() => {
        document.querySelectorAll('iframe').forEach(frame => {
          if (frame.contentWindow) frame.contentWindow.print = () => {
            window.__reportPrinted = frame.contentDocument.documentElement.outerHTML;
          };
        });
      }, 10);
    }""")
    card.get_by_role("button", name="طباعة التفاصيل", exact=True).click()
    page.wait_for_function("() => !!window.__reportPrinted", timeout=30000)
    document = page.evaluate("window.__reportPrinted")
    page.evaluate("clearInterval(window.__printCapture)")
    assert "صورة أمر الإنتاج الأصلية" in document
    assert "صورة التنفيذ الفعلية" in document
    assert "firstPairs</th>" not in document and "machineId</th>" not in document
    report = page.context.new_page()
    report.set_content(document, wait_until="networkidle")
    report.wait_for_function("() => [...document.images].every(i => i.complete && i.naturalWidth > 0)", timeout=30000)
    assert report.locator('img[alt="صورة أمر الإنتاج الأصلية"]').count() == 1
    assert report.locator('img[alt="صورة التنفيذ الفعلية"]').count() == 1
    for width, height in ((390, 844), (1366, 768)):
        report.set_viewport_size({"width": width, "height": height})
        assert report.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), "Report must fit screen width"
        report.screenshot(path=str(validation / (output_name + "-" + str(width) + ".png")), full_page=True, animations="disabled")
    report.pdf(path=str(validation / (output_name + ".pdf")), format="A4", print_background=True, prefer_css_page_size=True)
    metrics = {"images": report.locator("img").count(), "rows": report.locator("tbody tr").count()}
    report.close()
    return metrics


with TemporaryDirectory(prefix="compact-order-report-") as directory, diagnostic_playwright() as p:
    executable = Path(p.chromium.executable_path)
    browser = p.chromium.launch(headless=True, executable_path=str(executable) if executable.exists() else shutil.which("chromium"), args=["--no-sandbox"])
    admin_context = browser.new_context(viewport={"width": 390, "height": 844}, service_workers="block")
    admin_context.route("**/api/**", routed("admin"))
    page = admin_context.new_page()
    login(page, "operations-ui-test")
    page.goto(preview + "/operations/orders")
    expect(page.get_by_role("button", name="أمر إنتاج جديد", exact=True)).to_be_visible(timeout=30000)
    headers = auth["admin"]
    assert not snapshot(admin_context, headers)["records"], "An empty isolated namespace is required"
    original_path = Path(directory) / "requested.png"
    actual_path = Path(directory) / "actual.png"
    write_product_photo(original_path)
    write_product_photo(actual_path)
    def upload(path, owner_headers):
        return rpc(admin_context, "operationsFiles.upload", {"name": path.name, "mime": "image/png", "base64": base64.b64encode(path.read_bytes()).decode()}, owner_headers)
    original = upload(original_path, headers)
    basics = {"name": "جورب التقرير المعزول", "size": "L", "color": "أحمر", "colorNumber": "176", "type": "رياضي", "yarnComposition": [{"name": "قطن ممشط", "percentage": 100}]}
    product = command(admin_context, headers, "product.save", {**basics, "signature": fixture_signature})["record"]
    order = command(admin_context, headers, "order.submit", {**basics, "productId": product["id"], "productVersion": product["version"], "pairs": 24, "source": "warehouse", "customer": {"name": "عميل اختبار معزول", "phone": "0500000000"}, "dueAt": "2026-12-23T11:30:00.000Z", "orderKind": "product", "attachments": [original], "assigneeId": 2, "signature": fixture_signature})["record"]
    machines = [command(admin_context, headers, "machine.save", {"name": name})["record"] for name in ("RS1", "RS2")]
    shift = command(admin_context, headers, "shift.save", {"name": "صباحية"})["record"]
    director_context = browser.new_context(viewport={"width": 390, "height": 844}, service_workers="block")
    director_context.route("**/api/**", routed("director"))
    director = director_context.new_page()
    login(director, "order-ui-production")
    director.goto(preview + "/operations/production")
    expect(director.get_by_role("button", name="عهدة الإنتاج والمواد الخام", exact=True)).to_be_visible(timeout=30000)
    director_headers = auth["director"]
    command(director_context, director_headers, "order.receive", {"signature": fixture_signature}, order["id"])
    started = command(director_context, director_headers, "batch.startGroup", {"productionEntryVersion": 3, "machineIds": [row["id"] for row in machines], "machineAllocations": [{"machineId": row["id"], "plannedPairs": 12} for row in machines], "shiftId": shift["id"], "products": [{"orderId": order["id"]}], "signature": fixture_signature})
    batches = [row for row in started["records"] if row["kind"] == "batch"]
    first = next(row for row in batches if row["data"]["machineId"] == machines[0]["id"])
    second = next(row for row in batches if row["data"]["machineId"] == machines[1]["id"])
    actual = upload(actual_path, director_headers)
    state = snapshot(director_context, director_headers)
    rosso = next(person for person in state["staff"] if person.get("department") == "rosso")
    source = command(director_context, director_headers, "batch.finishAndSend", {"productionEntryVersion": 3, "firstPairs": 12, "secondPairs": 0, "needles": 2, "components": [{"name": "قطن ممشط", "grams": 10, "unitPricePerKg": None}], "wasteGrams": 5, "image": actual["key"], "attachments": [actual], "receiverId": rosso["id"], "signature": fixture_signature}, first["id"])["record"]
    director.reload()
    card = director.get_by_text("إنتاج " + second["reference"], exact=True).locator("..")
    expect(card.get_by_text("صورة المنتج الفعلية — معتمدة للأمر", exact=True)).to_be_visible(timeout=30000)
    expect(card.get_by_text("لا يلزم إرفاقها لهذه الماكينة", exact=False)).to_be_visible()
    card.get_by_label("زوج", exact=True).nth(0).fill("12")
    card.get_by_label("زوج", exact=True).nth(1).fill("0")
    card.get_by_label("إبر تالفة أثناء الإنتاج", exact=True).fill("4")
    card.get_by_label("الهدر بالجرام", exact=True).fill("6")
    card.get_by_label("وزن المكون بالجرام", exact=True).fill("10")
    technical = card.get_by_role("button", name="مراجعة واعتماد أحدث إصدار فني لهذه الدفعة", exact=True)
    if technical.count():
        technical.click()
    photo_visible(director, "صورة التنفيذ الفعلية")
    validation.mkdir(parents=True, exist_ok=True)
    for width, height in ((390, 844), (1366, 768)):
        director.set_viewport_size({"width": width, "height": height})
        card.get_by_text("صورة المنتج الفعلية — معتمدة للأمر", exact=True).scroll_into_view_if_needed()
        assert director.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        director.screenshot(path=str(validation / ("shared-actual-photo-" + str(width) + ".png")), animations="disabled")
    director.set_viewport_size({"width": 390, "height": 844})
    before = stable(snapshot(director_context, director_headers))
    card.get_by_role("button", name="حفظ الكميات وإنهاء التشغيل الآن", exact=True).click()
    expect(card.get_by_role("button", name="موظف الروسو المستلم", exact=True)).to_be_visible()
    assert stable(snapshot(director_context, director_headers)) == before
    card.get_by_role("button", name="موظف الروسو المستلم", exact=True).click()
    director.get_by_role("button", name=rosso["name"], exact=True).last.click()
    sign_media(director, card)
    command_click(director, "تأكيد إنهاء التشغيل والتحويل إلى الروسو")
    saved = results["batch.finishAndSend"][-1]["record"]
    assert saved["id"] == second["id"] and saved["data"]["image"] == source["data"]["image"]
    assert saved["data"]["attachments"] == []
    assert requests["batch.finishAndSend"][-1]["data"]["image"] == actual["key"]
    state = snapshot(director_context, director_headers)
    assert next(row for row in state["records"] if row["id"] == source["id"]) == next(row for row in before["records"] if row["id"] == source["id"])
    assert all(row["data"]["image"] == actual["key"] for row in state["records"] if row["kind"] == "stage")
    before_print = stable(state)
    metrics = capture_print(director, card, "compact-production-report")
    assert stable(snapshot(director_context, director_headers)) == before_print
    assert not violations and not errors, json.dumps({"violations": violations, "errors": errors})
    print(json.dumps({"ok": True, "actualPhotoUploadedOnce": True, "sameOrderSecondMachineWithoutAttachment": True, "bothStagePhotosPreserved": True, "report": metrics, "printingReadOnly": True, "factoryWrites": 0, "runtimeErrors": errors, "apiViolations": violations}, ensure_ascii=False), flush=True)
    browser.close()
