"""Focused warehouse cost/returns acceptance through real Preview with isolated API/DB/files.
No live accounts, factory writes, or paid services. Reuses the stable signature harness.
"""
import ast
import json
import shutil
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

source = Path(__file__).with_name("operations-commercial-ui.py")
nodes = []
for node in ast.parse(source.read_text(), filename=str(source)).body:
    if isinstance(node, (ast.With, ast.AsyncWith)):
        break
    nodes.append(node)
exec(compile(ast.Module(body=nodes, type_ignores=[]), str(source), "exec"), globals())

evidence = {"factoryWrites": 0, "steps": [], "layout": [], "denied": []}

def fail(exc_type, value, trace):
    evidence["failure"] = {"type": exc_type.__name__, "message": str(value)}
    evidence["runtimeErrors"] = errors
    for name in ("admin", "warehouse", "seller", "production"):
        page = globals().get(name)
        if page and not page.is_closed():
            try:
                (validation / ("warehouse-costs-failure-" + name + ".txt")).write_text(page.locator("body").inner_text())
                page.screenshot(path=str(validation / ("warehouse-costs-failure-" + name + ".png")), full_page=True)
            except Exception:
                pass
    (validation / "warehouse-costs-result.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n")

def account(browser, key, username, module="warehouse"):
    context = browser.new_context(viewport={"width": 390, "height": 844}, service_workers="block")
    context.route("**/api/**", routed(key))
    page = context.new_page()
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(preview + "/login")
    page.get_by_placeholder("أدخل اسم المستخدم").fill(username)
    page.get_by_placeholder("أدخل كلمة المرور").fill("Sultan-Test-Only-2026!")
    page.get_by_text("تسجيل الدخول", exact=True).click()
    page.wait_for_url(lambda url: "/login" not in url, timeout=30000)
    page.goto(preview + "/operations/" + module)
    expect(page.get_by_role("button", name="تحديث البيانات", exact=True)).to_be_visible(timeout=30000)
    page.wait_for_function("() => !document.body.innerText.includes('جارٍ تحميل')")
    for _ in range(150):
        if key in auth:
            break
        page.wait_for_timeout(100)
    assert key in auth
    return context, page, auth[key]

def screenshot_layout(page, name):
    for width, height in ((390, 844), (1366, 768)):
        page.set_viewport_size({"width": width, "height": height})
        metrics = page.evaluate("""() => ({width:innerWidth,document:document.documentElement.scrollWidth,body:document.body.scrollWidth,controls:[...document.querySelectorAll('input,textarea,[role=button]')].filter(e=>{const b=e.getBoundingClientRect(),s=getComputedStyle(e);return b.width&&s.visibility!=='hidden'&&(b.left < -1 || b.right > innerWidth+1)}).map(e=>e.getAttribute('aria-label')||e.textContent).slice(0,8)})""")
        assert metrics["document"] <= width + 1 and metrics["body"] <= width + 1 and not metrics["controls"], json.dumps(metrics, ensure_ascii=False)
        page.screenshot(path=str(validation / ("warehouse-costs-" + name + "-" + str(width) + ".png")), animations="disabled")
        evidence["layout"].append({"screen": name, **metrics})
    page.set_viewport_size({"width": 390, "height": 844})

def open_cost(page, product):
    refresh(page, "تكلفة المنتجات", module="warehouse")
    page.get_by_role("button", name="فتح المنتج " + product["reference"], exact=True).click()
    page.get_by_role("button", name="تعديل تكلفة المنتج", exact=True).click()

def review_cost(page):
    review = page.get_by_role("checkbox", name="راجعت الأوزان والأسعار وتكلفة التصنيع للنسخة الحالية", exact=True)
    review.click()
    expect(review).to_contain_text("☑")
    sign_media(page)

