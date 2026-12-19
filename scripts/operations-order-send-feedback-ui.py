"""Focused real-Preview feedback regression; isolated API/database/storage only.

Run through manus-webdev-test with operations-test-seed.ts and
operations-order-test-seed.ts. Reuses the existing guarded fixture helpers;
never forwards a browser API request to the shared factory service.
"""
import ast
import base64
import json
import shutil
import sys
import uuid
from pathlib import Path
from tempfile import TemporaryDirectory

source = Path(__file__).with_name("operations-order-decision-ui.py")
nodes = []
for node in ast.parse(source.read_text(), filename=str(source)).body:
    if isinstance(node, (ast.With, ast.AsyncWith)):
        break
    nodes.append(node)
else:
    raise SystemExit("Missing guarded scenario boundary")
# __file__ remains this sibling script: all imported helper paths stay local.
exec(compile(ast.Module(body=nodes, type_ignores=[]), str(source), "exec"), globals())


def alert_visible_under(page, trigger, text):
    alert = page.get_by_role("alert").filter(has_text=text).last
    expect(alert).to_be_visible(timeout=20000)
    page.wait_for_function("""text => [...document.querySelectorAll('[role=alert]')].some(e => {
      if (!e.textContent.includes(text)) return false;
      const r = e.getBoundingClientRect();
      return r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight;
    })""", arg=text)
    box = alert.bounding_box()
    button_box = trigger.bounding_box()
    assert box and button_box and box["y"] >= button_box["y"] + button_box["height"] - 1
    return {"alertY": box["y"], "buttonY": button_box["y"], "visible": True}


def wait_for_success(page):
    close = page.get_by_role("button", name="إغلاق تأكيد الإرسال", exact=True)
    expect(close).to_be_visible(timeout=20000)
    page.wait_for_function("""() => {
      let node = document.querySelector('[aria-label="إغلاق تأكيد الإرسال"]');
      if (!node) return false;
      for (; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (Number(style.opacity) < 0.99 || style.visibility === 'hidden') return false;
      }
      return true;
    }""")
    return close


def assert_success(page, reference, recipient):
    close = wait_for_success(page)
    expect(page.get_by_text("تم الإرسال", exact=True).first).to_be_visible()
    expect(page.get_by_text("رقم الأمر: " + reference, exact=True)).to_be_visible()
    expect(page.get_by_text("المستلم: " + recipient, exact=True)).to_be_visible()
    box = close.bounding_box()
    assert box and box["height"] >= 43.5
    assert 0 <= box["x"] and box["x"] + box["width"] <= page.viewport_size["width"] + 1
    before, url = ui_counts(), page.url
    close.click()
    expect(close).to_have_count(0)
    assert ui_counts() == before and page.url == url, "Closing feedback must never execute or navigate"


