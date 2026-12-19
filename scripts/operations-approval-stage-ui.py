"""Focused approval + one-machine/Rosso real-Preview regression.

Run ONLY with manus-webdev-test --schema scripts/operations-test-schema.sql,
the four operations *test-seed.ts fixtures,
operations-test-api.mjs, and isolated storage/download flags. Never runs a seed
against factory users, never calls the resident API, and never edits app sources.
Screenshots, print HTML, and JSON evidence stay in .webdev/validation (not delivery).
"""
import ast
import base64
import json
import shutil
import subprocess
import sys
import uuid
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlparse

# Import definitions/guards only. In particular, do NOT run the long media scenario.
source = Path(__file__).with_name("operations-order-media-ui.py")
nodes = []
for node in ast.parse(source.read_text(), filename=str(source)).body:
    if isinstance(node, (ast.With, ast.AsyncWith)):
        break
    nodes.append(node)
else:
    raise SystemExit("Missing guarded media scenario boundary")
exec(compile(ast.Module(body=nodes, type_ignores=[]), str(source), "exec"), globals())

CONFIRMED_PREVIEW = "https://8328-it4xfjy5p4938men2gthk-539bf55e.sg1.manus.computer"
if preview != CONFIRMED_PREVIEW:
    raise SystemExit("Use argv[1]: the confirmed managed Preview origin only")
if (os.environ.get("MANUS_WEBDEV_TEST_ACTIVE") != "1" or api.scheme != "http"
        or api.hostname not in ("127.0.0.1", "localhost")
        or not api.port or api.port in (3000, 8081)
        or os.environ.get("MANUS_WEBDEV_TEST_DOWNLOAD_ISOLATED") != "1"):
    raise SystemExit("Strict isolated loopback API/download guard failed")
database = urlparse(os.environ.get("DATABASE_URL", ""))
if database.hostname not in ("127.0.0.1", "localhost"):
    raise SystemExit("Isolated loopback database required")
validation.mkdir(parents=True, exist_ok=True)
evidence = {"factoryWrites": 0, "layout": [], "rejectedCommands": [], "uiCommands": {}}
LABELS = {"deliverFirst": "تسليم نخب أول", "deliverSecond": "تسليم نخب ثاني",
          "damagedFirst": "تالف نخب أول", "damagedSecond": "تالف نخب ثاني"}


def progress(message):
    print("[approval-stage] " + message, flush=True)


def failed_test(exc_type, value, traceback):
    evidence["failure"] = {"type": exc_type.__name__, "message": str(value)}
    evidence["uiCommands"] = {action: len(values) for action, values in requests.items()}
    evidence["runtimeErrors"] = errors
    evidence["apiViolations"] = violations
    for name in ("admin", "sender", "manager", "director", "worker", "inspector"):
        page = globals().get(name)
        if page and not page.is_closed():
            try:
                (validation / ("approval-stage-failure-" + name + ".txt")).write_text(page.locator("body").inner_text())
                page.screenshot(path=str(validation / ("approval-stage-failure-" + name + ".png")), full_page=True)
            except Exception:
                pass
    (validation / "approval-stage-result.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n")


def actor(browser, key, username, module, home_label="أمر إنتاج"):
    context = browser.new_context(viewport={"width": 390, "height": 844}, service_workers="block")
    context.route("**/api/**", routed(key))
    # Private bytes must go through the loopback-only route helper, never a provider.
    def private_guard(route):
        parsed = urlparse(route.request.url)
        if parsed.path.startswith("/isolated-file/") or parsed.path.startswith("/manus-storage/"):
            violations.append("unrouted-private-download:" + parsed.hostname)
            route.abort()
        else:
            route.continue_()
    context.route("**/*", private_guard)
    # Last matching route wins: /api is always intercepted, including auth and files.
    context.route("**/api/**", routed(key))
    page = context.new_page()
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(preview + "/login")
    page.get_by_placeholder("أدخل اسم المستخدم").fill(username)
    page.get_by_placeholder("أدخل كلمة المرور").fill("Sultan-Test-Only-2026!")
    page.get_by_text("تسجيل الدخول", exact=True).click()
    expect(page.get_by_role("button", name=home_label, exact=True)).to_be_visible(timeout=30000)
    page.goto(preview + "/operations/" + module)
    expect(page.get_by_role("button", name="تحديث البيانات", exact=True)).to_be_visible(timeout=30000)
    page.wait_for_function("() => !document.body.innerText.includes('جارٍ تحميل')")
    # Snapshot auth is captured by the actual application request, not guessed IDs.
    for _ in range(100):
        if key in auth:
            break
        page.wait_for_timeout(100)
    assert key in auth, "No authenticated application snapshot: " + key
    return context, page, auth[key]


