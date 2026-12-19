"""Real UI acceptance of an approved production plan as the sole source.
Run through manus-webdev-test with the operations and commercial synthetic seeds.
No production-order conversion, factory writes, paid calls or real accounts.
"""
import ast
import json
import shutil
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

source = Path(__file__).with_name("operations-warehouse-costs-ui.py")
nodes = []
for node in ast.parse(source.read_text(), filename=str(source)).body:
    if isinstance(node, (ast.With, ast.AsyncWith)):
        break
    nodes.append(node)
exec(compile(ast.Module(body=nodes, type_ignores=[]), str(source), "exec"), globals())
evidence = {"factoryWrites": 0, "steps": [], "layout": [], "denied": []}

def fail(exc_type, value, trace):
    evidence["failure"] = {"type": exc_type.__name__, "message": str(value)}
    for name in ("admin", "marketing", "production"):
        page = globals().get(name)
        if page and not page.is_closed():
            try:
                (validation / ("production-plan-failure-" + name + ".txt")).write_text(page.locator("body").inner_text())
                page.screenshot(path=str(validation / ("production-plan-failure-" + name + ".png")), full_page=True)
            except Exception:
                pass
    evidence.update(runtimeErrors=errors, apiViolations=violations)
    (validation / "production-plan-result.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n")

def submit(page, action, label):
    count = len(results.get(action, []))
    with page.expect_response(lambda r: urlparse(r.url).path == "/api/trpc/operations.command", timeout=30000):
        page.get_by_role("button", name=label, exact=True).press("Enter")
    assert len(results.get(action, [])) == count + 1
    return results[action][-1]