with TemporaryDirectory(prefix="warehouse-cost-fixtures-") as folder, diagnostic_playwright() as p:
    folder = Path(folder)
    photo = folder / "synthetic-cost-design.png"
    write_product_photo(photo)
    bundled = Path(p.chromium.executable_path)
    executable = str(bundled) if bundled.exists() else (shutil.which("chromium") or shutil.which("google-chrome"))
    browser = p.chromium.launch(headless=True, executable_path=executable, args=["--no-sandbox"])
    admin_context, admin, admin_headers = account(browser, "admin", "operations-ui-test")
    assert not snapshot(admin_context, admin_headers)["records"]
    warehouse_context, warehouse, warehouse_headers = account(browser, "warehouse", "commercial-warehouse")
    seller_context, seller, seller_headers = account(browser, "seller", "commercial-seller", "sales")
    baseline = snapshot(admin_context, admin_headers)
    manager_id = next(person["id"] for person in baseline["staff"] if person["department"] == "production" and person["role"] == "manager")
    uploaded = rpc(admin_context, "operationsFiles.upload", {"name": photo.name, "mime": "image/png", "base64": base64.b64encode(photo.read_bytes()).decode()}, admin_headers)
    basics = {"name": "جورب تكلفة أمر معزول", "size": "M", "color": "أبيض", "colorNumber": "001", "type": "رياضي", "yarnComposition": [{"name": "قطن ممشط", "percentage": 70}, {"name": "نايلون", "percentage": 30}]}
    order = command(admin_context, admin_headers, "order.submit", {**basics, "pairs": 24, "source": "warehouse", "customer": {"name": "عميل تكلفة معزول", "phone": "0500000000"}, "dueAt": "2026-12-23T11:30:00.000Z", "orderKind": "product", "attachments": [uploaded], "assigneeId": manager_id, "signature": fixture_signature})["record"]
    assert order["status"] == "pending_approval"
    master = next(row for row in snapshot(warehouse_context, warehouse_headers)["productCatalog"] if row["id"] == order["data"]["productId"])
    assert not snapshot(admin_context, admin_headers)["movements"]
    progress("A manually defined production-order product appears automatically in warehouse costs with no stock")
    open_cost(warehouse, master)
    expect(warehouse.get_by_text("تركيبة النسب:", exact=False)).to_be_visible()
    warehouse.get_by_label("وزن قطن ممشط للزوج (جرام)", exact=True).fill("12")
    warehouse.get_by_label("وزن نايلون للزوج (جرام)", exact=True).fill("8")
    warehouse.get_by_label("سعر كيلو قطن ممشط (ريال)", exact=True).fill("25")
    warehouse.get_by_label("سعر كيلو نايلون (ريال)", exact=True).fill("50")
    warehouse.get_by_label("تكلفة التصنيع للزوج (ريال)", exact=True).fill("0.3")
    review_cost(warehouse)
    warehouse.get_by_label("تكلفة التصنيع للزوج (ريال)", exact=True).fill("0.4")
    expect(warehouse.get_by_role("checkbox", name="راجعت الأوزان والأسعار وتكلفة التصنيع للنسخة الحالية", exact=True)).to_contain_text("☐")
    expect(warehouse.get_by_role("button", name="تأكيد حفظ تكلفة المنتج", exact=True)).to_be_disabled()
    warehouse.get_by_label("تكلفة التصنيع للزوج (ريال)", exact=True).fill("0.3")
    review_cost(warehouse)
    screenshot_layout(warehouse, "signed-editor")
    master = ui_command(warehouse, "product.cost", "تأكيد حفظ تكلفة المنتج")["record"]
    assert master["data"]["technicalProfile"]["pairWeightGrams"] == 20
    assert master["data"]["technicalProfile"]["yarnCostPerPair"] == 0.7
    assert master["data"]["technicalProfile"]["totalCostPerPair"] == 1
    assert master["data"]["costUpdatedBy"] == next(person["id"] for person in baseline["staff"] if person["department"] == "warehouse")
    assert not snapshot(admin_context, admin_headers)["movements"]
    progress("Signed prices calculate 20g pair / SAR 1 per pair / SAR 12 per dozen; edits invalidate signature")
    open_cost(warehouse, master)
    assert not warehouse.get_by_label("وزن قطن ممشط للزوج (جرام)", exact=True).count()
    warehouse.get_by_label("سعر كيلو قطن ممشط (ريال)", exact=True).fill("0")
    warehouse.get_by_label("سعر كيلو نايلون (ريال)", exact=True).fill("0")
    warehouse.get_by_label("تكلفة التصنيع للزوج (ريال)", exact=True).fill("0")
    review_cost(warehouse)
    master = ui_command(warehouse, "product.cost", "تأكيد حفظ تكلفة المنتج")["record"]
    assert master["data"]["technicalProfile"]["totalCostPerPair"] == 0
    assert master["data"]["technicalProfile"]["pairWeightGrams"] == 20
    open_cost(warehouse, master)
    warehouse.get_by_label("سعر كيلو نايلون (ريال)", exact=True).fill("")
    review_cost(warehouse)
    master = ui_command(warehouse, "product.cost", "تأكيد حفظ تكلفة المنتج")["record"]
    assert master["data"]["technicalProfile"]["yarnCostPerPair"] is None
    assert master["data"]["technicalProfile"]["totalCostPerPair"] is None
    screenshot_layout(warehouse, "details")
    assert not snapshot(admin_context, admin_headers)["movements"]
    denied(seller_context, seller_headers, "product.cost", {"components": [{"name": "قطن ممشط", "grams": 12, "unitPricePerKg": 25}, {"name": "نايلون", "grams": 8, "unitPricePerKg": 50}], "manufacturingCostPerPair": 0.3, "signature": fixture_signature}, master)
    progress("Stored weights remain read-only, explicit zero stays zero, missing price remains uncalculated, seller denied")
    customer = {"name": "عميل مرتجع معزول", "phone": "0500000001"}
    return_data = {"name": basics["name"], "size": "M", "color": "أبيض", "colorNumber": "001", "barcode": "COST-RETURN-001", "grade": "first", "pairs": 3, "customer": customer, "reason": "اختبار استلام معزول", "attachments": [], "signature": fixture_signature}
    returned = command(seller_context, seller_headers, "return.save", return_data)["record"]
    returned = command(seller_context, seller_headers, "return.send", {"signature": fixture_signature}, returned["id"])["record"]
    assert not snapshot(admin_context, admin_headers)["movements"]
    refresh(warehouse, "المرتجعات", module="warehouse")
    expect(warehouse.get_by_role("button", name="طلب مرتجع جديد", exact=True)).to_have_count(0)
    warehouse.get_by_role("button", name="استلام فعلي وإصدار فاتورة المرتجع", exact=True).first.click()
    warehouse.get_by_label("رقم فاتورة المرتجع", exact=True).fill("RET-COST-001")
    warehouse.get_by_label("تاريخ فاتورة المرتجع", exact=True).fill("2026-12-19")
    warehouse.get_by_label("قيمة المرتجع الفعلية (ريال)", exact=True).fill("3")
    sign_media(warehouse)
    returned = ui_command(warehouse, "return.receive", "تأكيد استلام المرتجع")["record"]
    assert returned["status"] == "received"
    state = snapshot(admin_context, admin_headers)
    assert len(state["movements"]) == 1 and state["movements"][0]["type"] == "return" and state["movements"][0]["pairs"] == 3
    original_command = requests["return.receive"][-1]
    repeat = rpc(warehouse_context, "operations.command", original_command, warehouse_headers)
    assert repeat["idempotent"] and len(snapshot(admin_context, admin_headers)["movements"]) == 1
    rejected = command(seller_context, seller_headers, "return.save", {**return_data, "pairs": 1, "reason": "مرتجع يحتاج مراجعة"})["record"]
    rejected = command(seller_context, seller_headers, "return.send", {"signature": fixture_signature}, rejected["id"])["record"]
    refresh(warehouse, "المرتجعات", module="warehouse")
    warehouse.get_by_role("button", name="رفض مسبب", exact=True).first.click()
    warehouse.get_by_label("سبب الرفض (للرفض فقط)", exact=True).fill("لم تصل البضاعة فعليًا")
    sign_media(warehouse)
    rejected = ui_command(warehouse, "return.reject", "تأكيد رفض المرتجع")["record"]
    assert rejected["status"] == "rejected" and len(snapshot(admin_context, admin_headers)["movements"]) == 1
    screenshot_layout(warehouse, "returns")
    progress("Warehouse receipt adds exactly 3 pairs once; resending/rejection has no inventory effect")
    assert not errors and not violations, json.dumps({"errors": errors, "violations": violations}, ensure_ascii=False)
    evidence.update(passed=True, runtimeErrors=errors, apiViolations=violations, costProduct=master["reference"], receivedReturn=returned["reference"], rejectedReturn=rejected["reference"])
    (validation / "warehouse-costs-result.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n")
    browser.close()
    progress("Focused warehouse acceptance passed")