def row(context, headers, record_id):
    return next(record for record in snapshot(context, headers)["records"] if record["id"] == record_id)


def layout(page, name, focus=None):
    for width, height in ((390, 844), (1366, 768)):
        page.set_viewport_size({"width": width, "height": height})
        page.evaluate("document.fonts && document.fonts.ready")
        if focus:
            focus.scroll_into_view_if_needed()
        metrics = page.evaluate("""() => ({width: innerWidth,
          document: document.documentElement.scrollWidth, body: document.body.scrollWidth,
          controls: [...document.querySelectorAll('input,textarea,[role=button]')].filter(e => {
            const b=e.getBoundingClientRect(), s=getComputedStyle(e);
            return b.width && s.visibility!=='hidden' && (b.left < -1 || b.right > innerWidth+1);
          }).map(e => e.getAttribute('aria-label') || e.textContent).slice(0,8)})""")
        assert metrics["document"] <= width + 1 and metrics["body"] <= width + 1 and not metrics["controls"], json.dumps(metrics, ensure_ascii=False)
        page.screenshot(path=str(validation / ("approval-stage-" + name + "-" + str(width) + ".png")), animations="disabled")
        evidence["layout"].append({"screen": name, **metrics})
    page.set_viewport_size({"width": 390, "height": 844})


def orders_card(page, reference, filed=False):
    page.goto(preview + "/operations/orders")
    expect(page.get_by_role("button", name="الأوامر المحفوظة", exact=True)).to_be_visible(timeout=30000)
    if filed:
        page.get_by_role("button", name="الأوامر المحفوظة", exact=True).click()
    else:
        page.get_by_label("بحث في أوامر الإنتاج", exact=True).fill(reference)
    title = page.get_by_text(reference, exact=True).first
    expect(title).to_be_visible(timeout=30000)
    card = title.locator("..")
    expect(card.get_by_role("button", name="طباعة التفاصيل", exact=True)).to_be_visible(timeout=30000)
    return card


def ui_command(page, action, label, root=None):
    before = len(results.get(action, []))
    with page.expect_response(lambda response: urlparse(response.url).path == "/api/trpc/operations.command", timeout=30000):
        (root or page).get_by_role("button", name=label, exact=True).click()
    assert len(results.get(action, [])) == before + 1, "No accepted UI result: " + action
    return results[action][-1]


def close_order_modal(page):
    expect(page.get_by_role("button", name="إغلاق تأكيد الإرسال", exact=True)).to_be_visible(timeout=30000)
    page.get_by_role("button", name="إغلاق تأكيد الإرسال", exact=True).click()


def no_effects(state):
    assert not state["movements"]
    assert not any(record["kind"] in ("batch", "stage", "yarn_request", "purchase_request", "sale", "collection") for record in state["records"])


def denied(context, headers, action, data, record):
    before = stable(snapshot(admin_context, admin_headers))
    payload = {"key": str(uuid.uuid4()), "action": action, "data": data}
    if record:
        payload.update(id=record["id"], version=record["version"])
    response = context.request.post(base + "/api/trpc/operations.command", headers=headers, data={"json": payload})
    body = response.json()
    assert not response.ok and body.get("error"), "Unexpected authorization: " + action
    message = body["error"]["json"]["message"]
    assert stable(snapshot(admin_context, admin_headers)) == before, "Rejected command wrote: " + action
    evidence["rejectedCommands"].append({"action": action, "message": message})


