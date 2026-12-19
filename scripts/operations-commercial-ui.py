"""Commercial v2 acceptance on real managed Preview with ephemeral API/DB/files only.
No factory users/data, no resident API writes, no external provider or paid calls.
Run with operations-test-schema.sql and the operations + commercial test seeds.
"""
import ast
import base64
import json
import shutil
import sys
import uuid
from datetime import datetime, timezone, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlparse
from contextlib import contextmanager

source = Path(__file__).with_name("operations-order-media-ui.py")
nodes = []
for node in ast.parse(source.read_text(), filename=str(source)).body:
    if isinstance(node, (ast.With, ast.AsyncWith)):
        break
    nodes.append(node)
exec(compile(ast.Module(body=nodes, type_ignores=[]), str(source), "exec"), globals())
_diagnostic_playwright = diagnostic_playwright
@contextmanager
def diagnostic_playwright():
    with _diagnostic_playwright() as p:
        try:
            yield p
        except BaseException:
            fail(*sys.exc_info())
            raise
assert preview == "https://8328-it4xfjy5p4938men2gthk-539bf55e.sg1.manus.computer"
assert os.environ.get("MANUS_WEBDEV_TEST_ACTIVE") == "1"
assert os.environ.get("MANUS_WEBDEV_TEST_DOWNLOAD_ISOLATED") == "1"
assert api.scheme == "http" and api.hostname in ("127.0.0.1", "localhost") and api.port not in (3000, 8081)
assert urlparse(os.environ.get("DATABASE_URL", "")).hostname in ("127.0.0.1", "localhost")
validation.mkdir(parents=True, exist_ok=True)
evidence = {"factoryWrites": 0, "steps": [], "layout": [], "denied": []}
previews = []

def progress(text):
    evidence["steps"].append(text)
    print("[commercial] " + text, flush=True)

def actor(browser, key, username):
    context = browser.new_context(viewport={"width": 390, "height": 844}, service_workers="block")
    context.route("**/api/**", routed(key))
    page = context.new_page()
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(preview + "/login")
    page.get_by_placeholder("أدخل اسم المستخدم").fill(username)
    page.get_by_placeholder("أدخل كلمة المرور").fill("Sultan-Test-Only-2026!")
    page.get_by_text("تسجيل الدخول", exact=True).click()
    expect(page.get_by_role("button", name="المبيعات والتحصيل", exact=True)).to_be_visible(timeout=30000)
    if key in ("admin", "warehouse"):
        expect(page.get_by_role("button", name="المستودعات", exact=True)).to_be_visible()
    page.goto(preview + ("/operations/warehouse" if key == "warehouse" else "/operations/sales"))
    expect(page.get_by_role("button", name="تحديث البيانات", exact=True)).to_be_visible(timeout=30000)
    page.wait_for_function("() => !document.body.innerText.includes('جارٍ تحميل')")
    for _ in range(150):
        if key in auth:
            break
        page.wait_for_timeout(100)
    assert key in auth, "Missing authenticated snapshot " + key
    return context, page, auth[key]

def refresh(page, tab=None, module="sales"):
    page.goto(preview + "/operations/" + module)
    expect(page.get_by_role("button", name="تحديث البيانات", exact=True)).to_be_visible(timeout=30000)
    page.wait_for_function("() => !document.body.innerText.includes('جارٍ تحميل')")
    if tab:
        page.get_by_role("button", name=tab, exact=True).first.click()

def ui_command(page, action, label):
    count = len(results.get(action, []))
    with page.expect_response(lambda r: urlparse(r.url).path == "/api/trpc/operations.command", timeout=30000):
        page.get_by_role("button", name=label, exact=True).press("Enter")
    assert len(results.get(action, [])) == count + 1, action
    close = page.get_by_role("button", name="إغلاق تأكيد الحفظ والإرسال", exact=True)
    if action not in ("stock.receive", "customer.importBatch"):
        expect(close).to_be_visible(timeout=15000)
        close.press("Enter")
        expect(close).not_to_be_visible(timeout=15000)
    return results[action][-1]

