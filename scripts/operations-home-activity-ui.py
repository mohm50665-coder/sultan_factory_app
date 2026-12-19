"""Real managed Home UI; all API/storage operations use the isolated test harness."""
import ast
import json
import re
import shutil
import sys
import uuid
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlparse

source = Path(__file__).with_name("operations-production-ui.py")
nodes = []
for node in ast.parse(source.read_text()).body:
    if isinstance(node, (ast.With, ast.AsyncWith)):
        break
    nodes.append(node)
exec(compile(ast.Module(body=nodes, type_ignores=[]), str(source), "exec"), globals())

auth_headers = {}

def isolated_route(route):
    if urlparse(route.request.url).path == "/api/trpc/operations.snapshot":
        auth_headers.update({key: value for key, value in route.request.headers.items() if key.lower() not in ("host", "cookie", "content-length")})
    route_api(route)

with diagnostic_playwright() as p:
    bundled = Path(p.chromium.executable_path)
    executable = str(bundled) if bundled.exists() else (shutil.which("chromium") or shutil.which("chromium-browser") or shutil.which("google-chrome"))
    browser = p.chromium.launch(headless=True, executable_path=executable, args=["--no-sandbox"])
    context = browser.new_context(viewport={"width": 390, "height": 844})
    context.route("**/api/**", isolated_route)
    admin = context.new_page()
    login(admin, "operations-ui-test")
    card = admin.get_by_role("button", name="عرض إجراءات اليوم", exact=True)
    expect(card).to_be_visible(timeout=30000)
    card.click()
    expect(admin.get_by_text("لا توجد إجراءات متاحة لك في هذا اليوم بتوقيت الرياض.", exact=True)).to_be_visible()
    admin.get_by_role("button", name="إغلاق إجراءات اليوم", exact=True).click()
    assert auth_headers
    records = []
    for action, name in [("machine.save", "ماكينة متابعة اليوم الأولى"), ("shift.save", "وردية متابعة اليوم"), ("machine.save", "ماكينة متابعة اليوم الثانية")]:
        response = context.request.post(base + "/api/trpc/operations.command", headers=auth_headers, data={"json": {"key": str(uuid.uuid4()), "action": action, "data": {"name": name}}})
        body = response.json()
        assert response.ok and body.get("result"), json.dumps(body, ensure_ascii=False)
        result = body["result"]["data"]["json"]
        records.append(result["record"])
    before = snapshot(context, auth_headers)
    with admin.expect_response(lambda response: "/api/trpc/operations.snapshot" in response.url):
        admin.get_by_role("button", name="تحديث", exact=True).click()
    expect(card).to_contain_text("3")
    Path(".webdev/validation").mkdir(parents=True, exist_ok=True)
    admin.screenshot(path=".webdev/validation/home-daily-actions-mobile.png", full_page=True, animations="disabled")
    card.click()
    rows = admin.get_by_role("button", name=re.compile("^عرض تفاصيل الإجراء "))
    expect(rows).to_have_count(3)
    chosen = next(event for event in before["events"] if event["recordId"] == records[0]["id"])
    admin.get_by_role("button", name="عرض تفاصيل الإجراء " + chosen["id"], exact=True).click()
    expect(admin.get_by_text("ماكينة متابعة اليوم الأولى", exact=True)).to_be_visible()
    admin.screenshot(path=".webdev/validation/home-daily-actions-details-mobile.png", full_page=True, animations="disabled")
    admin.get_by_role("button", name="إغلاق إجراءات اليوم", exact=True).click()
    admin.set_viewport_size({"width": 1366, "height": 768})
    card.click()
    expect(rows).to_have_count(3)
    admin.get_by_role("button", name="عرض تفاصيل الإجراء " + chosen["id"], exact=True).click()
    expect(admin.get_by_text("ماكينة متابعة اليوم الأولى", exact=True)).to_be_visible()
    admin.screenshot(path=".webdev/validation/home-daily-actions-details-desktop.png", full_page=True, animations="disabled")
    admin.get_by_role("button", name="إغلاق إجراءات اليوم", exact=True).click()
    after = snapshot(context, auth_headers)
    assert after["revision"] == before["revision"]
    for key in ("records", "events", "movements"):
        assert after[key] == before[key], "Viewing activity must never write " + key
    assert not any(requests.values()), "Opening and viewing must not send operations.command"
    assert not errors, json.dumps(errors, ensure_ascii=False)
    print(json.dumps({"actualManagedPreview": True, "clickCardOpensImmediately": True, "emptyState": True, "countMatchesThreeVisibleEvents": True, "clickEventShowsDetails": True, "mobileAndDesktop": True, "closeAndReopen": True, "ledgerUnchanged": True, "uiCommandWrites": 0, "allApiAndStorageIsolated": True, "factoryWrites": 0, "runtimeErrors": 0}, ensure_ascii=False), flush=True)
    browser.close()