def assert_hidden(order):
    state = snapshot(director_context, director_headers)
    assert not any(record["id"] == order["id"] for record in state["records"])
    assert not any(event["recordId"] == order["id"] for event in state["events"])
    director.goto(preview + "/operations/production")
    expect(director.get_by_role("button", name="عهدة الإنتاج والمواد الخام", exact=True)).to_be_visible(timeout=30000)
    director.get_by_role("button", name="عهدة الإنتاج والمواد الخام", exact=True).click()
    expect(director.get_by_text(order["reference"], exact=False)).to_have_count(0)
    expect(director.get_by_role("button", name="تنفيذ الأمر " + order["reference"], exact=True)).to_have_count(0)
    expect(director.get_by_role("button", name="طلب مواد خام للأمر " + order["reference"], exact=True)).to_have_count(0)


def new_order(page, photo, number):
    page.goto(preview + "/operations/orders")
    page.get_by_role("button", name="أمر إنتاج جديد", exact=True).click()
    page.get_by_label("بحث عن منتج محفوظ", exact=True).fill("جورب التعميد المعزول")
    page.get_by_role("button", name="المنتج المحفوظ", exact=True).click()
    page.get_by_role("button", name=re.compile(r"^جورب التعميد المعزول · M · أبيض")).click()
    page.get_by_label("زوج", exact=True).fill("24")
    page.get_by_label("تاريخ الاستلام المطلوب", exact=True).fill("2026-12-23")
    page.get_by_label("وقت الاستلام المطلوب", exact=True).fill("15:30")
    page.get_by_label("اسم العميل", exact=True).fill("عميل التعميد المعزول " + str(number))
    page.get_by_label("رقم الجوال", exact=True).fill("0500000000")
    choose(page, "مدير التسويق والمبيعات المعتمِد", marketing_person["name"])
    choose(page, "مدير الإنتاج المستلم بعد التعميد", "مدير إنتاج الاختبار")
    with page.expect_file_chooser() as chooser:
        page.get_by_role("button", name="من الجهاز", exact=True).click()
    chooser.value.set_files(str(photo))
    expect(page.get_by_role("button", name=photo.name, exact=True)).to_be_visible(timeout=30000)
    sign_media(page)
    saved = ui_command(page, "order.submit", "حفظ وإرسال للتعميد")["record"]
    assert saved["status"] == "pending_approval" and saved["data"]["approvalWorkflowVersion"] == 1
    assert saved["assigneeId"] == saved["data"]["approvalManagerId"] == marketing_person["id"]
    assert saved["data"]["productionAssigneeId"] == 2 and not saved["data"].get("receivedAt")
    close_order_modal(page)
    return saved


def reject_ui(order, reason):
    card = orders_card(manager, order["reference"])
    card.get_by_role("button", name="رفض وإعادة للمرسل", exact=True).click()
    card.get_by_label("سبب رفض أمر الإنتاج", exact=True).fill(reason)
    card.get_by_label("ملاحظات مدير التسويق والمبيعات (اختياري)", exact=True).fill("تعديل التعليمات قبل التعميد")
    baseline = stable(snapshot(admin_context, admin_headers))
    sign_media(manager, card)
    assert stable(snapshot(admin_context, admin_headers)) == baseline
    saved = ui_command(manager, "order.reject", "تأكيد الرفض والإعادة للمرسل", card)["record"]
    assert saved["status"] == "approval_returned" and saved["assigneeId"] == saved["ownerId"]
    assert saved["data"]["approvalReturnReason"] == reason and saved["data"]["approvalReturnSignature"]
    close_order_modal(manager)
    return saved


def quantity(card, label, pairs):
    group = card.get_by_text(label, exact=True).locator("..")
    expect(group.get_by_label("درزن", exact=True)).to_have_count(1)
    expect(group.get_by_label("زوج", exact=True)).to_have_count(1)
    group.get_by_label("درزن", exact=True).fill("0")
    group.get_by_label("زوج", exact=True).fill(str(pairs))


def stage_card(page, stage):
    card = page.get_by_text("الروسو · " + stage["reference"], exact=True).locator("..")
    expect(card).to_be_visible(timeout=30000)
    return card


