"""Real Preview deletion UI against the isolated API, database and storage only.

Run through manus-webdev-test with the same synthetic setup as operations-production-ui.py.
The synthetic production fixture is built through real authenticated API commands.
"""
import ast
import json
import re
import shutil
import sys
import uuid
from pathlib import Path
from tempfile import TemporaryDirectory

# Reuse the production runner's authenticated routing/UI utilities without running its scenario.
# Stop at its first top-level context manager; never execute any of its acceptance-flow actions.
source = Path(__file__).with_name("operations-production-ui.py")
tree = ast.parse(source.read_text(), filename=str(source))
helper_nodes = []
for node in tree.body:
    if isinstance(node, (ast.With, ast.AsyncWith)):
        break
    helper_nodes.append(node)
exec(compile(ast.Module(body=helper_nodes, type_ignores=[]), str(source), "exec"), globals())


def api_command(context, action, data=None, record_id=None, headers=None, key=None):
    auth = headers or headers_by_action["order.submit"]
    command = {"key": key or str(uuid.uuid4()), "action": action, "data": data or {}}
    if record_id:
        row = next(row for row in snapshot(context, auth)["records"] if row["id"] == record_id)
        command.update(id=record_id, version=row["version"])
    response = context.request.post(base + "/api/trpc/operations.command", headers=auth, data={"json": command})
    body = response.json()
    assert response.ok and "result" in body, json.dumps({"action": action, "body": body}, ensure_ascii=False)
    return body["result"]["data"]["json"], command


def deleted_count():
    return len(requests.get("order.deleteCascade", []))