def sign_media(page, root=None):
    root = root or page
    draw = root.get_by_role("button", name="رسم التوقيع", exact=True).first
    draw.evaluate("element => element.scrollIntoView({block:'center',inline:'nearest'})")
    draw.click()
    canvas = root.get_by_text("وقّع هنا بإصبعك أو مؤشر الفأرة", exact=True).locator("..")
    canvas.evaluate("element => element.scrollIntoView({block:'center',inline:'nearest'})")
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    page.wait_for_timeout(150)
    canvas.evaluate("element => element.scrollIntoView({block:'center',inline:'nearest'})")
    box = canvas.bounding_box()
    assert box and box["height"] >= 150 and box["y"] >= 80 and box["y"] + box["height"] < page.viewport_size["height"] - 60, str(box)
    surface = canvas.element_handle()
    assert surface
    assert surface.evaluate("element => {const b=element.getBoundingClientRect(); return element.contains(document.elementFromPoint(b.x+b.width*.2,b.y+b.height*.4))}"), "Signature surface covered"
    page.mouse.move(box["x"] + box["width"] * 0.2, box["y"] + box["height"] * 0.4)
    page.mouse.down()
    for step in range(1, 13):
        page.mouse.move(box["x"] + box["width"] * (0.2 + step * 0.04), box["y"] + box["height"] * (0.4 + step * 0.015))
        page.wait_for_timeout(25)
    page.mouse.up()
    page.wait_for_function("element => element.querySelectorAll('svg path').length === 1", arg=surface)
    approve = root.get_by_text("اعتماد التوقيع", exact=True)
    approve.evaluate("element => element.scrollIntoView({block:'center',inline:'nearest'})")
    approve.click()
    expect(root.get_by_text("التوقيع الإلكتروني · محفوظ مع الإجراء", exact=False).first).to_be_visible()

def upload_ui(page, file, root=None):
    with page.expect_file_chooser() as chooser:
        (root or page).get_by_role("button", name="من الجهاز", exact=True).first.click()
    chooser.value.set_files(str(file))
    expect((root or page).get_by_role("button", name=file.name, exact=True).first).to_be_visible(timeout=30000)

def import_ui(page, file, customers=False):
    label = "اختيار ملف العملاء" if customers else "اختيار ملف المنتجات والمخزون"
    before = stable(snapshot(admin_context, admin_headers))
    with page.expect_file_chooser() as chooser:
        page.get_by_role("button", name=label, exact=True).click()
    with page.expect_response(lambda r: urlparse(r.url).path == "/api/trpc/operationsFiles.commercialImportPreview", timeout=30000) as response:
        chooser.value.set_files(str(file))
    data = response.value.json()
    assert response.value.ok and data.get("result"), json.dumps(data, ensure_ascii=False)
    result = data["result"]["data"]["json"]
    previews.append(result)
    expect(page.get_by_text("المعاينة صالحة:", exact=False)).to_be_visible(timeout=30000)
    assert stable(snapshot(admin_context, admin_headers)) == before, "Preview changed operations ledger"
    page.get_by_role("checkbox", name="راجعت جميع الصفوف والمطابقات والقيم والوحدات وأوافق على الإضافة الموقّعة دون استبدال", exact=True).click()
    sign_media(page)
    action = "customer.importBatch" if customers else "stock.receive"
    label = "حفظ العملاء كمسودات مراجعة غير نشطة" if customers else "تأكيد استلام صفوف المخزون المراجعة"
    return ui_command(page, action, label)

def denied(context, headers, action, data, target=None):
    before = stable(snapshot(admin_context, admin_headers))
    payload = {"key": str(uuid.uuid4()), "action": action, "data": data}
    if target:
        payload.update(id=target["id"], version=target["version"])
    response = context.request.post(base + "/api/trpc/operations.command", headers=headers, data={"json": payload})
    body = response.json()
    assert not response.ok and body.get("error"), "Unexpected acceptance " + action
    assert stable(snapshot(admin_context, admin_headers)) == before, "Denied command wrote " + action
    evidence["denied"].append({"action": action, "message": body["error"]["json"]["message"]})