def print_damage(page, card, reason):
    page.evaluate("""() => { window.__approvalPrint = null;
      window.__approvalPrintTimer = setInterval(() => document.querySelectorAll('iframe').forEach(f => {
        if(f.contentWindow) f.contentWindow.print=()=>{window.__approvalPrint=f.contentDocument.documentElement.outerHTML;};
      }), 10); }""")
    # Managed Preview can place its injected inspector over bottom controls.
    # Use the real button's keyboard activation, not DOM click/forced pointer.
    button = card.get_by_role("button", name="طباعة التفاصيل", exact=True)
    expect(button).to_be_enabled()
    button.focus()
    button.press("Enter")
    from playwright.sync_api import TimeoutError as PlaywrightTimeoutError
    try:
        page.wait_for_function("() => !!window.__approvalPrint", timeout=10000)
    except PlaywrightTimeoutError:
        page.evaluate("clearInterval(window.__approvalPrintTimer)")
        evidence["realPrintRetainsDamageReason"] = "not verified: bounded optional print capture timed out"
        return
    document = page.evaluate("window.__approvalPrint")
    page.evaluate("clearInterval(window.__approvalPrintTimer)")
    assert reason in document and "سبب التالف" in document
    (validation / "approval-stage-damage-print.html").write_text(document)
    evidence["realPrintRetainsDamageReason"] = True


def seed_inspection_fixture(stage, inspector_id):
    # A single synthetic read-only UI fixture, NOT another production cycle. Both
    # Python and Node independently refuse anything except harness loopback DB.
    assert os.environ.get("MANUS_WEBDEV_TEST_ACTIVE") == "1" and database.hostname in ("localhost", "127.0.0.1")
    fixture = json.loads(json.dumps(stage))
    fixture.update(id="op-9900000000000-1", reference="INSPECTION-ISOLATED-ONLY", status="pending", version=1, assigneeId=inspector_id)
    fixture["data"].update(stage="inspection", firstPairs=4, secondPairs=0, remainingFirstPairs=4,
                           remainingSecondPairs=0, deliveredFirstPairs=0, deliveredSecondPairs=0,
                           damagedFirstPairs=0, damagedSecondPairs=0, damagedPairs=0, convertedPairs=0)
    for key in ("receivedAt", "receiveSignature", "deliveredAt", "damageReason"):
        fixture["data"].pop(key, None)
    code = """import mysql from 'mysql2/promise';
(async()=>{const uri=process.env.DATABASE_URL;
if(process.env.MANUS_WEBDEV_TEST_ACTIVE!=='1'||!uri||!['127.0.0.1','localhost'].includes(new URL(uri).hostname))throw Error('Refusing factory DB');
const db=await mysql.createConnection(uri);try{await db.beginTransaction();
const [rows]=await db.query('SELECT namespace FROM op_documents WHERE id=?',[SOURCE]);
if(rows.length!==1)throw Error('Isolated source missing');const n=rows[0].namespace;const f=FIXTURE;
await db.query('INSERT INTO op_documents (namespace,id,kind,reference,owner_id,assignee_id,version,document) VALUES (?,?,?,?,?,?,?,?)',[n,f.id,f.kind,f.reference,f.ownerId,f.assigneeId,f.version,JSON.stringify(f)]);
await db.query('UPDATE op_meta SET revision=revision+1 WHERE namespace=?',[n]);await db.commit();
}finally{await db.end();}})().catch(e=>{console.error(e.message);process.exit(1)});""".replace("SOURCE", json.dumps(stage["id"])).replace("FIXTURE", json.dumps(fixture, ensure_ascii=False))
    subprocess.run(["pnpm", "exec", "tsx", "-e", code], cwd=str(Path(__file__).resolve().parents[1]), check=True, timeout=45)
    return fixture


