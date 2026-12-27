"""Read-only preview language acceptance; never logs in or writes factory data."""
import os
import json
from playwright.sync_api import sync_playwright

url = os.environ.get("SULTAN_PREVIEW_URL")
if not url:
    raise SystemExit("Set SULTAN_PREVIEW_URL to the current managed preview origin")
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path="/usr/bin/chromium", args=["--no-sandbox"])
    page = browser.new_page(viewport={"width": 1366, "height": 900})
    errors, requests = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: requests.append(request.url) if "displayTranslation.translate" in request.url else None)
    page.goto(url.rstrip("/") + "/login", wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(500)
    def visible_text(value):
        for item in page.get_by_text(value, exact=True).all():
            if item.is_visible():
                return item
        raise AssertionError("No visible language toggle: " + value)
    visible_text("English").click()
    page.wait_for_function("document.documentElement.lang === 'en'")
    page.wait_for_timeout(350)
    text = page.locator("body").inner_text()
    assert "Username" in text and "Password" in text, text
    assert page.locator("html").get_attribute("dir") == "ltr"
    visible_text("العربية").click()
    page.wait_for_function("document.documentElement.lang === 'ar'")
    assert "اسم المستخدم" in page.locator("body").inner_text()
    assert not requests, requests
    assert not errors, errors
    print(json.dumps({"realLoginToggle": True, "englishText": text, "noUnauthenticatedTranslationRequests": True, "pageErrors": errors}, ensure_ascii=False))
    browser.close()
