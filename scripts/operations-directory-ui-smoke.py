"""Check real published Web dropdowns while ALL API traffic uses the isolated test server."""
import json
import os
import shutil
import sys
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

base = os.environ.get("MANUS_WEBDEV_TEST_BASE_URL", "")
url = urlparse(base)
web = sys.argv[1].rstrip("/") if len(sys.argv) > 1 else ""
if os.environ.get("MANUS_WEBDEV_TEST_ACTIVE") != "1" or url.hostname not in ("127.0.0.1", "localhost") or url.port in (3000, 8081):
    raise SystemExit("Refusing traffic outside isolated test environment")
if not web.startswith("https://") or not urlparse(web).hostname:
    raise SystemExit("Supply the published Web origin")
machines = [*("RB" + str(n) for n in range(1,10)), "NS1", *("RS" + str(n) for n in range(1,12)), "LT1", "LT2"]
with sync_playwright() as p:
    bundled = Path(p.chromium.executable_path)
    executable = str(bundled) if bundled.exists() else (shutil.which("chromium") or shutil.which("google-chrome"))
    browser = p.chromium.launch(headless=True, executable_path=executable, args=["--no-sandbox"])
    page = browser.new_page(viewport={"width":390,"height":844})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    def isolated_api(route):
        requested = urlparse(route.request.url)
        target = base + requested.path + ("?" + requested.query if requested.query else "")
        headers = {k:v for k,v in route.request.headers.items() if k.lower() not in ("host", "cookie", "content-length")}
        response = route.fetch(url=target, headers=headers)
        route.fulfill(response=response)
    page.route("**/api/**", isolated_api)
    page.goto(web + "/login", timeout=30000)
    page.get_by_placeholder("أدخل اسم المستخدم").fill("operations-ui-test")
    page.get_by_placeholder("أدخل كلمة المرور").fill("Sultan-Test-Only-2026!")
    page.get_by_text("تسجيل الدخول",exact=True).click()
    page.get_by_role("button",name="الإنتاج",exact=True).click(timeout=30000)
    page.get_by_role("button",name="الماكينة",exact=True).click()
    for name in machines:
        expect(page.get_by_role("button",name=name,exact=True)).to_have_count(1)
    page.get_by_role("button",name="LT2",exact=True).click()
    expect(page.get_by_role("button",name="الماكينة",exact=True)).to_contain_text("LT2")
    page.get_by_role("button",name="الوردية",exact=True).click()
    for name in ("صباحية","مسائية","ليلية"):
        expect(page.get_by_role("button",name=name,exact=True)).to_have_count(1)
    page.get_by_role("button",name="ليلية",exact=True).click()
    expect(page.get_by_role("button",name="الوردية",exact=True)).to_contain_text("ليلية")
    Path(".webdev/validation").mkdir(parents=True,exist_ok=True)
    page.screenshot(path=".webdev/validation/restored-production-directory.png",full_page=True)
    page.goto(web + "/")
    page.get_by_role("button",name="إدارة المستخدمين",exact=True).click(timeout=20000)
    expect(page.get_by_text("المعروض: 1 · مفعّل: 1 · غير مفعّل: 0",exact=True)).to_be_visible(timeout=15000)
    assert not errors, json.dumps(errors)
    print(json.dumps({"realPublishedUI":True,"isolatedApi":True,"machines":len(machines),"shifts":3,"lastMachineSelectable":True,"nightShiftSelectable":True,"employeeManagementLoads":True,"runtimeErrors":0,"factoryWrites":0},ensure_ascii=False))
    browser.close()