def layout(page, name):
    for width, height in ((390, 844), (1366, 768)):
        page.set_viewport_size({"width": width, "height": height})
        metrics = page.evaluate("""() => ({width:innerWidth,document:document.documentElement.scrollWidth,body:document.body.scrollWidth,controls:[...document.querySelectorAll('input,textarea,[role=button]')].filter(e=>{const b=e.getBoundingClientRect(),s=getComputedStyle(e);return b.width&&s.visibility!=='hidden'&&(b.left < -1 || b.right > innerWidth+1)}).map(e=>e.getAttribute('aria-label')||e.textContent).slice(0,8)})""")
        assert metrics["document"] <= width + 1 and metrics["body"] <= width + 1 and not metrics["controls"], json.dumps(metrics, ensure_ascii=False)
        page.screenshot(path=str(validation / ("commercial-" + name + "-" + str(width) + ".png")), animations="disabled")
        evidence["layout"].append({"screen": name, **metrics})
    page.set_viewport_size({"width": 390, "height": 844})

def fail(exc_type, value, trace):
    evidence["failure"] = {"type": exc_type.__name__, "message": str(value)}
    evidence["runtimeErrors"] = errors
    for name in ("admin", "service", "warehouse", "seller", "marketing"):
        page = globals().get(name)
        if page and not page.is_closed():
            try:
                (validation / ("commercial-failure-" + name + ".txt")).write_text(page.locator("body").inner_text())
                page.screenshot(path=str(validation / ("commercial-failure-" + name + ".png")), full_page=True)
            except Exception:
                pass
    (validation / "commercial-result.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n")