with TemporaryDirectory(prefix="plan-ui-fixtures-") as folder, diagnostic_playwright() as p:
    bundled = Path(p.chromium.executable_path)
    executable = str(bundled) if bundled.exists() else (shutil.which("chromium") or shutil.which("google-chrome"))
    browser = p.chromium.launch(headless=True, executable_path=executable, args=["--no-sandbox"])
    admin_context, admin, admin_headers = account(browser, "admin", "operations-ui-test", "planning")
    marketing_context, marketing, marketing_headers = account(browser, "marketing", "commercial-marketing", "planning")
    production_context, production, production_headers = account(browser, "production", "commercial-production", "production")
    assert not snapshot(admin_context, admin_headers)["records"]
    staff = snapshot(admin_context, admin_headers)["staff"]
    production_person = next(person for person in staff if person["department"] == "production" and person["role"] == "manager")
    basics = {"name": "جورب خطة معتمدة معزول", "size": "M", "color": "أبيض", "colorNumber": "0003", "type": "رياضي", "yarnComposition": [{"name": "قطن ممشط", "percentage": 100}]}
    product = command(admin_context, admin_headers, "product.save", {**basics, "signature": fixture_signature})["record"]
    first = command(admin_context, admin_headers, "machine.save", {"name": "RS1"})["record"]
    second = command(admin_context, admin_headers, "machine.save", {"name": "RS2"})["record"]
    shift = command(admin_context, admin_headers, "shift.save", {"name": "صباحية"})["record"]
    refresh(marketing, module="planning")
    choose(marketing, "منتج محفوظ لخطة الإنتاج", basics["name"] + " · M · أبيض · " + basics["type"])
    choose(marketing, "المسؤول", production_person["name"])
    marketing.get_by_label("زوج", exact=True).fill("24")
    marketing.get_by_label("من تاريخ", exact=True).fill("2026-12-19")
    marketing.get_by_label("إلى تاريخ", exact=True).fill("2026-12-24")
    sign_media(marketing)
    plan = submit(marketing, "goal.save", "حفظ الهدف")["record"]
    assert plan["data"]["productId"] == product["id"] and plan["data"]["target"] == 24
    assert not plan["data"].get("managerSignedVersion")
    start_data = {"sourceKind": "plan", "machineIds": [first["id"], second["id"]], "machineAllocations": [{"machineId": first["id"], "plannedPairs": 13}, {"machineId": second["id"], "plannedPairs": 11}], "shiftId": shift["id"], "productionEntryVersion": 3, "products": [{"planId": plan["id"]}], "attachments": [], "signature": fixture_signature}
    denied(production_context, production_headers, "batch.startGroup", start_data)
    denied(production_context, production_headers, "batch.start", {"machineId": first["id"], "shiftId": shift["id"], "name": basics["name"], "plannedPairs": 1, "signature": fixture_signature})
    progress("Plan saved through real planning UI; unapproved plan and source-free API production both refused")
    refresh(admin, module="planning")
    admin.get_by_role("button", name="توقيع مدير القسم", exact=True).click()
    manager_signing = admin.get_by_text(re.compile("^الموقّع:.*نسخة الهدف")).locator("..")
    sign_media(admin, manager_signing)
    expect(admin.get_by_role("button", name="حفظ توقيع المدير الموثّق", exact=True)).to_be_enabled()
    plan = submit(admin, "goal.signManager", "حفظ توقيع المدير الموثّق")["record"]
    assert plan["data"]["managerSignedVersion"] == plan["version"]
    assert plan["data"]["managerSignatureActorId"] != plan["data"]["signatureActorId"]
    production_snapshot = snapshot(production_context, production_headers)
    assert "planning" not in production_snapshot["permissions"]
    assert any(row["id"] == plan["id"] for row in production_snapshot["records"])
    assert not any(row["kind"] == "production_order" for row in snapshot(admin_context, admin_headers)["records"])
    refresh(production, module="production")
    production.get_by_role("button", name="بدء إنتاج جديد", exact=True).click()
    production.get_by_role("button", name="خطة إنتاج معتمدة", exact=True).click()
    production.get_by_role("button", name="خطة الإنتاج المعتمدة", exact=True).click()
    production.get_by_role("button", name=re.compile("^" + re.escape(plan["reference"]) + ".*")).click()
    production.get_by_role("checkbox", name="اختيار الماكينة RS1", exact=True).click()
    production.get_by_role("checkbox", name="اختيار الماكينة RS2", exact=True).click()
    choose(production, "الوردية", "صباحية")
    production.get_by_label("حصة الماكينة RS1 (زوج)", exact=True).fill("13")
    production.get_by_label("حصة الماكينة RS2 (زوج)", exact=True).fill("10")
    count = len(requests.get("batch.startGroup", []))
    production.get_by_role("button", name="بدء المنتجات المحددة الآن", exact=True).click()
    expect(production.get_by_role("button", name="تأكيد بدء المكائن بالحصص المحددة", exact=True)).to_have_count(0)
    assert len(requests.get("batch.startGroup", [])) == count
    production.get_by_label("حصة الماكينة RS2 (زوج)", exact=True).fill("11")
    production.get_by_role("button", name="بدء المنتجات المحددة الآن", exact=True).click()
    sign_media(production)
    screenshot_layout(production, "production-plan-signed-start")
    started = submit(production, "batch.startGroup", "تأكيد بدء المكائن بالحصص المحددة")
    batches = [row for row in started["records"] if row["kind"] == "batch"]
    assert len(batches) == 2 and sum(row["data"]["plannedPairs"] for row in batches) == 24
    assert all(row["data"]["sourceKind"] == "plan" and row["data"]["planId"] == plan["id"] and not row["data"].get("orderId") and row["data"]["sourceReference"] == plan["reference"] for row in batches)
    assert not snapshot(admin_context, admin_headers)["movements"]
    denied(production_context, production_headers, "batch.startGroup", start_data)
    state = snapshot(admin_context, admin_headers)
    assert len([row for row in state["records"] if row["kind"] == "batch"]) == 2
    assert not any(row["kind"] == "production_order" for row in state["records"])
    progress("Approved plan alone starts 13 + 11 pairs on two machines; under-allocation and duplicate source reservation refused")
    assert not errors and not violations, json.dumps({"errors": errors, "violations": violations}, ensure_ascii=False)
    evidence.update(passed=True, runtimeErrors=errors, apiViolations=violations, plan=plan["reference"], pairs=24, batchCount=2, withoutProductionOrder=True)
    (validation / "production-plan-result.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n")
    browser.close()
    progress("Approved production plan acceptance passed")
