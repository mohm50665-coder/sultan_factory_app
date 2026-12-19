"""Exercise atomic multi-machine production and Rosso handoff in real Preview with isolated API/storage.

Run only through manus-webdev-test; this test never calls the factory API.
"""
import json
import os
import re
import shutil
import struct
import sys
import zlib
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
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
    page.get_by_label("زوج", exact=True).fill("36")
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


def material_requests_count():
    return sum(len(value) for key, value in requests.items() if key.startswith("yarn."))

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


def write_product_photo(path):
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)
    width = height = 32
    pixels = b''.join(b'\0' + bytes([35, 116, 81, 255]) * width for _ in range(height))
    path.write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(pixels)) + chunk(b'IEND', b''))


def finish_card(page, batch, first, second, waste, color, photo, custody, expected_remaining):
    card = page.get_by_text(f"إنتاج {batch['reference']}", exact=True).locator('..')
    pair_fields = card.get_by_label('زوج', exact=True)
    dozen_fields = card.get_by_label('درزن', exact=True)
    pair_fields.nth(0).fill(str(first))
    if first == 13:
        expect(dozen_fields.nth(0)).to_have_value('1.1')
        dozen_fields.nth(0).fill('1.11')
        expect(pair_fields.nth(0)).to_have_value('23')
        dozen_fields.nth(0).fill('1.1')
        expect(pair_fields.nth(0)).to_have_value('13')
    dozen_fields.nth(1).fill(f'0.{second}' if second else '0')
    expect(pair_fields.nth(1)).to_have_value(str(second))
    expect(card.get_by_label('عدد الإبر المستخدمة في الإنتاج', exact=True)).to_have_count(0)
    card.get_by_label('إبر تالفة أثناء الإنتاج', exact=True).fill('2')
    card.get_by_label('الهدر بالجرام', exact=True).fill(str(waste))
    weights = card.get_by_label('وزن المكون بالجرام', exact=True)
    assert weights.count() == 3
    for index, grams in enumerate((8, 1.5, 0.5)):
        weights.nth(index).fill(str(grams))
    for index, price in enumerate((20, 30, 40)):
        card.get_by_label('سعر الكيلو للمكون (ر.س — اختياري)', exact=True).nth(index).fill(str(price))
    card.get_by_label('تكلفة تصنيع الزوج (ر.س — اختياري)', exact=True).fill('0.3')
    review_technical = card.get_by_role('button', name='مراجعة واعتماد أحدث إصدار فني لهذه الدفعة', exact=True)
    if review_technical.count():
        review_technical.click()
    before = len(requests.get('batch.finishAndSend', []))
    # A product design PDF is not a product photograph; the new production form must demand a picture.
    card.get_by_role('button', name='حفظ الكميات وإنهاء التشغيل الآن', exact=True).click()
    assert len(requests.get('batch.finishAndSend', [])) == before
    assert card.get_by_role('button', name='موظف الروسو المستلم', exact=True).count() == 0
    with page.expect_file_chooser() as selected:
        card.get_by_role('button', name='من الجهاز', exact=True).click()
    selected.value.set_files(str(photo))
    expect(card.get_by_role('button', name=photo.name, exact=True)).to_be_visible(timeout=30000)
    card.get_by_role('button', name='صورة المنتج الفعلية من المرفقات الخاصة', exact=True).click()
    page.get_by_role('button', name=photo.name, exact=True).last.click()
    used = (first + second) * 10 + waste
    usage = card.get_by_text(re.compile(r'^الخيوط المستخدمة بالجرام — محسوبة آليًا:'))
    expect(usage).to_contain_text(str(used))
    assert usage.evaluate('element => getComputedStyle(element).color') == color
    assert card.get_by_label('الخيوط المستخدمة بالجرام (اختياري)', exact=True).count() == 0
    card.get_by_role('button', name='حفظ الكميات وإنهاء التشغيل الآن', exact=True).click()
    expect(card.get_by_role('button', name='موظف الروسو المستلم', exact=True)).to_be_visible()
    assert len(requests.get('batch.finishAndSend', [])) == before
    card.get_by_role('button', name='موظف الروسو المستلم', exact=True).click()
    page.get_by_role('button', name='موظف روسو الاختبار', exact=True).first.click()
    sign_in(page, card)
    with page.expect_response(lambda response: '/api/trpc/operations.command' in response.url, timeout=30000):
        card.get_by_role('button', name='تأكيد إنهاء التشغيل والتحويل إلى الروسو', exact=True).click()
    expect(card.get_by_text('الإنتاج أُرسل؛ تابع الاستلام من صندوق مراحل التصنيع.', exact=True)).to_be_visible(timeout=20000)
    saved = results['batch.finishAndSend'][-1]
    sent = saved['record']
    assert sent['id'] == batch['id'] and sent['status'] == 'sent'
    assert sent['data']['firstPairs'] == first and sent['data']['secondPairs'] == second
    assert 'needlesUsed' not in requests['batch.finishAndSend'][-1]['data']
    assert sent['data']['needles'] == 2
    assert sent['data']['yarnUsedGrams'] == used and sent['data']['wasteGrams'] == waste
    assert sent['data']['image'].startswith('private/operations/')
    assert abs(sent['data']['wastePercentage'] - waste / used * 100) < 1e-6
    stage = next(row for row in saved['records'] if row['kind'] == 'stage')
    assert stage['data']['stage'] == 'rosso' and stage['assigneeId'] == sent['data']['receiverId']
    assert stage['data']['batchId'] == sent['id'] and stage['data']['image'] == sent['data']['image']
    assert stage['data']['orderNumber'] == sent['data']['orderNumber']
    state = snapshot(page.context, headers_by_action['batch.finishAndSend'])
    account = next(row for row in state['records'] if row['id'] == custody['id'])
    assert account['data']['productionRemainingGrams'] == expected_remaining
    assert account['data']['productionConsumedGrams'] == 400 - expected_remaining
    assert account['data']['receivedGrams'] == 400
    assert account['data']['materials'][0]['receivedQuantity'] == 2
    # Retry the exact committed command. Real API must return idempotently without another deduction.
    retry = page.context.request.post(base + '/api/trpc/operations.command', headers=headers_by_action['batch.finishAndSend'], data={'json': requests['batch.finishAndSend'][-1]})
    assert retry.ok
    assert retry.json()['result']['data']['json']['idempotent'] is True
    retried = snapshot(page.context, headers_by_action['batch.finishAndSend'])
    assert retried['revision'] == state['revision']
    assert next(row for row in retried['records'] if row['id'] == custody['id'])['data']['productionRemainingGrams'] == expected_remaining
    return sent, stage