with TemporaryDirectory(prefix="order-send-feedback-") as directory, diagnostic_playwright() as p:
    executable = Path(p.chromium.executable_path)
    browser = p.chromium.launch(headless=True, executable_path=str(executable) if executable.exists() else shutil.which("chromium"), args=["--no-sandbox"])
    context = browser.new_context(viewport={"width": 390, "height": 844}, service_workers="block")
    context.route("**/api/**", isolated_route("admin"))
    page = context.new_page()
    login(page, "operations-ui-test")
    page.goto(preview + "/operations/orders")
    expect(page.get_by_role("button", name="أمر إنتاج جديد", exact=True)).to_be_visible(timeout=30000)
    headers = dict(auth_by_actor["admin"])
    pdf = Path(directory) / "isolated-send-feedback.pdf"
    write_pdf(pdf)
    uploaded = rpc(context, "operationsFiles.upload", {"name": pdf.name, "mime": "application/pdf", "base64": base64.b64encode(pdf.read_bytes()).decode("ascii")}, headers)
    basics = {"name": "اختبار تأكيد الإرسال " + uuid.uuid4().hex[:6], "size": "M", "color": "أبيض", "colorNumber": "001", "type": "رياضي", "yarnComposition": [{"name": "قطن ممشط", "percentage": 100}]}
    product = fixture_command(context, "product.save", {**basics, "signature": fixture_signature}, headers)
    current = fixture_command(context, "order.submit", {**basics, "productId": product["id"], "productVersion": product["version"], "pairs": 12, "source": "warehouse", "customer": {"name": "عميل اختبار معزول", "phone": "0500000000"}, "dueAt": "2026-12-23T11:30:00.000Z", "orderKind": "product", "attachments": [uploaded], "assigneeId": 2, "signature": fixture_signature}, headers)
    reference = current["reference"]
    recipient = next(person["name"] for person in snapshot(context, headers)["staff"] if person["id"] == 2)
    evidence = []
    validation.mkdir(parents=True, exist_ok=True)
    for width, height in ((390, 844), (1366, 768)):
        page.set_viewport_size({"width": width, "height": height})
        card = visit_orders(page, reference)
        trigger = card.get_by_role("button", name="إعادة إرسال وإشعار المستلم", exact=True)
        baseline, counts = snapshot(context, headers), ui_counts()
        trigger.click()
        placement = alert_visible_under(page, trigger, "التوقيع مطلوب")
        assert_read_only(context, headers, baseline, counts, "Missing signature")
        expect(page.get_by_role("button", name="إغلاق تأكيد الإرسال", exact=True)).to_have_count(0)
        page.screenshot(path=str(validation / f"order-send-signature-error-{width}.png"))
        sign_in(page, card)
        confirm_decision(page, card, "إعادة إرسال وإشعار المستلم", "order.send")
        wait_for_success(page)
        page.screenshot(path=str(validation / f"order-send-success-{width}.png"))
        assert_success(page, reference, recipient)
        evidence.append({"width": width, "missingSignature": placement, "confirmedSuccess": True, "dismissWithoutWrite": True})
    # Exercise the actual form submit callback: success survives form unmount.
    card = visit_orders(page, reference)
    card.get_by_role("button", name="تعديل أمر الإنتاج " + reference, exact=True).click()
    save = card.get_by_role("button", name="حفظ التعديل وإرساله لمدير الإنتاج", exact=True)
    save.click()
    alert_visible_under(page, save, "التوقيع مطلوب")
    sign_in(page, card)
    confirm_decision(page, card, "حفظ التعديل وإرساله لمدير الإنتاج", "order.submit")
    assert_success(page, reference, recipient)
    expect(page.get_by_role("button", name="حفظ التعديل وإرساله لمدير الإنتاج", exact=True)).to_have_count(0)
    # Only synthetic API setup below: inspect the actual start/production UI,
    # without finishing a batch or creating any material/stock/financial movement.
    machine = fixture_command(context, "machine.save", {"name": "RS1"}, headers)
    shift = fixture_command(context, "shift.save", {"name": "صباحية"}, headers)
    director_context = browser.new_context(viewport={"width": 390, "height": 844}, service_workers="block")
    director_context.route("**/api/**", isolated_route("director"))
    director = director_context.new_page()
    login(director, "order-ui-production")
    director.goto(preview + "/operations/production")
    expect(director.get_by_role("button", name="عهدة الإنتاج والمواد الخام", exact=True)).to_be_visible(timeout=30000)
    director_headers = dict(auth_by_actor["director"])
    latest = record_in(snapshot(director_context, director_headers), current["id"])
    rpc(director_context, "operations.command", {"key": str(uuid.uuid4()), "action": "order.receive", "id": latest["id"], "version": latest["version"], "data": {"signature": fixture_signature}}, director_headers)
    started = rpc(director_context, "operations.command", {"key": str(uuid.uuid4()), "action": "batch.startGroup", "data": {"productionEntryVersion": 3, "machineIds": [machine["id"]], "machineAllocations": [{"machineId": machine["id"], "plannedPairs": 12}], "shiftId": shift["id"], "products": [{"orderId": latest["id"]}], "signature": fixture_signature}}, director_headers)
    batch = next(row for row in started["records"] if row["kind"] == "batch")
    director.reload()
    batch_card = director.get_by_text("إنتاج " + batch["reference"], exact=True).locator("..")
    damaged = batch_card.get_by_label("إبر تالفة أثناء الإنتاج", exact=True)
    expect(damaged).to_be_visible(timeout=30000)
    expect(director.get_by_label("عدد الإبر المستخدمة في الإنتاج", exact=True)).to_have_count(0)
    before_input = snapshot(director_context, director_headers)
    damaged.fill("4")
    expect(damaged).to_have_value("4")
    assert stable_snapshot(snapshot(director_context, director_headers)) == stable_snapshot(before_input)
    damaged.scroll_into_view_if_needed()
    director.screenshot(path=str(validation / "production-damaged-needles-only-390.png"))
    assert not errors and not api_violations, json.dumps({"runtimeErrors": errors, "apiViolations": api_violations})
    assert set(requests) == {"order.send", "order.submit"}, "No production, material or financial actions are allowed"
    print(json.dumps({"ok": True, "layouts": evidence, "editedFormConfirmed": True, "usedNeedleFieldAbsent": True, "damagedNeedleDraftRetained": True, "commands": ui_counts(), "factoryWrites": 0, "runtimeErrors": errors, "apiViolations": api_violations}, ensure_ascii=False), flush=True)
    browser.close()