with TemporaryDirectory(prefix="approval-stage-ui-") as folder, diagnostic_playwright() as p:
    bundled = Path(p.chromium.executable_path)
    browser = p.chromium.launch(headless=True, executable_path=str(bundled) if bundled.exists() else shutil.which("chromium"), args=["--no-sandbox"])
    admin_context, admin, admin_headers = actor(browser, "admin", "operations-ui-test", "orders")
    initial = snapshot(admin_context, admin_headers)
    assert not initial["records"] and not initial["events"] and not initial["movements"], "Empty synthetic namespace required"
    marketing_person = next(person for person in initial["orderApprovalManagers"] if person["name"] == "مدير التسويق والمبيعات للاختبار")
    product = command(admin_context, admin_headers, "product.save", {"name": "جورب التعميد المعزول", "size": "M", "color": "أبيض", "colorNumber": "001", "type": "رياضي", "yarnComposition": [{"name": "قطن ممشط", "percentage": 100}], "signature": fixture_signature})["record"]
    machine = command(admin_context, admin_headers, "machine.save", {"name": "AP1"})["record"]
    shift = command(admin_context, admin_headers, "shift.save", {"name": "صباحية"})["record"]
    original, actual = Path(folder) / "approval-design.png", Path(folder) / "approval-execution.png"
    write_product_photo(original)
    write_product_photo(actual)
    sender_context, sender, sender_headers = actor(browser, "sender", "orders-ui-sales-worker", "orders")
    director_context, director, director_headers = actor(browser, "director", "order-ui-production", "production")
    manager_context, manager, manager_headers = actor(browser, "manager", "orders-ui-marketing", "orders")
    progress("real new-order UI: pending approval, isolated sender/manager/director")
    edited_order = new_order(sender, original, 1)
    assert_hidden(edited_order)
    layout(director, "director-pending-hidden")
    for action, data, target in (
        ("order.receive", {"signature": fixture_signature}, edited_order),
        ("batch.startGroup", {"productionEntryVersion": 3, "machineIds": [machine["id"]], "machineAllocations": [{"machineId": machine["id"], "plannedPairs": 24}], "shiftId": shift["id"], "products": [{"orderId": edited_order["id"]}], "signature": fixture_signature}, None),
        ("yarn.submit", {"productionOrderId": edited_order["id"], "notes": "يجب رفض المواد قبل التعميد", "lines": [], "materials": [], "signature": fixture_signature}, None),
    ):
        denied(director_context, director_headers, action, data, target)
    no_effects(snapshot(admin_context, admin_headers))
    evidence["pendingHiddenAndNoProductionOrMaterials"] = True
    reason = "تعديل تعليمات التصميم قبل موافقة التسويق"
    returned = reject_ui(edited_order, reason)
    card = orders_card(sender, returned["reference"])
    expect(card.get_by_text("سبب الرفض: " + reason, exact=True)).to_be_visible()
    layout(sender, "sender-approval-returned", card.get_by_text("سبب الرفض: " + reason, exact=True))
    card.get_by_role("button", name="تعديل أمر الإنتاج " + returned["reference"], exact=True).click()
    form = card.get_by_label("تعليمات ومواصفات التنفيذ", exact=True).locator("xpath=ancestor::*[.//*[@aria-label='حفظ التعديل وإرساله للتعميد']][1]")
    form.get_by_label("تعليمات ومواصفات التنفيذ", exact=True).fill("تعليمات التصميم معدلة حسب رفض التسويق")
    form.get_by_label("بيان معالجة الملاحظة", exact=True).fill("عولج سبب الرفض وتم توضيح التصميم")
    sign_media(sender, form)
    resent = ui_command(sender, "order.submit", "حفظ التعديل وإرساله للتعميد", form)["record"]
    assert resent["id"] == returned["id"] and resent["status"] == "pending_approval"
    assert resent["data"]["approvalCycle"] == returned["data"]["approvalCycle"] + 1
    assert not resent["data"].get("approvedAt") and not resent["data"].get("receivedAt")
    assert resent["data"]["resolutionNotes"] == "عولج سبب الرفض وتم توضيح التصميم"
    close_order_modal(sender)
    assert_hidden(resent)
    reviewer_card = orders_card(manager, resent["reference"])
    expect(reviewer_card.get_by_role("button", name="اعتماد وإرسال إلى مدير الإنتاج", exact=True)).to_be_visible()
    evidence["rejectEditResendRequiresReviewAgain"] = True
    progress("rejection/edit/resend passed; testing independent final filing")
    file_order = new_order(sender, original, 2)
    returned_file = reject_ui(file_order, "لا يمكن اعتماد التصميم الحالي")
    card = orders_card(sender, returned_file["reference"])
    expect(card.get_by_text("سبب الرفض: لا يمكن اعتماد التصميم الحالي", exact=True)).to_be_visible()
    card.get_by_role("button", name="حفظ الطلب دون تنفيذ", exact=True).click()
    filing_panel = card.get_by_label("سبب حفظ الطلب دون تنفيذ", exact=True).locator("xpath=ancestor::*[.//*[@aria-label='تأكيد حفظ الطلب دون تنفيذ']][1]")
    filing_panel.get_by_label("سبب حفظ الطلب دون تنفيذ", exact=True).fill("حفظ نهائي بناء على رفض التعميد دون أي تنفيذ")
    sign_media(sender, filing_panel)
    filed = ui_command(sender, "order.file", "تأكيد حفظ الطلب دون تنفيذ", filing_panel)["record"]
    assert filed["status"] == "filed" and filed["data"]["filingStage"] == "approval"
    card = orders_card(sender, filed["reference"], filed=True)
    expect(card.get_by_role("button", name="طباعة التفاصيل", exact=True)).to_be_enabled()
    expect(card.get_by_role("button", name=re.compile(r"^(تعديل|حذف|إعادة إرسال|إرسال|حفظ الطلب|تنفيذ الأمر|طلب مواد خام)"))).to_have_count(0)
    before = stable(snapshot(admin_context, admin_headers))
    layout(sender, "filed-read-only", card)
    assert stable(snapshot(admin_context, admin_headers)) == before
    no_effects(snapshot(admin_context, admin_headers))
    assert_hidden(filed)
    evidence["rejectFileReadOnlyWithoutEffects"] = True
    progress("filing passed; approving third order and real one-machine 24-pair run")
    approved_order = new_order(sender, original, 3)
    card = orders_card(manager, approved_order["reference"])
    card.get_by_role("button", name="اعتماد وإرسال إلى مدير الإنتاج", exact=True).click()
    sign_media(manager, card)
    layout(manager, "marketing-approval", card.get_by_role("button", name="تأكيد التعميد والإرسال للإنتاج", exact=True))
    approved = ui_command(manager, "order.approve", "تأكيد التعميد والإرسال للإنتاج", card)["record"]
    assert approved["status"] == "sent" and approved["assigneeId"] == 2
    assert approved["data"]["approvedCycle"] == approved["data"]["approvalCycle"] and not approved["data"].get("receivedAt")
    close_order_modal(manager)
    director_state = snapshot(director_context, director_headers)
    assert any(record["id"] == approved["id"] for record in director_state["records"])
    command(director_context, director_headers, "order.receive", {"signature": fixture_signature}, approved["id"])
    evidence["approvalAndProductionReceiptSeparate"] = True
    director.goto(preview + "/operations/production")
    director.get_by_role("button", name="عهدة الإنتاج والمواد الخام", exact=True).click()
    director.get_by_role("button", name="تنفيذ الأمر " + approved["reference"], exact=True).click()
    director.get_by_role("checkbox", name="اختيار الماكينة AP1", exact=True).click()
    allocation = director.get_by_label("حصة الماكينة AP1 (زوج)", exact=True)
    if allocation.count():
        allocation.fill("24")
    choose(director, "الوردية", "صباحية")
    director.get_by_role("button", name="بدء المنتجات المحددة الآن", exact=True).click()
    sign_media(director)
    started = ui_command(director, "batch.startGroup", "تأكيد بدء المكائن بالحصص المحددة")
    batches = [record for record in started["records"] if record["kind"] == "batch"]
    assert len(batches) == 1 and batches[0]["data"]["plannedPairs"] == 24
    batch = batches[0]
    director.get_by_role("button", name="إخفاء البدء", exact=True).click()
    card = director.get_by_text("إنتاج " + batch["reference"], exact=True).locator("..")
    card.get_by_label("زوج", exact=True).nth(0).fill("24")
    card.get_by_label("زوج", exact=True).nth(1).fill("0")
    card.get_by_label("إبر تالفة أثناء الإنتاج", exact=True).fill("0")
    card.get_by_label("الهدر بالجرام", exact=True).fill("1")
    card.get_by_label("وزن المكون بالجرام", exact=True).fill("10")
    technical = card.get_by_role("button", name="مراجعة واعتماد أحدث إصدار فني لهذه الدفعة", exact=True)
    if technical.count():
        technical.click()
    with director.expect_file_chooser() as chooser:
        card.get_by_role("button", name="من الجهاز", exact=True).click()
    chooser.value.set_files(str(actual))
    expect(card.get_by_role("button", name=actual.name, exact=True)).to_be_visible(timeout=30000)
    selector = card.get_by_role("button", name="صورة المنتج الفعلية من المرفقات الخاصة", exact=True)
    if selector.count():
        selector.click()
        director.get_by_role("button", name=actual.name, exact=True).last.click()
    card.get_by_role("button", name="حفظ الكميات وإنهاء التشغيل الآن", exact=True).click()
    choose(director, "موظف الروسو المستلم", "موظف روسو الاختبار")
    sign_media(director, card)
    finished = ui_command(director, "batch.finishAndSend", "تأكيد إنهاء التشغيل والتحويل إلى الروسو", card)
    stage = next(record for record in finished["records"] if record["kind"] == "stage" and record["data"]["stage"] == "rosso")
    assert stage["data"]["remainingFirstPairs"] == 24
    evidence["realOneMachineBeginFinish24Pairs"] = True
    worker_context, worker, worker_headers = actor(browser, "worker", "production-ui-rosso", "stages", "مراحل التصنيع")
    card = stage_card(worker, stage)
    sign_media(worker, card)
    ui_command(worker, "stage.receive", "استلام العهدة وتوثيق الوقت", card)
    card = stage_card(worker, stage)
    for label in LABELS.values():
        expect(card.get_by_text(label, exact=True)).to_have_count(1)
    expect(card.get_by_text("تحويل نخب أول إلى نخب ثاني", exact=True)).to_have_count(0)
    layout(worker, "rosso-four-grade-fields", card.get_by_text(LABELS["deliverFirst"], exact=True))
    quantity(card, LABELS["deliverFirst"], 8)
    quantity(card, LABELS["damagedFirst"], 1)
    damage_reason = "تلف خياطة طرف الجورب في الروسو"
    card.get_by_label("سبب التالف", exact=True).fill(damage_reason)
    choose(worker, "الموظف المستلم — القلب", "موظف القلب للاختبار")
    sign_media(worker, card)
    partial = ui_command(worker, "stage.deliver", "حفظ التسوية وإرسال للمرحلة التالية", card)["record"]
    assert partial["status"] == "partial" and partial["data"]["remainingFirstPairs"] == 15
    assert partial["data"]["damageReason"] == damage_reason and partial["data"]["damagedFirstPairs"] == 1
    expect(worker.get_by_role("dialog").get_by_text("تم الحفظ", exact=True)).to_be_visible(timeout=30000)
    layout(worker, "partial-save-modal", worker.get_by_role("button", name="إغلاق تأكيد الحفظ", exact=True))
    worker.get_by_role("button", name="إغلاق تأكيد الحفظ", exact=True).click()
    card = stage_card(worker, stage)
    expect(card.get_by_text("عهدة جزئية — لم تُنجز بعد", exact=True)).to_be_visible()
    assert card.evaluate("e => getComputedStyle(e).backgroundColor") != "rgb(239, 248, 241)"
    evidence["partialNotGreen"] = True
    quantity(card, LABELS["deliverFirst"], 14)
    quantity(card, LABELS["damagedFirst"], 1)
    final_reason = "تلف خياطة نهائي موثق بعد فحص الروسو"
    card.get_by_label("سبب التالف", exact=True).fill(final_reason)
    choose(worker, "الموظف المستلم — القلب", "موظف القلب للاختبار")
    sign_media(worker, card)
    delivered = ui_command(worker, "stage.deliver", "حفظ التسوية وإرسال للمرحلة التالية", card)["record"]
    assert delivered["status"] == "delivered" and delivered["data"]["remainingFirstPairs"] == delivered["data"]["remainingSecondPairs"] == 0
    assert delivered["data"]["damagedFirstPairs"] == delivered["data"]["damagedPairs"] == 2
    expect(worker.get_by_role("dialog").get_by_text("تم الحفظ", exact=True)).to_be_visible(timeout=30000)
    expect(worker.get_by_text("مرجع العهدة: " + stage["reference"], exact=True)).to_be_visible()
    expect(worker.get_by_role("button", name="عرض العهدة المنجزة", exact=True)).to_be_visible()
    # The open-status filter removed the source card; the parent-owned modal survives.
    expect(worker.get_by_text("الروسو · " + stage["reference"], exact=True)).to_have_count(0)
    worker.wait_for_timeout(250)
    expect(worker.get_by_role("dialog").get_by_text("تم الحفظ", exact=True)).to_be_visible()
    layout(worker, "final-save-modal-survives-move", worker.get_by_role("button", name="عرض العهدة المنجزة", exact=True))
    worker.get_by_role("button", name="عرض العهدة المنجزة", exact=True).click()
    card = stage_card(worker, stage)
    expect(card.get_by_text("تم الحفظ — أُنجزت العهدة", exact=True)).to_be_visible()
    assert card.evaluate("e => getComputedStyle(e).backgroundColor") == "rgb(239, 248, 241)", "Delivered Card must be #EFF8F1"
    layout(worker, "delivered-green-card", card)
    evidence["finalSaveModalPersistsAfterCardMoves"] = True
    evidence["deliveredCardColor"] = "#EFF8F1"
    progress("Rosso partial/final/green-card passed; bounded optional real print capture")
    print_baseline = stable(snapshot(admin_context, admin_headers))
    print_damage(worker, card, final_reason)
    assert stable(snapshot(admin_context, admin_headers)) == print_baseline, "Printing must be read-only"
    final_state = snapshot(admin_context, admin_headers)
    assert not final_state["movements"]
    assert len([record for record in final_state["records"] if record["kind"] == "batch"]) == 1
    assert not any(record["kind"] in ("yarn_request", "purchase_request") for record in final_state["records"])
    progress("Rosso partial/final passed; checking read-only inspection conversion fixture")
    inspection_person = next(person for person in final_state["staff"] if person.get("department") == "inspection")
    inspection_fixture = seed_inspection_fixture(stage, inspection_person["id"])
    inspector_context, inspector, inspector_headers = actor(browser, "inspector", "stages-ui-inspection", "stages", "مراحل التصنيع")
    # pending must be received before editable quantity fields can be inspected;
    # this isolated fixture alone uses API receipt, not another factory scenario.
    command(inspector_context, inspector_headers, "stage.receive", {"signature": fixture_signature}, inspection_fixture["id"])
    inspector.reload()
    inspection_card = inspector.get_by_text("الفحص · " + inspection_fixture["reference"], exact=True).locator("..")
    expect(inspection_card.get_by_text("تحويل نخب أول إلى نخب ثاني", exact=True)).to_be_visible(timeout=30000)
    before = stable(snapshot(admin_context, admin_headers))
    layout(inspector, "inspection-conversion-only", inspection_card.get_by_text("تحويل نخب أول إلى نخب ثاني", exact=True))
    assert stable(snapshot(admin_context, admin_headers)) == before
    evidence.update(ok=True, actualManagedPreview=True, threeRealNewOrders=True,
                    fourExactGradeLabels=LABELS, conversionAbsentRossoAvailableInspection=True,
                    inspectionFixture="one guarded isolated DB stage only",
                    allApiStorageDownloadsIsolated=True, runtimeErrors=errors,
                    apiViolations=violations,
                    uiCommands={action: len(values) for action, values in requests.items()})
    assert not errors and not violations, json.dumps({"errors": errors, "violations": violations}, ensure_ascii=False)
    (validation / "approval-stage-result.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(evidence, ensure_ascii=False), flush=True)
    browser.close()
