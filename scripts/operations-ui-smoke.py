"""Run ONLY inside manus-webdev-test with the dedicated synthetic UI account."""
import json
import os
from pathlib import Path
import shutil
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

base = os.environ.get("MANUS_WEBDEV_TEST_BASE_URL", "")
url = urlparse(base)
if os.environ.get("MANUS_WEBDEV_TEST_ACTIVE") != "1" or url.hostname not in ("127.0.0.1", "localhost") or url.port in (3000, 8081):
    raise SystemExit("Refusing UI writes outside the isolated harness")

out = Path(".webdev/validation")
out.mkdir(parents=True, exist_ok=True)
modules = ["التخطيط", "أمر إنتاج", "الإنتاج", "مراحل التصنيع", "المبيعات والتحصيل", "المرتجعات", "التقارير", "مؤشرات الأداء"]
with sync_playwright() as p:
    bundled = Path(p.chromium.executable_path)
    executable = str(bundled) if bundled.exists() else (shutil.which("chromium") or shutil.which("chromium-browser") or shutil.which("google-chrome"))
    browser = p.chromium.launch(headless=True, executable_path=executable, args=["--no-sandbox"])
    page = browser.new_page(viewport={"width": 1366, "height": 768})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(base + "/login")
    username = page.get_by_placeholder("أدخل اسم المستخدم")
    password = page.get_by_placeholder("أدخل كلمة المرور")
    username.fill("operations-ui-test")
    password.fill("Wrong-Test-Password")
    page.get_by_text("تسجيل الدخول", exact=True).click()
    expect(page.get_by_role("alert")).to_be_visible(timeout=20000)
    expect(username).to_have_value("operations-ui-test")
    expect(password).to_have_value("Wrong-Test-Password")
    password.fill("Sultan-Test-Only-2026!")
    page.get_by_text("تسجيل الدخول", exact=True).click()
    page.wait_for_url(base + "/", timeout=20000)
    for name in modules:
        expect(page.get_by_role("button", name=name, exact=True)).to_be_visible(timeout=10000)
    for width, height, name in [(1366, 768, "desktop"), (768, 1024, "tablet"), (390, 844, "mobile")]:
        page.set_viewport_size({"width": width, "height": height})
        for label in modules:
            expect(page.get_by_role("button", name=label, exact=True)).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"), "Unexpected horizontal overflow"
        first = page.get_by_role("button", name=modules[0], exact=True).bounding_box()
        second = page.get_by_role("button", name=modules[1], exact=True).bounding_box()
        assert abs(first["y"] - second["y"]) < 2, "Module gap makes an unintended one-column layout"
        page.screenshot(path=str(out / ("operations-home-" + name + ".png")), full_page=True)
    page.get_by_role("button", name="أمر إنتاج", exact=True).click()
    page.get_by_role("button", name="أمر إنتاج جديد", exact=True).click()
    page.get_by_label("درزن", exact=True).fill("3")
    page.get_by_label("زوج", exact=True).fill("0")
    expect(page.get_by_label("درزن", exact=True)).to_have_value("3")
    dozen_box = page.get_by_label("درزن", exact=True).bounding_box()
    pair_box = page.get_by_label("زوج", exact=True).bounding_box()
    assert abs(dozen_box["y"] - pair_box["y"]) < 2, "Dozen and pairs must remain side by side"
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"), "Order horizontal overflow"
    expect(page.get_by_text("36 زوج إجمالًا · الدرزن = 12 زوجًا", exact=True)).to_be_visible()
    page.get_by_role("button", name="نوع المنتج", exact=True).click()
    search = page.get_by_label("بحث في القائمة", exact=True)
    search.fill("ما")
    assert search.evaluate("e => e.parentElement.getBoundingClientRect().height") < 120, "Standalone field has vertical flex-basis whitespace"
    page.get_by_role("button", name="مانع انزلاق", exact=True).click()
    expect(page.get_by_role("button", name="نوع المنتج", exact=True)).to_contain_text("مانع انزلاق")
    expect(page.get_by_label("بحث في القائمة", exact=True)).to_be_hidden()
    page.screenshot(path=str(out / "operations-order-mobile.png"), full_page=True)
    assert not errors, "Browser runtime errors: " + json.dumps(errors)
    print(json.dumps({"isolated": True, "wrongPasswordErrorRetained": True, "actualLogin": True, "modules": len(modules), "viewports": 3, "threeDozenZeroPairs": 36, "searchAndSelection": True, "runtimeErrors": 0}, ensure_ascii=False))
    browser.close()