def failed_test(exc_type, value, traceback):
    for name in ('admin', 'director', 'warehouse', 'worker'):
        page = globals().get(name)
        if not page:
            continue
        try:
            Path(f'/tmp/production-custody-{name}-failure.txt').write_text(page.locator('body').inner_text())
            page.screenshot(path=f'/tmp/production-custody-{name}-failure.png', full_page=True)
        except Exception:
            pass
    sys.__excepthook__(exc_type, value, traceback)


@contextmanager
def diagnostic_playwright():
    with sync_playwright() as playwright:
        try:
            yield playwright
        except BaseException:
            failed_test(*sys.exc_info())
            raise

with TemporaryDirectory(prefix='operations-production-custody-ui-') as fixture_dir, diagnostic_playwright() as p:
    pdf = Path(fixture_dir) / 'order-product-design-test.pdf'
    photo = Path(fixture_dir) / 'isolated-product-photo.png'
    write_pdf(pdf)
    write_product_photo(photo)
    bundled = Path(p.chromium.executable_path)
    executable = str(bundled) if bundled.exists() else (shutil.which('chromium') or shutil.which('chromium-browser') or shutil.which('google-chrome'))
    browser = p.chromium.launch(headless=True, executable_path=executable, args=['--no-sandbox'])
    admin_context = browser.new_context(viewport={'width':390,'height':844})
    admin_context.route('**/api/**', route_api)
    admin = admin_context.new_page()
    login(admin, 'operations-ui-test')
    order = create_order(admin, pdf, first=True)
    assert order['data']['pairs'] == 36
    production_context = browser.new_context(viewport={'width':390,'height':844})
    production_context.route('**/api/**', route_api)
    director = production_context.new_page()
    login(director, 'order-ui-production')
    load_materials(director)
    director.get_by_role('button', name='استلام أمر الإنتاج', exact=True).click()
    sign(director)
    command_click(director, 'تأكيد استلام أمر الإنتاج')
    requested = submit_materials(director, order)
    warehouse_context = browser.new_context(viewport={'width':390,'height':844})
    warehouse_context.route('**/api/**', route_api)
    warehouse = warehouse_context.new_page()
    login(warehouse, 'materials-ui-warehouse')
    warehouse_accept(warehouse, requested)
    warehouse_reply(warehouse)
    custody = production_accept(director)
    assert custody['data']['receivedGrams'] == 400
    director.get_by_role('button', name=f"تنفيذ الأمر {order['reference']}", exact=True).click()
    before = len(requests.get('machine.syncApproved', []))
    director.get_by_role('button', name='استكمال قائمة المكائن المعتمدة', exact=True).first.click()
    assert len(requests.get('machine.syncApproved', [])) == before
    command_click(director, 'تأكيد استكمال قائمة المكائن المعتمدة')
    expected_machines = [f'RS{i}' for i in range(1,12)] + [f'RB{i}' for i in range(1,10)] + [f'NS{i}' for i in range(1,7)] + ['LT1', 'LT2']
    choices = director.get_by_role('checkbox')
    expect(choices).to_have_count(28, timeout=20000)
    assert choices.evaluate_all("elements => elements.map(element => element.getAttribute('aria-label'))") == ['اختيار الماكينة ' + name for name in expected_machines]
    first_box, second_box = choices.nth(0).bounding_box(), choices.nth(1).bounding_box()
    assert first_box and second_box and abs(first_box['y'] - second_box['y']) < 2 and first_box['x'] > second_box['x']
    # Every available checkbox can be selected; the application does not impose a two-machine cap.
    for machine in expected_machines:
        checkbox = director.get_by_role('checkbox', name='اختيار الماكينة ' + machine, exact=True)
        checkbox.click()
        expect(checkbox).to_be_checked()
    assert choices.evaluate_all("elements => elements.every(element => element.getAttribute('aria-checked') === 'true')")
    for machine in expected_machines[3:]:
        checkbox = director.get_by_role('checkbox', name='اختيار الماكينة ' + machine, exact=True)
        checkbox.click()
        expect(checkbox).not_to_be_checked()
    choose(director, 'الوردية', 'صباحية')
    director.get_by_role('button', name='عهدة خيوط مستلمة مرتبطة', exact=True).click()
    director.get_by_role('button', name=re.compile('^' + re.escape(custody['reference']))).click()
    sign(director)
    command_click(director, 'بدء المنتجات المحددة الآن')
    started = results['batch.startGroup'][-1]
    batches = started['records']
    assert len(requests['batch.startGroup']) == 1 and not requests.get('batch.start')
    assert len(batches) == 3 and len({batch['data']['machineId'] for batch in batches}) == 3
    assert all(batch['data']['orderId'] == order['id'] and batch['data']['yarnRequestId'] == custody['id'] for batch in batches)
    director.get_by_role('button', name='إخفاء البدء', exact=True).click()
    Path('.webdev/validation').mkdir(parents=True, exist_ok=True)
    director.screenshot(path='.webdev/validation/production-entry-fields-mobile.png', full_page=True)
    print('بدأ أمر واحد على ثلاث مكائن مختارة وعهدة واحدة مستلمة', flush=True)
    outputs = []
    consumed = 0
    for batch, first, second, waste, color in ((batches[0],13,1,5,'rgb(35, 116, 81)'), (batches[1],9,3,10,'rgb(170, 52, 52)'), (batches[2],8,2,6,'rgb(170, 52, 52)')):
        consumed += (first + second) * 10 + waste
        outputs.append(finish_card(director, batch, first, second, waste, color, photo, custody, 400-consumed))
    assert len(requests['batch.finishAndSend']) == 3 and not requests.get('batch.finish') and not requests.get('batch.send')
    state = snapshot(admin_context, headers_by_action['order.submit'])
    assert not state['movements']
    assert sum(row['data']['firstPairs'] + row['data']['secondPairs'] for row in state['records'] if row['kind'] == 'batch') == 36
    account = next(row for row in state['records'] if row['id'] == custody['id'])
    assert account['data']['productionConsumedGrams'] == consumed
    consumption_events = [event for event in state['events'] if event['recordId'] == custody['id'] and event['action'] == 'yarn.consume']
    assert len(consumption_events) == 3
    director.set_viewport_size({'width':1366,'height':768})
    director.screenshot(path='.webdev/validation/production-custody-completed-desktop.png', full_page=True)
    rosso_context = browser.new_context(viewport={'width':390,'height':844})
    rosso_context.route('**/api/**', route_api)
    worker = rosso_context.new_page()
    worker.on('pageerror', lambda error: errors.append(str(error)))
    worker.goto(preview + '/login')
    worker.get_by_placeholder('أدخل اسم المستخدم').fill('production-ui-rosso')
    worker.get_by_placeholder('أدخل كلمة المرور').fill('Sultan-Test-Only-2026!')
    worker.get_by_text('تسجيل الدخول', exact=True).click()
    expect(worker.get_by_role('button', name='مراحل التصنيع', exact=True)).to_be_visible(timeout=30000)
    worker.get_by_role('button', name='مراحل التصنيع', exact=True).click()
    expect(worker.get_by_text('استلام العهدة وتوثيق الوقت', exact=True)).to_have_count(3)
    for _, stage in outputs:
        card = worker.get_by_text(f"الروسو · {stage['reference']}", exact=True).locator('..')
        expect(card).to_contain_text(order['reference'])
        expect(card).to_contain_text('عينة اختبار المسار')
        sign_in(worker, card)
        with worker.expect_response(lambda response: '/api/trpc/operations.command' in response.url, timeout=30000):
            card.get_by_role('button', name='استلام العهدة وتوثيق الوقت', exact=True).click()
        received = results['stage.receive'][-1]['record']
        assert received['id'] == stage['id'] and received['status'] == 'received'
        assert received['data']['firstPairs'] == stage['data']['firstPairs'] and received['data']['secondPairs'] == stage['data']['secondPairs']
    assert not errors, json.dumps(errors, ensure_ascii=False)
    print(json.dumps({'actualManagedPreview':True,'structuredProductionFields':True,'all28CheckboxesSelectable':True,'threeMachinesOneShiftOneOrder':True,'pairs13AndDozen1point1':True,'bothGradesBidirectional':True,'productPhotoRequiredAndPrivateUpload':True,'usedNeedlesSeparateFromDamaged':True,'automaticYarnAndWaste':True,'custodyReceivedGrams':400,'actualConsumedGrams':consumed,'custodyRemainingGrams':400-consumed,'rawMaterialsNotDeductedAsGrams':True,'sameCommandRetryNeverDeductsTwice':True,'threeIndependentRossoReceipts':True,'finishedStockUnchanged':True,'allApiRequestsIsolated':True,'externalStorageIsolated':True,'runtimeErrors':0,'factoryWrites':0},ensure_ascii=False),flush=True)
    browser.close()