with TemporaryDirectory(prefix="commercial-fixtures-") as folder, diagnostic_playwright() as p:
    import openpyxl
    from reportlab.pdfgen import canvas
    folder = Path(folder)
    photo = folder / "synthetic-proof.png"
    write_product_photo(photo)
    stock_file, customer_file = folder / "stock.xlsx", folder / "customers.xlsx"
    workbook = openpyxl.Workbook(); sheet = workbook.active
    sheet.append(["name", "size", "color", "colorNumber", "grade", "pairs"])
    sheet.append(["جورب تجاري معزول", "M", "أبيض", "001", "first", 24])
    sheet.append(["جورب صفري معزول", "S", "أسود", "002", "first", 0])
    workbook.save(stock_file)
    workbook = openpyxl.Workbook(); sheet = workbook.active
    sheet.append(["name", "responsible", "phone", "commercialRegistration", "taxNumber", "nationalAddress", "shopLicense"])
    sheet.append(["عميل تجاري معزول", "مسؤول الاختبار", "0500000000", "001234", "000987", "عنوان اختباري", "000456"])
    workbook.save(customer_file)
    text_pdf = folder / "stock-text.pdf"
    pdf = canvas.Canvas(str(text_pdf)); pdf.setFont("Helvetica", 12)
    for y, cells in ((780, ["name", "size", "color", "grade", "pairs"]), (750, ["PDF-stock", "M", "white", "first", "3"])):
        for x, cell in zip((30, 200, 290, 380, 470), cells): pdf.drawString(x, y, cell)
    pdf.save()
    scanned_pdf = folder / "scanned.pdf"
    pdf = canvas.Canvas(str(scanned_pdf)); pdf.drawImage(str(photo), 50, 100, 220, 220); pdf.save()
    bundled = Path(p.chromium.executable_path)
    executable = str(bundled) if bundled.exists() else (shutil.which("chromium") or shutil.which("google-chrome"))
    browser = p.chromium.launch(headless=True, executable_path=executable, args=["--no-sandbox"])
    sys.excepthook = fail
    admin_context, admin, admin_headers = actor(browser, "admin", "operations-ui-test")
    assert not snapshot(admin_context, admin_headers)["records"]
    service_context, service, service_headers = actor(browser, "service", "commercial-service")
    progress("Real isolated login and role-specific customer import")
    refresh(service, "دليل العملاء")
    imported = import_ui(service, customer_file, customers=True)
    customer = imported["record"]
    assert customer["status"] == "needs_review"
    assert not any(c["id"] == customer["id"] for c in snapshot(service_context, service_headers).get("customerCatalog", []))
    service.get_by_role("button", name="استكمال بيانات ومستندات العميل", exact=True).click()
    before = len(requests.get("customer.save", []))
    service.get_by_role("button", name="حفظ وتفعيل العميل", exact=True).click()
    assert len(requests.get("customer.save", [])) == before
    for group in ("السجل التجاري", "الرقم الضريبي", "العنوان الوطني", "رخصة المحل"):
        root = service.get_by_text(group + " — مستند إلزامي", exact=True).locator("..")
        upload_ui(service, photo, root)
    sign_media(service)
    customer = ui_command(service, "customer.save", "حفظ وتفعيل العميل")["record"]
    assert customer["status"] == "active"
    warehouse_context, warehouse, warehouse_headers = actor(browser, "warehouse", "commercial-warehouse")
    progress("Warehouse Excel preview reviewed, signed and committed; zero row has no movement")
    refresh(warehouse, "المخزون وتسجيل المنتجات", module="warehouse")
    assert not warehouse.get_by_role("button", name="الفواتير الفعلية", exact=True).count()
    assert not warehouse.get_by_role("button", name="التحصيل", exact=True).count()
    received = import_ui(warehouse, stock_file)
    assert len(received["record"]["data"]["lines"]) == 2
    state = snapshot(admin_context, admin_headers)
    assert len([m for m in state["movements"] if m["type"] == "in"]) == 1
    assert sum(m["pairs"] for m in state["movements"] if m["type"] == "in") == 24
    assert all(line.get("barcode") for line in received["record"]["data"]["lines"])
    duplicate = {"lines": previews[-1]["rows"] and [r["line"] for r in previews[-1]["rows"]], "source": previews[-1]["source"], "reviewed": True, "confirm": True, "signature": fixture_signature}
    denied(warehouse_context, warehouse_headers, "stock.receive", duplicate)
    duplicate["lines"][0]["pairs"] += 1
    denied(warehouse_context, warehouse_headers, "stock.receive", duplicate)
    progress("Real private PDF parse and explicit scanned-PDF refusal")
    for file, must_fail in ((text_pdf, False), (scanned_pdf, True)):
        uploaded = rpc(warehouse_context, "operationsFiles.upload", {"name": file.name, "mime": "application/pdf", "base64": base64.b64encode(file.read_bytes()).decode()}, warehouse_headers)
        response = warehouse_context.request.post(base + "/api/trpc/operationsFiles.commercialImportPreview", headers=warehouse_headers, data={"json": {"key": uploaded["key"], "mode": "stock"}})
        body = response.json()
        if must_fail:
            assert not response.ok and body.get("error"), "Scanned PDF falsely succeeded"
        else:
            assert response.ok and body.get("result"), json.dumps(body, ensure_ascii=False)
            assert body["result"]["data"]["json"]["rows"][0]["line"]["pairs"] == 3
    layout(warehouse, "warehouse")
    seller_context, seller, seller_headers = actor(browser, "seller", "commercial-seller")
    marketing_context, marketing, marketing_headers = actor(browser, "marketing", "commercial-marketing")
    denied(seller_context, seller_headers, "stock.receive", {"lines": [{"name": "غير مخول", "size": "M", "color": "أبيض", "grade": "first", "pairs": 1}], "signature": fixture_signature, "reviewed": True, "confirm": True})
    progress("Seller single-field search, actual stock and automatic barcode without product photo")
    seller.get_by_role("button", name="طلب عميل جديد", exact=True).click()
    choose(seller, "العميل من الدليل المعتمد", "عميل تجاري معزول • 0500000000")
    seller.get_by_label("اسم المنتج — اكتب أو اختر (حرفان فأكثر)", exact=True).fill("جو")
    expect(seller.get_by_text("نتائج مطابقة مرتبة:", exact=False)).to_be_visible()
    seller.get_by_role("button", name=re.compile("^جورب تجاري معزول.*")).first.click()
    seller.get_by_label("زوج", exact=True).fill("12")
    sign_media(seller)
    sale = ui_command(seller, "sales.save", "حفظ الطلب")["record"]
    assert sale["data"]["commercialWorkflowVersion"] == 2 and sale["data"]["lines"][0]["barcode"]
    assert len(snapshot(admin_context, admin_headers)["movements"]) == 1
    seller.get_by_role("button", name="إرسال إلى مدير التسويق", exact=True).press("Enter")
    sign_media(seller)
    sale = ui_command(seller, "sales.send", "إرسال إلى مدير التسويق")["record"]
    refresh(marketing)
    marketing.get_by_role("button", name="تعميد وإعادة لصاحب الطلب", exact=True).click()
    sign_media(marketing)
    sale = ui_command(marketing, "sales.approve", "تأكيد تعميد الطلب")["record"]
    assert sale["status"] == "approved_returned" and not sale["data"].get("warehouseReceivedAt")
    assert not any(r["id"] == sale["id"] for r in snapshot(warehouse_context, warehouse_headers)["records"])
    denied(warehouse_context, warehouse_headers, "sales.deliver", {"lines": [{"index": 0, "pairs": 1}], "mode": "partial", "signature": fixture_signature}, sale)
    refresh(seller)
    seller.get_by_role("button", name="إرسال الطلب المعتمد للمستودع", exact=True).click()
    sign_media(seller)
    sale = ui_command(seller, "sales.sendWarehouse", "تأكيد إرسال الطلب المعتمد للمستودع")["record"]
    assert sale["status"] == "approved" and sale["data"]["warehouseReceivedAt"] and sale["data"]["dueAt"]
    progress("Independent owner forwarding, warehouse dispatch without a financial invoice")
    refresh(warehouse, "طلبات المستودع المعتمدة", module="warehouse")
    warehouse.get_by_role("button", name="تسجيل التسليم الفعلي", exact=True).click()
    warehouse.get_by_role("checkbox", name=re.compile("^جورب تجاري معزول.*")).first.click()
    choose(warehouse, "نوع التسليم", "كلي")
    sign_media(warehouse)
    sale = ui_command(warehouse, "sales.deliver", "تأكيد صرف المستودع دون فاتورة")["record"]
    state = snapshot(admin_context, admin_headers)
    assert any(r["kind"] == "sales_dispatch" for r in state["records"])
    assert not any(r["kind"] == "invoice" for r in state["records"])
    assert len(state["movements"]) == 2
    progress("Actual credit invoice with mandatory attachment and explicit allocated transfer collection")
    refresh(seller, "الفواتير الفعلية")
    choose(seller, "العميل من الدليل المعتمد", "عميل تجاري معزول • 0500000000")
    seller.get_by_role("button", name="ربط طلب عميل (اختياري)", exact=True).click()
    seller.get_by_role("button", name=re.compile("^" + re.escape(sale["reference"]) + " • متاح للفوترة")).click()
    today = datetime.now(timezone(timedelta(hours=3))).date().isoformat()
    seller.get_by_label("رقم الفاتورة الفعلية", exact=True).fill("COMM-2026-1")
    seller.get_by_label("تاريخ الفاتورة الفعلية", exact=True).fill(today)
    seller.get_by_label("قيمة الفاتورة (ريال)", exact=True).fill("120")
    seller.get_by_label("زوج", exact=True).fill("12")
    choose(seller, "طريقة سداد الفاتورة", "آجل")
    seller.get_by_label("تاريخ استحقاق الفاتورة الآجلة", exact=True).fill(today)
    upload_ui(seller, text_pdf)
    sign_media(seller)
    invoice = ui_command(seller, "invoice.save", "حفظ الفاتورة الفعلية")["record"]
    assert len(snapshot(admin_context, admin_headers)["movements"]) == 2
    refresh(seller, "التحصيل")
    choose(seller, "العميل من الدليل المعتمد", "عميل تجاري معزول • 0500000000")
    seller.get_by_label("المبلغ المحصل (ريال)", exact=True).fill("40")
    seller.get_by_label("رقم سند التحصيل", exact=True).fill("RECEIPT-2026-1")
    seller.get_by_label("تاريخ سند التحصيل", exact=True).fill(today)
    choose(seller, "طريقة التحصيل", "تحويل")
    choose(seller, "تخصيص لفاتورة محددة (اختياري)", re.compile("^COMM-2026-1 • رصيد"))
    upload_ui(seller, photo)
    # Second attachment group has no uploaded evidence yet.
    empty_upload = seller.get_by_role("button", name="من الجهاز", exact=True).nth(1)
    with seller.expect_file_chooser() as chooser: empty_upload.click()
    chooser.value.set_files(str(text_pdf))
    expect(seller.get_by_role("button", name=text_pdf.name, exact=True)).to_be_visible(timeout=30000)
    sign_media(seller)
    collection = ui_command(seller, "collection.save", "حفظ التحصيل")["record"]
    assert collection["data"]["invoiceId"] == invoice["id"] and collection["data"]["receiptAttachments"] and collection["data"]["transferAttachments"]
    denied(seller_context, seller_headers, "collection.save", {"customerId": customer["id"], "amount": 1, "method": "transfer", "receiptNumber": "MISSING", "receiptDate": today, "signature": fixture_signature})
    progress("Zero-stock product creates signed production shortage with explicit 100-percent yarn composition and optional photo")
    refresh(seller, "طلبات العملاء")
    seller.get_by_role("button", name="طلب عميل جديد", exact=True).press("Enter")
    choose(seller, "العميل من الدليل المعتمد", "عميل تجاري معزول • 0500000000")
    seller.get_by_label("اسم المنتج — اكتب أو اختر (حرفان فأكثر)", exact=True).fill("صفري")
    seller.get_by_role("button", name=re.compile("^جورب صفري معزول.*")).first.press("Enter")
    seller.get_by_label("زوج", exact=True).fill("12")
    sign_media(seller)
    shortage_sale = ui_command(seller, "sales.save", "حفظ الطلب")["record"]
    seller.get_by_role("button", name="طلب إنتاج من الناقص", exact=True).press("Enter")
    seller.get_by_label("تاريخ الاستلام المطلوب", exact=True).fill(today)
    seller.get_by_label("وقت الاستلام المطلوب — بتوقيت الرياض", exact=True).fill("19:00")
    choose(seller, "نوع الخيط 1", "قطن ممشط")
    seller.get_by_label("النسبة المئوية 1", exact=True).fill("100")
    sign_media(seller)
    before_shortage = snapshot(admin_context, admin_headers)["movements"]
    ui_command(seller, "sales.toProduction", "إنشاء أمر إنتاج مرتبط")
    shortage_state = snapshot(admin_context, admin_headers)
    production = [record for record in shortage_state["records"] if record["kind"] == "production_order" and record["data"].get("salesOrderId") == shortage_sale["id"]]
    assert len(production) == 1 and production[0]["status"] == "pending_approval"
    assert production[0]["data"]["yarnComposition"] == [{"name": "قطن ممشط", "percentage": 100}]
    assert not production[0]["data"]["attachments"] and shortage_state["movements"] == before_shortage
    progress("Rejected request filed readonly without stock, invoice or collection effects")
    line = {k: v for k, v in sale["data"]["lines"][0].items() if k in ("name", "size", "color", "colorNumber", "barcode", "grade")}
    line["pairs"] = 1
    rejected = command(seller_context, seller_headers, "sales.save", {"customerId": customer["id"], "lines": [line], "signature": fixture_signature})["record"]
    command(seller_context, seller_headers, "sales.send", {"signature": fixture_signature}, rejected["id"])
    command(marketing_context, marketing_headers, "sales.reject", {"signature": fixture_signature, "reason": "رفض تجريبي مسبب"}, rejected["id"])
    before_movements = snapshot(admin_context, admin_headers)["movements"]
    filed = command(seller_context, seller_headers, "sales.file", {"signature": fixture_signature}, rejected["id"])["record"]
    assert filed["status"] == "filed" and snapshot(admin_context, admin_headers)["movements"] == before_movements
    denied(seller_context, seller_headers, "sales.send", {"signature": fixture_signature}, filed)
    refresh(seller, "التقارير والطباعة")
    layout(seller, "reports")
    layout(service, "customers")
    assert not errors, errors
    assert not violations, violations
    evidence["uiCommands"] = {action: len(values) for action, values in requests.items()}
    evidence["invoice"] = {"number": invoice["data"]["invoiceNumber"], "pairs": invoice["data"]["pairs"], "amount": invoice["data"]["amount"]}
    evidence["collection"] = {"amount": collection["data"]["amount"], "allocated": True}
    evidence["runtimeErrors"] = errors
    evidence["apiViolations"] = violations
    evidence["passed"] = True
    (validation / "commercial-result.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n")
    progress("Commercial isolated acceptance passed")
    browser.close()
