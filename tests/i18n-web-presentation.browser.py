from pathlib import Path
import subprocess
import tempfile
import json
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
NOTE = "تعطل التشغيل التجريبي لأن القطعة الاحتياطية لم تصل بعد"
NAME = "مؤسسة الاختبار الصناعية"
with tempfile.TemporaryDirectory(prefix="sultan-i18n-") as directory:
    bundle = Path(directory) / "browser.js"
    subprocess.run(["pnpm", "exec", "esbuild", "tests/i18n-web-presentation.browser.tsx", "--bundle", "--platform=browser", "--format=iife", "--outfile=" + str(bundle)], cwd=ROOT, check=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, executable_path="/usr/bin/chromium", args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1366, "height": 900})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.set_content('<html lang="ar" dir="rtl"><head></head><body><div id="app"></div></body></html>')
        page.add_script_tag(path=str(bundle))
        page.wait_for_selector("#label")
        originals = page.locator("#name, #notes, #password").evaluate_all("nodes => nodes.map(n => n.value)")
        page.evaluate("values => { window.translations = values; window.setLanguage('en'); }", {NOTE: "The test operation stopped because the spare part has not arrived yet", NAME: "Industrial Test Establishment", "صور المنتج": "Product photos", "الملاحظات": "Notes"})
        page.wait_for_function("document.querySelector('#label').textContent === 'Monthly goals'")
        page.wait_for_function("!/[\\u0621-\\u064a]/.test(document.querySelector('#name').placeholder)")
        page.wait_for_function("document.querySelector('#note').textContent.includes('spare part')")
        page.wait_for_function("!/[\\u0621-\\u064a]/.test(document.querySelector('#image').alt)")
        page.wait_for_function("document.querySelectorAll('.display-translation-preview').length === 2")
        page.wait_for_function("Array.from(document.querySelectorAll('.display-translation-preview')).some(n => n.textContent === 'Industrial Test Establishment')")
        assert page.locator("#name, #notes, #password").evaluate_all("nodes => nodes.map(n => n.value)") == originals
        assert page.locator("#signature").text_content() == "توقيع أصلي"
        assert page.locator("#code").inner_text() == "رمز سري"
        assert "0012" in page.locator("#nested").inner_text()
        assert page.locator("html").get_attribute("dir") == "ltr"
        assert not page.locator("#image").get_attribute("alt").startswith("صور")
        assert not page.locator("#name").get_attribute("title").startswith("الملاحظات")
        page.evaluate("window.render('المستودعات')")
        page.wait_for_function("document.querySelector('#label').textContent === 'Warehouses'")
        page.evaluate("window.setLanguage('ar')")
        assert page.locator("#label").inner_text() == "المستودعات"
        assert page.locator("#note").inner_text() == NOTE
        assert page.locator("#name").get_attribute("placeholder") == "اسم العميل"
        assert page.locator("html").get_attribute("dir") == "rtl"
        assert page.locator(".display-translation-preview").count() == 0
        assert page.locator("#name, #notes, #password").evaluate_all("nodes => nodes.map(n => n.value)") == originals
        # Rapid typing must send only the final settled note, never every keystroke.
        page.evaluate("window.setLanguage('en')")
        page.wait_for_timeout(650)
        page.evaluate("window.translationCalls = []")
        for value in ["تجربة جديدة أ", "تجربة جديدة أب", "تجربة جديدة أبج"]:
            page.locator("#notes").fill(value)
            page.wait_for_timeout(75)
        final = "تجربة جديدة أبج"
        page.evaluate("value => window.translations[value] = 'New final test'", final)
        page.wait_for_timeout(850)
        calls = page.evaluate("window.translationCalls.flat()")
        assert "تجربة جديدة أ" not in calls and "تجربة جديدة أب" not in calls, calls
        assert final in calls, calls
        assert page.locator("#notes").input_value() == final
        # An unavailable service is shown honestly rather than infinite waiting.
        page.evaluate("window.unavailable = true")
        page.locator("#notes").fill("هذه تجربة تعذر خدمة جديدة خاصة بالمتصفح")
        page.wait_for_function("Array.from(document.querySelectorAll('.display-translation-preview')).some(n => n.textContent.includes('unavailable'))")
        assert not errors, errors
        print(json.dumps({"passed": True, "checks": ["fixed labels", "attributes", "meaningful note", "input values untouched", "signature/code unchanged", "React update", "Arabic restoration", "debounced typing", "honest service failure"], "pageErrors": errors}, ensure_ascii=False))
        browser.close()
