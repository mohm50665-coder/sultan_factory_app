"""One real managed-Preview order: receipt, return, then creator filing/archive.

Run only in the isolated webdev harness after the Orders UI is stable. The only
setup uses operations-test-seed.ts plus operations-order-test-seed.ts; this script never runs a
seed, database tool, service or Git. That setup provides the synthetic admin
operations-ui-test and assigned production manager order-ui-production (id 2).
API fixture writes are separate from the three browser decision commands. No
execution, materials writes, stock or report UI is used here.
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

# Import the shared safety guards and login/sign/snapshot/route_api/diagnostics,
# but never execute the production acceptance scenario at its first top-level With.
source = Path(__file__).with_name("operations-production-ui.py")
helper_nodes = []
for node in ast.parse(source.read_text(), filename=str(source)).body:
    if isinstance(node, (ast.With, ast.AsyncWith)):
        break
    helper_nodes.append(node)
else:
    raise SystemExit("Shared production script has no scenario boundary")
exec(compile(ast.Module(body=helper_nodes, type_ignores=[]), str(source), "exec"), globals())

LABELS = {
    "receive": "تم الاستلام والموافقة",
    "return": "تعديل والإعادة للمرسل",
    "receiptNotes": "ملاحظات الاستلام (اختياري)",
    "reason": "سبب عدم الموافقة وملاحظات التعديل",
    "returnNotes": "ملاحظات الإعادة (اختياري)",
    "confirmReceive": "تأكيد استلام أمر الإنتاج",
    "confirmReturn": "تأكيد إعادة أمر الإنتاج",
    "senderReceived": "تم الاستلام والحفظ",
    "senderReturned": "تم الحفظ بدون تنفيذ",
}
# Exact safe SVG fixture from tests/operations-order-review.test.ts. It is used
# for API setup only; both recipient decisions use the real signature drawing UI.
fixture_svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>'
fixture_signature = "data:image/svg+xml;charset=utf-8," + quote(fixture_svg, safe="")
auth_by_actor, api_routes, api_violations, fixture_calls, layout_evidence = {}, [], [], [], []
validation = Path(__file__).resolve().parents[1] / ".webdev" / "validation"


def isolated_route(actor):
    def handle(route):
        parsed = urlparse(route.request.url)
        # Never forward an unexpected API origin, even if a future UI changes it.
        if parsed.hostname != expected_host:
            api_violations.append(parsed.hostname)
            route.abort()
            return
        api_routes.append(parsed.path)
        if parsed.path == "/api/trpc/operations.snapshot":
            auth_by_actor[actor] = {
                key: value for key, value in route.request.headers.items()
                if key.lower() not in ("host", "cookie", "content-length")
            }
        if "operations.command" in parsed.path:
            assert parsed.path == "/api/trpc/operations.command", "Do not hide decision writes in an RPC batch"
        route_api(route)
    return handle


def rpc(context, procedure, payload, headers):
    assert headers.get("x-session-id") or headers.get("authorization"), "Use authenticated snapshot headers, not a guessed identity"
    response = context.request.post(base + "/api/trpc/" + procedure, headers=headers, data={"json": payload})
    body = response.json()
    assert response.ok and body.get("result"), json.dumps({"procedure": procedure, "body": body}, ensure_ascii=False)
    fixture_calls.append(procedure)
    return body["result"]["data"]["json"]


def fixture_command(context, action, data, headers):
    return rpc(context, "operations.command", {"key": str(uuid.uuid4()), "action": action, "data": data}, headers)["record"]


def record_in(state, order_id):
    return next(row for row in state["records"] if row["id"] == order_id)


def stable_snapshot(state):
    # The server's read timestamp is not a ledger write. Compare everything else,
    # including staff, permissions, product catalog and unrelated records/events.
    return {key: value for key, value in state.items() if key != "serverTime"}


def ui_counts():
    return {action: len(commands) for action, commands in requests.items()}


def assert_read_only(context, headers, baseline, counts, label):
    current = snapshot(context, headers)
    assert stable_snapshot(current) == stable_snapshot(baseline), label + " changed persisted snapshot"
    assert ui_counts() == counts, label + " sent an operations command"
    return current


def root_card(page, reference):
    # Card title precedes identical Header/order metadata text. Scope all action
    # searches to its parent rather than matching the duplicate reference globally.
    title = page.get_by_text(reference, exact=True).first
    expect(title).to_be_visible(timeout=30000)
    card = title.locator("..")
    expect(card.get_by_role("button", name="طباعة التفاصيل", exact=True)).to_be_visible(timeout=30000)
    return card


def visit_orders(page, reference):
    # Explicit revisit refreshes the hook snapshot; do not assume live cross-user
    # synchronization or install polling to manufacture it.
    page.goto(preview + "/operations/orders")
    card = root_card(page, reference)
    assert_orders_only(page, reference)
    return card


def assert_orders_only(page, reference):
    expect(page.get_by_role("button", name="عهدة الإنتاج والمواد الخام", exact=True)).to_have_count(0)
    expect(page.get_by_role("button", name="تنفيذ الأمر " + reference, exact=True)).to_have_count(0)
    expect(page.get_by_role("button", name="طلب مواد خام للأمر " + reference, exact=True)).to_have_count(0)
    expect(page.get_by_role("button", name=re.compile(r"^(تنفيذ الأمر |طلب مواد خام للأمر )"))).to_have_count(0)


def assert_sender_cannot_receive(card):
    # The admin/creator is not the assigned manager. Hide the action altogether;
    # authority rejections for wrong actors are already covered by reducer tests.
    expect(card.get_by_role("button", name=LABELS["receive"], exact=True)).to_have_count(0)
    expect(card.get_by_role("button", name=LABELS["return"], exact=True)).to_have_count(0)


def decision_panel(card, field_label, confirmation):
    field = card.get_by_label(field_label, exact=True)
    expect(field).to_be_visible()
    panel = field.locator("xpath=ancestor::*[.//*[@aria-label='" + confirmation + "']][1]")
    expect(panel.get_by_role("button", name=confirmation, exact=True)).to_be_visible()
    return panel, field


def confirm_decision(page, panel, confirmation, action):
    before = len(requests.get(action, []))
    with page.expect_response(lambda response: urlparse(response.url).path == "/api/trpc/operations.command", timeout=30000):
        panel.get_by_role("button", name=confirmation, exact=True).click()
    assert len(requests.get(action, [])) == before + 1
    assert len(results.get(action, [])) == before + 1, "Decision was not accepted by the isolated server"
    return results[action][-1]["record"]


def check_layout(page, card, reference, width):
    page.evaluate("document.fonts && document.fonts.ready")
    buttons = [
        ("details", card.get_by_role("button", name="طباعة التفاصيل", exact=True)),
        ("history", card.get_by_role("button", name=re.compile(r"^طباعة (سجل الإجراءات|السجل)$"))),
        ("edit", card.get_by_role("button", name="تعديل أمر الإنتاج " + reference, exact=True)),
        ("delete", card.get_by_role("button", name="حذف أمر الإنتاج " + reference, exact=True)),
        ("resend", card.get_by_role("button", name=re.compile(r"^(إعادة إرسال وإشعار المستلم|إعادة إرسال)$"))),
    ]
    boxes = {}
    for key, button in buttons:
        expect(button).to_have_count(1)
        expect(button).to_be_visible()
        box = button.bounding_box()
        assert box and box["height"] >= 43.5 and box["width"] >= 43.5, "44px touch target: " + key
        boxes[key] = box
    card_box = card.bounding_box()
    assert card_box
    for key, box in boxes.items():
        assert box["width"] < card_box["width"] * 0.92, "An action must not become a solitary full-width button: " + key
        assert box["x"] >= -1 and box["x"] + box["width"] <= width + 1, "Action outside viewport: " + key
    first, second, third = boxes["details"], boxes["history"], boxes["edit"]
    # Wrapping follows the actual action order (resend, optional file, prints,
    # edit/delete). Do not require an arbitrary pair to straddle no row boundary.
    grouped = []
    for key, box in boxes.items():
        row = next((items for items in grouped if abs(items[0][1]["y"] - box["y"]) <= 2), None)
        if row is None:
            grouped.append([(key, box)])
        else:
            row.append((key, box))
    assert any(len(items) >= 2 for items in grouped), "Actions must be horizontal, not a vertical stack"
    if width >= 1000:
        assert abs(first["y"] - second["y"]) <= 2, "Print actions must be horizontal on desktop"
        assert first["x"] > second["x"], "RTL action order must start at the right"
        assert abs(first["y"] - third["y"]) <= 2, "Details/history/edit must share the desktop row"
        assert second["x"] > third["x"], "Edit must follow print actions in RTL"
    else:
        # If an individual implementation makes three controls small enough to
        # fit, verify the same RTL order; otherwise wrapping is intentional.
        if abs(first["y"] - third["y"]) <= 2:
            assert first["x"] > third["x"]
    bar = buttons[0][1].locator("xpath=ancestor::*[.//*[@aria-label='تعديل أمر الإنتاج " + reference + "']][1]")
    assert bar.evaluate("element => getComputedStyle(element).direction") == "rtl"
    metrics = page.evaluate("""() => ({
        viewport: innerWidth,
        document: document.documentElement.scrollWidth,
        body: document.body.scrollWidth,
        wide: [...document.querySelectorAll('body *')].filter(element => {
            const style = getComputedStyle(element), box = element.getBoundingClientRect();
            return style.display !== 'none' && style.visibility !== 'hidden' && box.width > 0 &&
                (box.left < -1 || box.right > innerWidth + 1);
        }).slice(0, 8).map(element => ({tag: element.tagName, label: element.getAttribute('aria-label')}))
    })""")
    assert metrics["document"] <= metrics["viewport"] + 1 and metrics["body"] <= metrics["viewport"] + 1, json.dumps(metrics, ensure_ascii=False)
    assert not metrics["wide"], "Clipped horizontal overflow: " + json.dumps(metrics, ensure_ascii=False)
    layout_evidence.append({"width": width, "rtl": True, "touch44": True, "boxes": boxes})


def changed_keys(left, right):
    return sorted(key for key in set(left) | set(right) if left.get(key) != right.get(key) or (key in left) != (key in right))


def assert_decision_delta(before, after, order_id, action, data_keys, removed_keys=(), actor_id=2):
    prior, current = record_in(before, order_id), record_in(after, order_id)
    assert after["revision"] == before["revision"] + 1
    assert current["version"] == prior["version"] + 1
    assert changed_keys(prior, current) == sorted(["data", "updatedAt", "version"] + (["status"] if action in ("order.return", "order.file") else []))
    assert changed_keys(prior["data"], current["data"]) == sorted(set(data_keys) | set(removed_keys))
    for key in removed_keys:
        assert key not in current["data"], "A returned order must invalidate " + key
    assert {row["id"]: row for row in before["records"] if row["id"] != order_id} == {row["id"]: row for row in after["records"] if row["id"] != order_id}
    assert {row["id"] for row in before["records"]} == {row["id"] for row in after["records"]}
    assert after["events"][:-1] == before["events"] and len(after["events"]) == len(before["events"]) + 1
    event = after["events"][-1]
    assert event["action"] == action and event["recordId"] == order_id and event["actorId"] == actor_id
    assert event["version"] == current["version"] and event.get("signature")
    assert event["snapshot"]["_status"] == current["status"]
    assert event["snapshot"]["_command"] == requests[action][-1]
    assert after["movements"] == before["movements"] == []
    for key in set(before) | set(after):
        if key not in ("revision", "records", "events", "serverTime"):
            assert before.get(key) == after.get(key), "Unexpected snapshot change: " + key
    assert not any(row["kind"] in ("batch", "yarn_request", "purchase_request", "stage") for row in after["records"])
    return {"action": action, "revisionDelta": 1, "recordFields": changed_keys(prior, current), "dataFields": changed_keys(prior["data"], current["data"]), "newEvents": 1}


with TemporaryDirectory(prefix="operations-order-decision-ui-") as fixture_dir, diagnostic_playwright() as p:
    pdf = Path(fixture_dir) / "isolated-order-decision-design.pdf"
    write_pdf(pdf)
    bundled = Path(p.chromium.executable_path)
    executable = str(bundled) if bundled.exists() else (shutil.which("chromium") or shutil.which("chromium-browser") or shutil.which("google-chrome"))
    browser = p.chromium.launch(headless=True, executable_path=executable, args=["--no-sandbox"])
    admin_context = browser.new_context(viewport={"width": 390, "height": 844}, service_workers="block")
    admin_context.route("**/api/**", isolated_route("admin"))
    admin = admin_context.new_page()
    login(admin, "operations-ui-test")
    admin.goto(preview + "/operations/orders")
    expect(admin.get_by_role("button", name="أمر إنتاج جديد", exact=True)).to_be_visible(timeout=30000)
    assert auth_by_actor.get("admin"), "Login/orders must provide real authenticated snapshot headers"
    admin_headers = dict(auth_by_actor["admin"])
    initial = snapshot(admin_context, admin_headers)
    recipient = next((actor for actor in initial["staff"] if actor["id"] == 2), None)
    assert recipient and recipient["department"] == "production" and recipient["role"] in ("manager", "supervisor", "admin"), "Use the isolated admin and production-director fixture seeds"
    assert not any(row["kind"] in ("batch", "yarn_request", "purchase_request", "stage") for row in initial["records"]) and not initial["movements"], "Use a clean isolated operations seed"
    uploaded = rpc(admin_context, "operationsFiles.upload", {"name": pdf.name, "mime": "application/pdf", "base64": base64.b64encode(pdf.read_bytes()).decode("ascii")}, admin_headers)
    assert uploaded["key"].startswith("private/operations/") and uploaded["name"] == pdf.name
    assert uploaded["mime"] == "application/pdf" and uploaded["size"] == pdf.stat().st_size
    basics = {"name": "جورب قرار أمر معزول " + uuid.uuid4().hex[:8], "size": "M", "color": "أبيض", "colorNumber": "001", "type": "رياضي", "yarnComposition": [{"name": "قطن ممشط", "percentage": 100}]}
    product = fixture_command(admin_context, "product.save", {**basics, "signature": fixture_signature}, admin_headers)
    order = fixture_command(admin_context, "order.submit", {**basics, "productId": product["id"], "productVersion": product["version"], "pairs": 36, "source": "warehouse", "customer": {"name": "عميل قرارات الواجهة المعزول", "responsible": "مسؤول اختبار", "phone": "0500000000"}, "dueAt": "2026-12-23T11:30:00.000Z", "orderKind": "sample", "instructions": "مراجعة القرار قبل أي تنفيذ", "attachments": [uploaded], "assigneeId": 2, "signature": fixture_signature}, admin_headers)
    assert order["kind"] == "production_order" and order["status"] == "sent" and order["assigneeId"] == 2
    reference, order_id = order["reference"], order["id"]
    assert order["data"]["attachments"][0]["key"] == uploaded["key"]
    assert not any(requests.values()), "API fixture setup is not a UI operations command"
    baseline = snapshot(admin_context, admin_headers)
    assert len([row for row in baseline["records"] if row["kind"] == "production_order" and row["id"] not in {item["id"] for item in initial["records"]}]) == 1
    sender_card = visit_orders(admin, reference)
    assert_sender_cannot_receive(sender_card)
    check_layout(admin, sender_card, reference, 390)

    director_context = browser.new_context(viewport={"width": 390, "height": 844}, service_workers="block")
    director_context.route("**/api/**", isolated_route("director"))
    director = director_context.new_page()
    login(director, "order-ui-production")
    production_icon = director.get_by_role("button", name="الإنتاج", exact=True)
    expect(production_icon).to_contain_text("1 عهدة جديدة بانتظار استلامك")
    assert production_icon.evaluate("element => getComputedStyle(element).borderColor") == "rgb(170, 52, 52)"
    production_icon.click()
    custody_tab = director.get_by_role("button", name="عهدة الإنتاج والمواد الخام", exact=True)
    expect(custody_tab).to_be_visible(timeout=30000)
    assert custody_tab.evaluate("element => getComputedStyle(element).backgroundColor") == "rgb(170, 52, 52)"
    for width, height in [(390, 844), (1366, 768)]:
        director.set_viewport_size({"width": width, "height": height})
        toolbar = [director.get_by_role("button", name=label, exact=True).bounding_box() for label in ["التشغيل والإنتاج", "عهدة الإنتاج والمواد الخام", "بدء إنتاج جديد", "دليل المكائن والورديات"]]
        assert all(box and box["height"] >= 43.5 and box["width"] < width * 0.92 for box in toolbar)
        if width >= 1000:
            assert max(box["y"] for box in toolbar) - min(box["y"] for box in toolbar) <= 2
        assert director.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        validation.mkdir(parents=True, exist_ok=True)
        director.screenshot(path=str(validation / f"production-new-custody-{width}.png"), full_page=True, animations="disabled")
    director.set_viewport_size({"width": 390, "height": 844})
    recipient_card = visit_orders(director, reference)
    expect(recipient_card.get_by_role("button", name=LABELS["receive"], exact=True)).to_be_enabled()
    expect(recipient_card.get_by_role("button", name=LABELS["return"], exact=True)).to_be_enabled()
    validation.mkdir(parents=True, exist_ok=True)
    director.screenshot(path=str(validation / "order-decision-recipient-mobile.png"), full_page=True, animations="disabled")
    before_counts = ui_counts()
    assert_read_only(admin_context, admin_headers, baseline, before_counts, "Recipient direct order visit")
    recipient_card.get_by_role("button", name=LABELS["receive"], exact=True).click()
    receipt_panel, receipt_notes = decision_panel(recipient_card, LABELS["receiptNotes"], LABELS["confirmReceive"])
    expect(receipt_notes).to_have_value("")
    assert_read_only(admin_context, admin_headers, baseline, before_counts, "Opening receipt")
    sign_in(director, receipt_panel)
    expect(receipt_panel.get_by_role("button", name=LABELS["confirmReceive"], exact=True)).to_be_enabled()
    assert_read_only(admin_context, admin_headers, baseline, before_counts, "Signing receipt with optional empty notes")
    receipt_note = "تمت مراجعة المواصفات واستلام الأمر للموافقة"
    receipt_notes.fill(receipt_note)
    accepted = confirm_decision(director, receipt_panel, LABELS["confirmReceive"], "order.receive")
    received_state = snapshot(admin_context, admin_headers)
    received = record_in(received_state, order_id)
    receipt_fields = ["receivedAt", "receivedBy", "receivedByName", "receivedVersion", "receivedSendCount", "receiveSignature", "receiptNotes"]
    receive_delta = assert_decision_delta(baseline, received_state, order_id, "order.receive", receipt_fields)
    assert accepted["id"] == received["id"] == order_id and received["status"] == "sent", "Receipt is metadata, not a renamed enum"
    assert received["data"]["receivedBy"] == 2 and received["data"]["receivedVersion"] == received["version"]
    assert received["data"]["receivedSendCount"] == received["data"]["sendCount"] == 1
    assert received["data"]["receiptNotes"] == receipt_note
    sender_card = visit_orders(admin, reference)
    expect(sender_card.get_by_text(LABELS["senderReceived"], exact=False).first).to_be_visible(timeout=30000)
    expect(sender_card.get_by_text(receipt_note, exact=False).first).to_be_visible()
    assert_sender_cannot_receive(sender_card)
    admin.screenshot(path=str(validation / "order-decision-sender-received.png"), full_page=True, animations="disabled")

    director.goto(preview)
    production_icon = director.get_by_role("button", name="الإنتاج", exact=True)
    expect(production_icon).to_be_visible(timeout=30000)
    expect(production_icon).not_to_contain_text("عهدة جديدة")
    assert production_icon.evaluate("element => getComputedStyle(element).borderColor") != "rgb(170, 52, 52)"
    recipient_card = visit_orders(director, reference)
    recipient_card.get_by_role("button", name=LABELS["return"], exact=True).click()
    return_panel, reason_field = decision_panel(recipient_card, LABELS["reason"], LABELS["confirmReturn"])
    return_notes = return_panel.get_by_label(LABELS["returnNotes"], exact=True)
    expect(return_notes).to_have_value("")
    reason_field.fill("")
    received_counts = ui_counts()
    assert_read_only(admin_context, admin_headers, received_state, received_counts, "Opening return")
    sign_in(director, return_panel)
    assert_read_only(admin_context, admin_headers, received_state, received_counts, "Signing return without a decision")
    empty_confirm = return_panel.get_by_role("button", name=LABELS["confirmReturn"], exact=True)
    if empty_confirm.is_enabled():
        empty_confirm.click()
        director.wait_for_timeout(200)
    else:
        expect(empty_confirm).to_be_disabled()
    assert_read_only(admin_context, admin_headers, received_state, received_counts, "Empty return reason")
    # Fill then draw a fresh signature; the first drawing above only establishes
    # that a missing reason is blocked even when a valid signature is present.
    return_panel.get_by_role("button", name="مسح", exact=True).first.click()
    # Signature retains its expanded canvas after saving. Collapse it so the
    # shared sign_in helper can deliberately reopen and draw the fresh signature.
    hide_pad = return_panel.get_by_role("button", name="إخفاء الرسم", exact=True)
    if hide_pad.count():
        hide_pad.click()
    reason = "يلزم تعديل تعليمات التصميم قبل بدء الإنتاج"
    notes = "توضيح لون الشعار وإعادة عرض المواصفات على المرسل"
    reason_field.fill(reason)
    return_notes.fill(notes)
    sign_in(director, return_panel)
    assert_read_only(admin_context, admin_headers, received_state, received_counts, "Editing return reason/notes and signing")
    returned_result = confirm_decision(director, return_panel, LABELS["confirmReturn"], "order.return")
    returned_state = snapshot(admin_context, admin_headers)
    returned = record_in(returned_state, order_id)
    return_fields = ["returnReason", "returnNotes", "returnedAt", "returnedBy", "returnedByName", "returnedTo", "returnedSendCount", "returnSignature", "returnCount", "returnPending"]
    return_delta = assert_decision_delta(received_state, returned_state, order_id, "order.return", return_fields, receipt_fields)
    assert returned_result["id"] == order_id and returned["status"] == "returned" and returned["data"]["returnPending"] is True
    assert returned["data"]["returnReason"] == reason and returned["data"]["returnNotes"] == notes
    assert returned["data"]["returnedBy"] == 2 and returned["data"]["returnedTo"] == order["ownerId"]
    assert returned["data"]["returnCount"] == 1 and returned["data"]["returnedSendCount"] == returned["data"]["sendCount"] == 1
    assert not any(key in returned["data"] for key in ("filedAt", "filedBy", "fileSignature", "filingReason", "completedAt")), "Returned must never become filed/completed"
    for key in ("id", "reference", "createdAt", "ownerId", "assigneeId"):
        assert returned[key] == order[key]
    for key in ("productId", "productVersion", "productSnapshot", "customer", "pairs", "dueAt", "yarnComposition", "attachments"):
        assert returned["data"][key] == record_in(baseline, order_id)["data"][key]
    sender_card = visit_orders(admin, reference)
    expect(sender_card.get_by_text(LABELS["senderReturned"], exact=False).first).to_be_visible(timeout=30000)
    expect(sender_card.get_by_text(reason, exact=False).first).to_be_visible()
    expect(sender_card.get_by_text(notes, exact=False).first).to_be_visible()
    assert_sender_cannot_receive(sender_card)
    check_layout(admin, sender_card, reference, 390)
    admin.screenshot(path=str(validation / "order-decision-sender-returned-mobile.png"), full_page=True, animations="disabled")
    admin.set_viewport_size({"width": 1366, "height": 768})
    check_layout(admin, sender_card, reference, 1366)
    admin.screenshot(path=str(validation / "order-actions-desktop.png"), full_page=True, animations="disabled")
    recipient_card = visit_orders(director, reference)
    for label in (LABELS["receive"], LABELS["return"]):
        control = recipient_card.get_by_role("button", name=label, exact=True)
        if control.count():
            expect(control).to_be_disabled()
    assert_read_only(admin_context, admin_headers, returned_state, {"order.receive": 1, "order.return": 1}, "Revisits/layout/screenshots after return")

    # Final creator decision is distinct from returned/returnPending. Filed is
    # archived/read-only, not a different caption for the unresolved return.
    sender_card.get_by_role("button", name="حفظ الطلب دون تنفيذ", exact=True).click()
    file_panel, file_reason_field = decision_panel(sender_card, "سبب حفظ الطلب دون تنفيذ", "تأكيد حفظ الطلب دون تنفيذ")
    filing_reason = "تعذر استكمال تعديل التصميم؛ حفظ نهائي دون إنتاج أو صرف"
    file_reason_field.fill(filing_reason)
    assert_read_only(admin_context, admin_headers, returned_state, ui_counts(), "Opening final filing and editing reason")
    sign_in(admin, file_panel)
    assert_read_only(admin_context, admin_headers, returned_state, ui_counts(), "Signing final filing without confirmation")
    filed_result = confirm_decision(admin, file_panel, "تأكيد حفظ الطلب دون تنفيذ", "order.file")
    filed_state = snapshot(admin_context, admin_headers)
    filed = record_in(filed_state, order_id)
    file_fields = ["filingReason", "filedAt", "filedBy", "filedByName", "fileSignature"]
    file_delta = assert_decision_delta(returned_state, filed_state, order_id, "order.file", file_fields, actor_id=order["ownerId"])
    assert filed_result["id"] == order_id and filed["status"] == "filed"
    assert filed["data"]["filingReason"] == filing_reason and filed["data"]["filedBy"] == order["ownerId"]
    assert filed["data"]["filedAt"] and not filed["data"].get("completedAt")
    assert filed["reference"] == reference and filed["createdAt"] == order["createdAt"]
    assert filed["data"]["returnReason"] == reason and filed["data"]["returnNotes"] == notes
    assert not any(key in filed["data"] for key in receipt_fields)

    admin.goto(preview + "/operations/orders")
    expect(admin.get_by_role("button", name="أمر إنتاج جديد", exact=True)).to_be_visible(timeout=30000)
    expect(admin.get_by_text(reference, exact=True)).to_have_count(0)
    assert_orders_only(admin, reference)
    archived_tab = admin.get_by_role("button", name="الأوامر المحفوظة", exact=True)
    expect(archived_tab).to_be_visible()
    archived_tab.click()
    archived_card = root_card(admin, reference)
    expect(archived_card.get_by_text("محفوظ دون تنفيذ", exact=False).first).to_be_visible()
    expect(archived_card.get_by_text(filing_reason, exact=False).first).to_be_visible()
    expect(archived_card.get_by_role("button", name="طباعة التفاصيل", exact=True)).to_be_enabled()
    expect(archived_card.get_by_role("button", name=re.compile(r"^طباعة (سجل الإجراءات|السجل)$"))).to_be_enabled()
    forbidden_archive_actions = re.compile(r"^(تعديل|حذف|إعادة إرسال|إرسال|حفظ الطلب|تم الاستلام والموافقة|تعديل والإعادة للمرسل|تنفيذ الأمر|طلب مواد خام)")
    expect(archived_card.get_by_role("button", name=forbidden_archive_actions)).to_have_count(0)
    assert_sender_cannot_receive(archived_card)
    director.goto(preview + "/operations/orders")
    expect(director.get_by_role("button", name="أمر إنتاج جديد", exact=True)).to_be_visible(timeout=30000)
    expect(director.get_by_text(reference, exact=True)).to_have_count(0)
    assert_orders_only(director, reference)
    recipient_archive = director.get_by_role("button", name="الأوامر المحفوظة", exact=True)
    if recipient_archive.count():
        recipient_archive.click()
        expect(director.get_by_text(reference, exact=True)).to_have_count(0)
    final_state = assert_read_only(admin_context, admin_headers, filed_state, {"order.receive": 1, "order.return": 1, "order.file": 1}, "Creator archive and recipient revisit")
    decisions = [event for event in final_state["events"] if event["recordId"] == order_id and event["action"] in ("order.receive", "order.return")]
    assert [event["action"] for event in decisions] == ["order.receive", "order.return"]
    assert decisions[0]["snapshot"]["receiptNotes"] == receipt_note
    assert decisions[1]["snapshot"]["returnReason"] == reason and decisions[1]["snapshot"]["returnNotes"] == notes
    filing_events = [event for event in final_state["events"] if event["recordId"] == order_id and event["action"] == "order.file"]
    assert len(filing_events) == 1 and filing_events[0]["snapshot"]["filingReason"] == filing_reason
    assert ui_counts() == {"order.receive": 1, "order.return": 1, "order.file": 1}, "Only three intentional UI commands are permitted"
    assert len(fixture_calls) == 3 and fixture_calls.count("operationsFiles.upload") == 1
    assert api_routes and not api_violations
    assert not errors, json.dumps(errors, ensure_ascii=False)
    print(json.dumps({"actualManagedPreview": True, "oneOrder": True, "realPrivatePdfUpload": True, "fixtureApiCalls": 3, "uiCommands": ui_counts(), "receiptInternallySent": True, "returnedNotFiled": True, "returnedWasPending": True, "finalFiledSeparateFromReturned": True, "filedHiddenFromDefaultAndRecipient": True, "creatorArchiveReadPrintOnly": True, "historyPreserved": True, "ordersHideProductionMaterialActions": True, "redHomeAndCustodyIcons": True, "alertClearsAfterReceipt": True, "horizontalProductionToolbar": True, "emptyReasonBlockedBeforeApi": True, "openAndSignRevisionUnchanged": True, "senderRevisitedAfterEachDecision": True, "snapshotDiffOnly": [receive_delta, return_delta, file_delta], "noBatchYarnMovements": True, "layout": [{"width": row["width"], "rtl": row["rtl"], "touch44": row["touch44"]} for row in layout_evidence], "allApiAndStorageIsolated": True, "runtimeErrors": 0, "factoryWrites": 0}, ensure_ascii=False), flush=True)
    browser.close()