with TemporaryDirectory(prefix="operations-order-cascade-ui-") as fixture_dir, diagnostic_playwright() as p:
    pdf = Path(fixture_dir) / "isolated-order-delete-design.pdf"
    write_pdf(pdf)
    bundled = Path(p.chromium.executable_path)
    executable = str(bundled) if bundled.exists() else (shutil.which("chromium") or shutil.which("chromium-browser") or shutil.which("google-chrome"))
    browser = p.chromium.launch(headless=True, executable_path=executable, args=["--no-sandbox"])
    context = browser.new_context(viewport={"width": 390, "height": 844})
    context.route("**/api/**", route_api)
    admin = context.new_page()
    login(admin, "operations-ui-test")
    order = create_order(admin, pdf, first=True)
    unrelated = create_order(admin, pdf)
    admin_headers = dict(headers_by_action["order.submit"])

    director_context = browser.new_context(viewport={"width": 390, "height": 844})
    director_context.route("**/api/**", route_api)
    director = director_context.new_page()
    login(director, "order-ui-production")
    load_materials(director)
    director.get_by_role("button", name="استلام أمر الإنتاج", exact=True).last.click()
    sign(director)
    command_click(director, "تأكيد استلام أمر الإنتاج")
    # Select the target explicitly via the authenticated director session, independent of card ordering.
    director_headers = dict(headers_by_action["order.receive"])
    state = snapshot(context, admin_headers)
    if next(row for row in state["records"] if row["id"] == order["id"])["status"] != "received":
        api_command(director_context, "order.receive", {"signature": results["order.receive"][-1]["record"]["data"]["receiveSignature"]}, order["id"], director_headers)
    signature = results["order.receive"][-1]["record"]["data"]["receiveSignature"]
    machine, _ = api_command(context, "machine.save", {"name": "CASCADE-UI-MACHINE"})
    shift, _ = api_command(context, "shift.save", {"name": "CASCADE-UI-SHIFT"})
    started, start_command = api_command(director_context, "batch.start", {"orderId": order["id"], "machineId": machine["record"]["id"], "shiftId": shift["record"]["id"], "signature": signature}, headers=director_headers)
    batch = started["record"]
    api_command(director_context, "batch.finish", {"firstPairs": 36, "secondPairs": 0, "needles": 0, "yarnUsedGrams": 0, "wasteGrams": 0, "components": [], "signature": signature}, batch["id"], director_headers)
    api_command(director_context, "batch.send", {"receiverId": 1, "signature": signature}, batch["id"], director_headers)
    for stage_name in ["rosso", "qalb", "kawiya", "inspection", "packing", "storage"]:
        state = snapshot(context, admin_headers)
        stage = next(row for row in state["records"] if row["kind"] == "stage" and row["data"].get("batchId") == batch["id"] and row["data"].get("stage") == stage_name)
        api_command(context, "stage.receive", {"signature": signature}, stage["id"])
        if stage_name != "storage":
            api_command(context, "stage.deliver", {"firstPairs": 36, "secondPairs": 0, "receiverId": 1, "signature": signature}, stage["id"])
    api_command(context, "label.create", {"packPairs": 12, "grade": "first", "price": 120, "count": 3}, stage["id"])
    api_command(context, "stock.transfer", {"labelsAttached": True, "signature": signature}, stage["id"])
    collection_data = {"customer": order["data"]["customer"], "amount": 500, "method": "receipt", "attachments": order["data"]["attachments"], "signature": signature}
    collection_result, _ = api_command(context, "collection.save", collection_data)
    collection = collection_result["record"]
    other_collection_result, _ = api_command(context, "collection.save", collection_data)
    other_collection = other_collection_result["record"]
    before = snapshot(context, admin_headers)
    assert any(movement.get("batchId") == batch["id"] for movement in before["movements"])
    assert next(row for row in before["records"] if row["id"] == order["id"])["status"] == "completed"
    unrelated_before = next(row for row in before["records"] if row["id"] == unrelated["id"])
    masters_before = [row for row in before["records"] if row["kind"] in ("product", "machine", "shift")]
    # Compare persisted snapshots on both sides. The raw creation receipt can
    # encode undefined optional fields as null via SuperJSON's separate metadata.
    other_collection_before = next(row for row in before["records"] if row["id"] == other_collection["id"])
    if other_collection_before != other_collection:
        print(json.dumps({"unselectedReceiptPersistedComparison": {
            "creation": other_collection, "persistedBeforeDeletion": other_collection_before,
        }}, ensure_ascii=False), flush=True)

    admin.goto(preview + "/operations/orders")
    # Product-scoped accessible labels make the two bottom actions unambiguous.
    edit = admin.get_by_role("button", name="تعديل أمر الإنتاج " + order["reference"], exact=True)
    delete = admin.get_by_role("button", name="حذف أمر الإنتاج " + order["reference"], exact=True)
    expect(delete).to_be_enabled(timeout=30000)
    expect(edit).to_be_disabled()
    edit.scroll_into_view_if_needed()
    left, right = edit.bounding_box(), delete.bounding_box()
    assert left and right and abs(left["y"] - right["y"]) < 2, "Edit and delete must share a horizontal row on mobile"
    Path(".webdev/validation").mkdir(parents=True, exist_ok=True)
    admin.screenshot(path=".webdev/validation/order-delete-actions-mobile.png", full_page=True)
    count_before = deleted_count()
    delete.click()
    assert deleted_count() == count_before, "Opening deletion must not write"
    # Labels intentionally follow the new shared deletion component's explicit review/final steps.
    reason = admin.get_by_label("سبب حذف أمر الإنتاج", exact=True)
    reason.fill("حذف أمر الاختبار بكامل إنتاجه ومراحله ومخزونه")
    confirmation = admin.get_by_text("حذف أمر الإنتاج وجميع عملياته المرتبطة", exact=True).locator("..")
    sign_in(admin, confirmation)
    admin.get_by_role("button", name="مراجعة الحذف الكامل", exact=True).click()
    assert deleted_count() == count_before, "Review must not write"
    admin.get_by_role("button", name="إلغاء الحذف", exact=True).click()
    assert deleted_count() == count_before, "Cancel must not write"
    expect(delete).to_be_visible()
    admin.set_viewport_size({"width": 1366, "height": 768})
    delete.click()
    admin.get_by_label("سبب حذف أمر الإنتاج", exact=True).fill("حذف أمر الاختبار بكامل إنتاجه ومراحله ومخزونه")
    confirmation = admin.get_by_text("حذف أمر الإنتاج وجميع عملياته المرتبطة", exact=True).locator("..")
    # Same-customer collections are never inferred: explicitly select only this
    # receipt and enter the actual removed amount, leaving the other one intact.
    confirmation.get_by_role("button", name="سند التحصيل المرتبط بأمر الإنتاج", exact=True).click()
    admin.get_by_role("button", name=re.compile("^" + re.escape(collection["reference"]) + " ·")).click()
    confirmation.get_by_role("button", name="إضافة سند التحصيل المحدد", exact=True).click()
    confirmation.get_by_label("المبلغ الفعلي المحذوف من " + collection["reference"] + " (ريال)", exact=True).fill("125.35")
    expect(confirmation.get_by_text("الأصلي: 500.00 ريال · المحذوف: 125.35 ريال · الباقي: 374.65 ريال", exact=True)).to_be_visible()
    sign_in(admin, confirmation)
    admin.get_by_role("button", name="مراجعة الحذف الكامل", exact=True).click()
    expect(admin.get_by_role("button", name="تأكيد الحذف النهائي لأمر الإنتاج وتوابعه", exact=True)).to_be_visible(timeout=10000)
    admin.screenshot(path=".webdev/validation/order-delete-review-desktop.png", full_page=True)
    command_click(admin, "تأكيد الحذف النهائي لأمر الإنتاج وتوابعه")
    expect(admin.get_by_text("تم حذف أمر الإنتاج وجميع عملياته المرتبطة بنجاح", exact=False).first).to_be_visible(timeout=30000)
    expect(delete).to_have_count(0)
    assert deleted_count() == count_before + 1
    result = results["order.deleteCascade"][-1]
    after = snapshot(context, admin_headers)
    root = next(row for row in after["records"] if row["id"] == order["id"])
    assert root["data"]["orderCascadeDeletion"]["orderId"] == order["id"]
    assert not any(row["id"] == batch["id"] or row["data"].get("batchId") == batch["id"] for row in after["records"])
    assert not any(movement.get("batchId") == batch["id"] for movement in after["movements"])
    assert next(row for row in after["records"] if row["id"] == unrelated["id"]) == unrelated_before
    assert [row for row in after["records"] if row["kind"] in ("product", "machine", "shift")] == masters_before
    assert next(row for row in after["records"] if row["id"] == collection["id"])["data"]["amount"] == 374.65
    other_collection_after = next(row for row in after["records"] if row["id"] == other_collection["id"])
    assert other_collection_after == other_collection_before, json.dumps({"unselectedReceiptBefore": other_collection_before, "unselectedReceiptAfter": other_collection_after}, ensure_ascii=False)
    assert requests["order.deleteCascade"][-1]["data"]["financialAdjustments"] == [{"recordId": collection["id"], "amount": 125.35}]
    assert root["data"]["orderCascadeDeletion"]["financialEffects"] == [{"recordId": collection["id"], "kind": "collection", "reference": collection["reference"], "originalAmount": 500, "removedAmount": 125.35, "remainingAmount": 374.65, "requiresAmount": True}]
    # A lost response can be retried with the exact key and does not perform a second deletion.
    retry = context.request.post(base + "/api/trpc/operations.command", headers=admin_headers, data={"json": requests["order.deleteCascade"][-1]})
    assert retry.ok and retry.json()["result"]["data"]["json"]["idempotent"] is True
    assert snapshot(context, admin_headers)["revision"] == after["revision"]
    # A stale production start must never resurrect the removed batch/order.
    old = director_context.request.post(base + "/api/trpc/operations.command", headers=director_headers, data={"json": start_command})
    assert not old.ok or old.json().get("error"), "An old production command must be rejected after cascade deletion"
    assert snapshot(context, admin_headers)["revision"] == after["revision"]
    admin.screenshot(path=".webdev/validation/order-delete-success-desktop.png", full_page=True)
    director.goto(preview + "/operations/production")
    expect(director.get_by_text(batch["reference"], exact=False)).to_have_count(0)
    admin.goto(preview + "/operations/stages")
    expect(admin.get_by_text(batch["reference"], exact=False)).to_have_count(0)
    assert not errors, json.dumps(errors, ensure_ascii=False)
    print(json.dumps({"realManagedPreview": True, "horizontalMobileEditDelete": True, "completedOrderDeleteEnabled": True, "reviewCancelNoWrites": True, "storedProductionAndAllStagesRemoved": True, "stockRemoved": True, "actualPartialCollectionRemoved": 125.35, "actualCollectionRemainder": 374.65, "sameCustomerUnselectedReceiptProtected": True, "unrelatedOrderProtected": True, "masterDataProtected": True, "sameKeyRetryIdempotent": True, "oldProductionKeyCannotResurrect": True, "successOnlyAfterConfirmedReceipt": True, "allApiAndStorageIsolated": True, "runtimeErrors": 0, "factoryWrites": 0, "deletedCounts": result["record"]["data"]["orderCascadeDeletion"]["counts"]}, ensure_ascii=False), flush=True)
    browser.close()
