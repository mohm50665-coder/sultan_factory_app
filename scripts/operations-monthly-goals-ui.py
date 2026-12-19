#!/usr/bin/env python3
"""Focused monthly-goals v2 acceptance; PREPARATION DOES NOT RUN THE SCENARIO.

After explicit authorization and backend readiness only, run inside manus-webdev-test:
  python3 scripts/operations-monthly-goals-ui.py <managed-preview-origin> --execute

Required: isolated loopback MANUS_WEBDEV_TEST_BASE_URL / DATABASE_URL, ACTIVE=1,
STORAGE_ISOLATED=1 and DOWNLOAD_ISOLATED=1; never resident 3000/8081.
Seed operations-test-seed.ts + operations-commercial-test-seed.ts +
operations-monthly-goals-test-seed.ts in that isolated DB before execution.
No seeds, migrations, account changes, builds or application edits are performed here.
All goal saves, decisions and signatures are real UI interactions, not fixture API calls.
Only missing product/machine/shift reference fixtures may be created by isolated API.
Evidence is written only on an authorized run, to monthly-goals-result.json.
"""
import argparse
import ast
import json
import os
import re
import shutil
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse

PROJECT = Path(__file__).resolve().parents[1]
PREVIEW = "https://8328-it4xfjy5p4938men2gthk-539bf55e.sg1.manus.computer"
LABELS = {
    "form": "نموذج الهدف الشهري",
    "action": "إجراء الهدف الشهري ",
    "tabs": {"production": "أهداف الإنتاج", "custom": "التصنيع الخاص",
             "sales": "أهداف المبيعات", "collection": "أهداف التحصيل"},
    "prepare": "إعداد هدف شهري",
    "review": "مراجعة الهدف قبل التوقيع",
    "save": "توقيع وحفظ وإرسال الهدف للمدير العام",
    "resave": "توقيع وإعادة إرسال الهدف للمدير العام",
    "edit": "معالجة / تعديل الهدف",
    "approve": "اعتماد المدير العام وإرسال للمستلم",
    "receive": "تم الاستلام والموافقة — الحفظ النهائي",
    "return": "إعادة الهدف للمُعدّ للمعالجة",
    "dispute": "اعتراض مدير التسويق ورفعه للمدير العام",
    "resolve": "حسم خلاف الهدف — المدير العام",
    "reviewDecision": "مراجعة القرار قبل التوقيع",
    "confirmDecision": "توقيع وتأكيد قرار الهدف",
    "planLine": "خطة الإنتاج المعتمدة — اختر البند",
}
FIXTURES = {
    "admin": "operations-ui-test", "marketing": "commercial-marketing",
    "production": "commercial-production", "seller": "commercial-seller",
    "gm": "monthly-general-manager",
}
EXPECTED_PHONES = {"production": "0500000011", "seller": "0500000012",
                   "marketing": "0500000013", "gm": "0500000090"}
ACTOR_FIELDS = {
    "goal.save": ("signatureActorId", "preparedAt", "preparerSignature"),
    "goal.approve": ("generalManagerSignatureActorId", "generalApprovedAt", "generalManagerSignature"),
    "goal.return": ("returnedBy", "returnedAt", "returnSignature"),
    "goal.dispute": ("disputedBy", "disputedAt", "disputeSignature"),
    "goal.resolve": ("resolvedBy", "resolvedAt", "resolutionSignature"),
    "goal.receive": ("receiptActorId", "receivedAt", "receiptSignature"),
}


def isolated_guard():
    for key in ("MANUS_WEBDEV_TEST_ACTIVE", "MANUS_WEBDEV_TEST_STORAGE_ISOLATED",
                "MANUS_WEBDEV_TEST_DOWNLOAD_ISOLATED"):
        if os.environ.get(key) != "1":
            raise SystemExit(f"Refusing execution: {key}=1 is required")
    target = urlparse(os.environ.get("MANUS_WEBDEV_TEST_BASE_URL", ""))
    db = urlparse(os.environ.get("DATABASE_URL", ""))
    if (target.scheme != "http" or target.hostname not in ("127.0.0.1", "localhost")
            or not target.port or target.port in (3000, 8081) or target.username
            or target.path not in ("", "/") or target.query or target.fragment):
        raise SystemExit("HTTP writes require an isolated loopback API, never 3000/8081")
    if (db.scheme not in ("mysql", "mysql2") or db.hostname not in ("127.0.0.1", "localhost")
            or not db.path.strip("/")):
        raise SystemExit("DATABASE_URL must identify an isolated loopback test database")
    return target


def load_safe_helpers():
    """Compile declarations before the FIRST with; never import/run an old scenario.

    Existing helpers themselves load their dependency prefixes the same way. __file__
    deliberately stays this sibling script, preserving all with_name helper paths.
    """
    source = PROJECT / "scripts/operations-warehouse-costs-ui.py"
    prefix = []
    for node in ast.parse(source.read_text(), filename=str(source)).body:
        if isinstance(node, (ast.With, ast.AsyncWith)):
            break
        prefix.append(node)
    else:
        raise RuntimeError("Unsafe helper: missing scenario boundary")
    exec(compile(ast.Module(body=prefix, type_ignores=[]), str(source), "exec"), globals())
    for name in ("account", "refresh", "sign_media", "screenshot_layout"):
        assert callable(globals().get(name)), "Missing helper " + name


def text_number(value):
    return value.translate(str.maketrans("٠١٢٣٤٥٦٧٨٩٫٬", "0123456789.,")).replace("\u200f", "")


def button(root, name):
    return root.get_by_role("button", name=name, exact=True)


def select_ui(page, root, label, option):
    button(root, label).click()
    # Select renders its options in a Modal portal outside the form root.
    expect(page.get_by_label("بحث في القائمة", exact=True)).to_be_visible()
    page.get_by_role("button", name=option, exact=True).click()
    expect(page.get_by_label("بحث في القائمة", exact=True)).to_have_count(0)


def form_root(page):
    root = page.get_by_label(LABELS["form"], exact=True)
    expect(root).to_have_count(1)
    return root


def action_root(page, goal):
    root = page.get_by_label(LABELS["action"] + goal["reference"], exact=True)
    expect(root).to_have_count(1)
    return root


def details_root(page, goal):
    return page.get_by_text(goal["reference"] + " — " + goal["data"]["name"], exact=True).locator("..")


def state_for(key):
    context, _, headers = accounts[key]
    return snapshot(context, headers)


def me_for(key):
    context, _, headers = accounts[key]
    response = context.request.get(base + "/api/trpc/auth.me", headers=headers, max_redirects=0)
    assert response.ok, "Unable to read fixture identity " + key
    person = response.json()["result"]["data"]["json"]
    assert person["username"] == FIXTURES[key] and person["isActive"] == 1
    assert person.get("email", "").endswith("@example.invalid")
    if key in EXPECTED_PHONES:
        assert person["phone"] == EXPECTED_PHONES[key]
    return person


def current(goal, key="admin"):
    return next(row for row in state_for(key)["records"] if row["id"] == goal["id"])


def open_goals(key, goal_type):
    page = accounts[key][1]
    refresh(page, LABELS["tabs"][goal_type], module="planning")
    # Expo can retain an off-screen duplicate page title; use the actual visible tab.
    expect(button(page, LABELS["tabs"][goal_type])).to_be_visible()
    evidence["activeActor"] = key
    return page


def signature_is_drawn(value):
    assert isinstance(value, str) and value.startswith("data:image/"), "No real UI signature"
    assert value != fixture_signature, "A UI goal signature was replaced by fixture data"


def save_evidence():
    evidence.update(runtimeErrors=errors, apiViolations=violations,
                    uiCommands={key: len(rows) for key, rows in requests.items()})
    (validation / evidence.get("evidenceFile", "monthly-goals-result.json")).write_text(
        json.dumps(evidence, ensure_ascii=False, indent=2) + "\n")


def step(name, **facts):
    evidence["steps"].append({"name": name, **facts})
    print("[monthly-goals] " + name, flush=True)
    save_evidence()


def assert_goal_receipt(result, action, key, previous=None):
    goal = result["record"]
    cmd = requests[action][-1]
    d = goal["data"]
    assert goal["kind"] == "goal" and d["goalWorkflowVersion"] == 2
    assert d["preparerId"] == people["marketing"]["id"] == goal["ownerId"]
    assert d["generalManagerId"] == people["gm"]["id"]
    assert d["executorId"] == d["assigneeId"] == goal["assigneeId"]
    assert len({d["preparerId"], d["generalManagerId"], d["executorId"]}) == 3
    signature_is_drawn(cmd["data"]["signature"])
    actor_field, time_field, signature_field = ACTOR_FIELDS[action]
    assert d[actor_field] == people[key]["id"] and d[signature_field] == cmd["data"]["signature"]
    assert datetime.fromisoformat(d[time_field].replace("Z", "+00:00")).tzinfo
    statuses = {"goal.save": "pending_general_approval", "goal.approve": "pending_executor_receipt",
                "goal.return": "returned_to_preparer", "goal.dispute": "pending_general_resolution",
                "goal.resolve": "pending_executor_receipt", "goal.receive": "received"}
    assert goal["status"] == statuses[action]
    pending = {"goal.save": d["generalManagerId"], "goal.approve": d["executorId"],
               "goal.return": d["preparerId"], "goal.dispute": d["generalManagerId"],
               "goal.resolve": d["executorId"], "goal.receive": None}
    assert d.get("pendingActorId") == pending[action]
    for ledger in (result["state"], result["snapshot"]):
        assert next(row for row in ledger["records"] if row["id"] == goal["id"]) == goal
        receipts = [event for event in ledger["events"] if event["key"] == cmd["key"]]
        assert len(receipts) == 1
        event = receipts[0]
        assert event["recordId"] == goal["id"] and event["action"] == action
        assert event["actorId"] == people[key]["id"] and event["signature"] == cmd["data"]["signature"]
        assert event["snapshot"]["_command"] == cmd and event["snapshot"]["_status"] == goal["status"]
        assert event["at"] == d[time_field] == goal["updatedAt"]
    if previous:
        assert goal["id"] == previous["id"] and goal["version"] > previous["version"]
        if action != "goal.save":
            assert d["contentVersion"] == previous["data"]["contentVersion"]
    if action in ("goal.approve", "goal.resolve", "goal.receive"):
        assert d["generalApprovedContentVersion"] == d["contentVersion"]
    if action == "goal.receive":
        assert d["receiptContentVersion"] == d["contentVersion"]
        assert d["finalSavedAt"] == d["receivedAt"]
    else:
        assert not d.get("finalSavedAt") and not d.get("receivedAt")
    assert current(goal) == goal
    evidence["uiReceipts"].append({"reference": goal["reference"], "action": action,
        "actor": FIXTURES[key], "recordVersion": goal["version"], "contentVersion": d["contentVersion"],
        "status": goal["status"], "serverAt": d[time_field], "signature": "real-ui-drawing"})
    save_evidence()
    return goal


def submit_goal(page, root, action, label, key, previous=None):
    count = len(results.get(action, []))
    with page.expect_response(lambda response: urlparse(response.url).path == "/api/trpc/operations.command",
                              timeout=30000):
        button(root, label).press("Enter")
    assert len(results.get(action, [])) == count + 1, "No confirmed UI response: " + action
    close = button(page, "إغلاق تأكيد الحفظ والإرسال")
    expect(close).to_be_visible(timeout=15000)
    close.press("Enter")
    expect(close).not_to_be_visible()
    return assert_goal_receipt(results[action][-1], action, key, previous)


def period_fields(root):
    for label, value in period.items():
        expect(root.get_by_label(label, exact=True)).to_have_value("")
        root.get_by_label(label, exact=True).fill(value)


def quantity(root, index, pairs):
    group = root.get_by_label(f"كمية البند {index} — درزن / زوج", exact=True)
    group.get_by_label("زوج", exact=True).fill(str(pairs))
    expect(group.get_by_label("درزن", exact=True)).to_have_value(str(pairs // 12) if pairs % 12 == 0 else f"{pairs // 12}.{pairs % 12}")


def total_text(root, prefix, total):
    line = root.get_by_text(re.compile("^" + re.escape(prefix)))
    expect(line).to_have_count(1)
    assert re.search(rf"(?<!\d){total}(?!\d)", text_number(line.inner_text())), line.inner_text()


def prepare_goal(goal_type):
    page = open_goals("marketing", goal_type)
    button(page, LABELS["prepare"]).click()
    root = form_root(page)
    root.get_by_label("اسم الهدف الشهري", exact=True).fill("هدف شهري معزول " + goal_type)
    select_ui(page, root, "المدير العام المعيّن للاعتماد", people["gm"]["name"])
    executor_key = "seller" if goal_type in ("sales", "collection") else "production"
    select_ui(page, root, "مسؤول التنفيذ / المستلم المعيّن", people[executor_key]["name"])
    expect(root.get_by_text("الجوال من الحساب: " + EXPECTED_PHONES[executor_key], exact=True)).to_be_visible()
    expect(root.get_by_text("المنصب من الحساب: " + people[executor_key]["position"], exact=True)).to_be_visible()
    period_fields(root)
    if goal_type == "production":
        product_label = " · ".join([product["data"]["name"], product["data"]["type"],
                                    product["data"]["size"], product["data"]["color"], product["data"].get("colorNumber") or "بدون رقم"])
        select_ui(page, root, "المنتج المحفوظ للبند", product_label)
        quantity(root, 1, 24)
        button(root, "إضافة صنف للهدف").click()
        # Repeated product selectors must be scoped to the second line, never .first.
        line = root.get_by_text("البند 2", exact=True).locator("..")
        select_ui(page, line, "المنتج المحفوظ للبند", product_label)
        quantity(root, 2, 12)
        total_text(root, "المجموع النهائي:", 36)
    elif goal_type == "custom":
        root.get_by_label("اسم صنف التصنيع الخاص", exact=True).fill("تصنيع خاص معزول")
        select_ui(page, root, "نوع صنف التصنيع الخاص", "رياضي")
        quantity(root, 1, 12)
        expect(root.get_by_text("المقاس: مقاسات مختلفة · اللون: ألوان مختلفة · رقم اللون: بدون رقم", exact=True)).to_be_visible()
        expect(button(root, "المنتج المحفوظ للبند")).to_have_count(0)
        total_text(root, "المجموع النهائي:", 12)
    elif goal_type == "sales":
        group = root.get_by_label("هدف كمية المبيعات — درزن / زوج", exact=True)
        group.get_by_label("زوج", exact=True).fill("24")
        root.get_by_label("هدف المبيعات النقدية (ريال)", exact=True).fill("100")
        root.get_by_label("هدف المبيعات الآجلة (ريال)", exact=True).fill("200")
        total_text(root, "إجمالي هدف المبيعات:", 300)
    else:
        root.get_by_label("هدف التحصيل النقدي (ريال)", exact=True).fill("40")
        root.get_by_label("هدف التحصيل بالتحويل (ريال)", exact=True).fill("60")
        total_text(root, "إجمالي هدف التحصيل:", 100)
    if goal_type in ("sales", "collection"):
        expect(button(root, "المنتج المحفوظ للبند")).to_have_count(0)
        expect(button(root, "إضافة صنف للهدف")).to_have_count(0)
    before = len(requests.get("goal.save", []))
    button(root, LABELS["review"]).click()
    assert len(requests.get("goal.save", [])) == before, "Review wrote a goal"
    sign_media(page, root)
    # One representative signature invalidation check, not an exhaustive UI suite.
    if goal_type == "sales":
        root.get_by_label("هدف المبيعات الآجلة (ريال)", exact=True).fill("201")
        expect(button(root, LABELS["review"])).to_be_visible()
        expect(button(root, LABELS["save"])).to_have_count(0)
        expect(root.get_by_text("التوقيع الإلكتروني · محفوظ مع الإجراء", exact=False)).to_have_count(0)
        total_text(root, "إجمالي هدف المبيعات:", 301)
        root.get_by_label("هدف المبيعات الآجلة (ريال)", exact=True).fill("200")
        button(root, LABELS["review"]).click()
        sign_media(page, root)
    goal = submit_goal(page, root, "goal.save", LABELS["save"], "marketing")
    button(form_root(page), "إغلاق نموذج الهدف").click()
    d = goal["data"]
    assert d["executionContact"] == {"phone": EXPECTED_PHONES[executor_key], "position": people[executor_key]["position"]}
    assert d["executionName"] == people[executor_key]["name"]
    assert d["startAt"] == period_start and d["endAt"] == period_end
    if goal_type == "production":
        assert d["target"] == 36 and [line["pairs"] for line in d["lines"]] == [24, 12]
        assert len({line["id"] for line in d["lines"]}) == 2
        assert all(line["productId"] == product["id"] and line["productSnapshot"]["id"] == product["id"]
                   and line["productVersion"] == product["version"] for line in d["lines"])
    elif goal_type == "custom":
        line = d["lines"][0]
        assert d["target"] == 12 and line["kind"] == "custom"
        assert (line["size"], line["color"], line["colorNumber"]) == ("مقاسات مختلفة", "ألوان مختلفة", "")
        assert not any(line.get(field) for field in ("productId", "productSnapshot", "yarnComposition"))
    elif goal_type == "sales":
        assert (d["targetPairs"], d["cashSalesAmount"], d["creditSalesAmount"], d["targetSalesAmount"], d["target"]) == (24, 100, 200, 300, 300)
    else:
        assert (d["cashCollectionAmount"], d["transferCollectionAmount"], d["targetCollectionAmount"], d["target"]) == (40, 60, 100, 100)
    if goal_type in ("sales", "collection"):
        assert not d.get("lines") and not d.get("productId")
    step("UI prepared " + goal_type, reference=goal["reference"], target=d["target"])
    return goal


def decide(key, goal, action, notes, execute=False):
    page = open_goals(key, goal["data"]["goalType"])
    if key in ("production", "seller"):
        expect(button(page, LABELS["prepare"])).to_have_count(0)
        assert state_for(key)["goalWorkflowAccess"]["canPrepare"] is False
    root = action_root(page, goal)
    short = action.split(".")[1]
    button(root, LABELS[short]).click()
    required = action in ("goal.return", "goal.dispute", "goal.resolve")
    label = "ملاحظات القرار — إلزامية" if required else "ملاحظات القرار — اختيارية"
    if required:
        count = len(requests.get(action, []))
        button(root, LABELS["reviewDecision"]).click()
        expect(button(root, "رسم التوقيع")).to_have_count(0)
        assert len(requests.get(action, [])) == count
    root.get_by_label(label, exact=True).fill(notes)
    if execute:
        select_ui(page, root, "قرار المدير العام في الخلاف", "التنفيذ وإعادة العرض للمستلم")
    button(root, LABELS["reviewDecision"]).click()
    sign_media(page, root)
    saved = submit_goal(page, root, action, LABELS["confirmDecision"], key, goal)
    notes_field = {"goal.approve": "generalApprovalNotes", "goal.return": "returnNotes",
                   "goal.dispute": "disputeNotes", "goal.resolve": "resolutionNotes",
                   "goal.receive": "receiptNotes"}[action]
    assert saved["data"][notes_field] == notes
    return saved


def correction(goal):
    page = open_goals("marketing", "production")
    button(details_root(page, goal), LABELS["edit"]).click()
    root = form_root(page)
    root.get_by_label("اسم الهدف الشهري", exact=True).fill(goal["data"]["name"] + " — معالجة")
    root.get_by_label("بيان المعالجة / سبب التعديل", exact=True).fill("تم توضيح بندي الإنتاج والإبقاء على حصص 24 و12")
    button(root, LABELS["review"]).click()
    sign_media(page, root)
    saved = submit_goal(page, root, "goal.save", LABELS["resave"], "marketing", goal)
    button(form_root(page), "إغلاق نموذج الهدف").click()
    assert saved["data"]["contentVersion"] == goal["data"]["contentVersion"] + 1
    assert [line["id"] for line in saved["data"]["lines"]] == [line["id"] for line in goal["data"]["lines"]]
    assert saved["data"]["target"] == 36 and saved["data"]["correctionReason"]
    assert not any(saved["data"].get(field) for field in ("generalManagerSignature", "generalApprovedAt",
        "generalApprovedContentVersion", "receiptSignature", "receiptContentVersion", "finalSavedAt"))
    step("Correction through UI invalidated prior approval; stable line IDs retained")
    return saved


def reference_fixture(action, data):
    assert action in ("product.save", "machine.save", "shift.save"), "No API goal/signature substitution"
    context, _, headers = accounts["admin"]
    isolated_guard()
    result = command(context, headers, action, data)
    evidence["fixtureApiWrites"].append({"action": action, "reference": result["record"]["reference"]})
    return result["record"]


def remainder_from_snapshot(state, goal):
    """Documented v1 quotas only; fail closed for legacy/ambiguous batch history."""
    answer = {}
    batches = [row for row in state["records"] if row["kind"] == "batch" and row["data"].get("planId") == goal["id"]]
    assert len({row["id"] for row in batches}) == len(batches)
    for line in goal["data"]["lines"]:
        selected = [row for row in batches if row["data"].get("planLineId") == line["id"]]
        assert all(row["data"].get("productionAllocationVersion") == 1 for row in selected)
        reserved = sum(row["data"]["plannedPairs"] for row in selected)
        assert 0 <= reserved <= line["pairs"]
        answer[line["id"]] = {"target": line["pairs"], "reserved": reserved, "unallocated": line["pairs"] - reserved}
    assert all(row["data"].get("planLineId") in answer for row in batches)
    return answer


def select_plan_line(page, root, goal, index):
    button(root, LABELS["planLine"]).click()
    options = page.get_by_role("button", name=re.compile("^" + re.escape(goal["reference"]) + " · بند هدف ·"))
    expect(options).to_have_count(len(goal["data"]["lines"]))
    options.nth(index).click()
    expect(root.get_by_label("معرّف بند الهدف", exact=True)).to_contain_text(goal["data"]["lines"][index]["id"])


def start_received_line(goal):
    state = state_for("admin")
    machines = []
    for name in ("RS1", "RS2"):
        machines.append(next((row for row in state["records"] if row["kind"] == "machine" and row["data"].get("name") == name), None)
                        or reference_fixture("machine.save", {"name": name}))
    shift = next((row for row in state["records"] if row["kind"] == "shift" and row["data"].get("name") == "صباحية"), None)
    shift = shift or reference_fixture("shift.save", {"name": "صباحية"})
    page = accounts["production"][1]
    refresh(page, module="production")
    button(page, "بدء إنتاج جديد").click()
    root = page.get_by_text("بدء تنفيذ إنتاج من مصدر معتمد", exact=True).locator("..")
    button(root, "خطة إنتاج معتمدة").click()
    select_plan_line(page, root, goal, 0)
    expect(root.get_by_label("المتبقي للتوزيع (زوج)", exact=True)).to_contain_text("24")
    for machine in machines:
        root.get_by_role("checkbox", name="اختيار الماكينة " + machine["data"]["name"], exact=True).click()
    select_ui(page, root, "الوردية", shift["data"]["name"])
    root.get_by_label("حصة الماكينة RS1 (زوج)", exact=True).fill("13")
    root.get_by_label("حصة الماكينة RS2 (زوج)", exact=True).fill("10")
    before = state_for("admin")
    count = len(requests.get("batch.startGroup", []))
    button(root, "بدء المنتجات المحددة الآن").click()
    expect(button(root, "تأكيد بدء المكائن بالحصص المحددة")).to_have_count(0)
    assert len(requests.get("batch.startGroup", [])) == count
    # Derived totals carry their read asOf; compare persisted ledgers, not read-time metadata.
    persisted = lambda state: {key: value for key, value in state.items() if key not in ("serverTime", "goalProgressById")}
    assert persisted(state_for("admin")) == persisted(before)
    root.get_by_label("حصة الماكينة RS2 (زوج)", exact=True).fill("11")
    button(root, "بدء المنتجات المحددة الآن").click()
    sign_media(page, root)
    with page.expect_response(lambda response: urlparse(response.url).path == "/api/trpc/operations.command", timeout=30000):
        button(root, "تأكيد بدء المكائن بالحصص المحددة").press("Enter")
    assert len(results.get("batch.startGroup", [])) == count + 1
    cmd = requests["batch.startGroup"][-1]
    signature_is_drawn(cmd["data"]["signature"])
    line_id = goal["data"]["lines"][0]["id"]
    assert cmd["data"]["products"] == [{"planId": goal["id"], "planLineId": line_id}]
    batches = [row for row in results["batch.startGroup"][-1]["records"] if row["kind"] == "batch"]
    assert len(batches) == 2 and sum(row["data"]["plannedPairs"] for row in batches) == 24
    assert {row["data"]["machineId"] for row in batches} == {row["id"] for row in machines}
    for row in batches:
        d = row["data"]
        assert row["status"] == "running" and d["sourceKind"] == "plan" and d["planId"] == goal["id"]
        assert d["planLineId"] == line_id and not d.get("orderId") and d["sourceReference"] == goal["reference"]
        assert d["plannedPairs"] == (13 if d["machineId"] == machines[0]["id"] else 11)
        assert d["planContentVersion"] == d["planReceiptContentVersion"] == goal["data"]["contentVersion"]
        assert d["planLineSnapshot"]["id"] == line_id
    state = state_for("admin")
    remainders = remainder_from_snapshot(state, goal)
    assert [item["unallocated"] for item in remainders.values()] == [0, 12]
    assert not any(row["kind"] == "production_order" for row in state["records"])
    assert not state["movements"]
    # Cross-check the independent snapshot calculation against the actual second-line UI.
    select_plan_line(page, root, goal, 1)
    expect(root.get_by_label("المتبقي للتوزيع (زوج)", exact=True)).to_contain_text("12")
    select_plan_line(page, root, goal, 0)
    expect(root.get_by_label("المتبقي للتوزيع (زوج)", exact=True)).to_contain_text("0")
    evidence["lineAllocation"] = remainders
    step("Received production line started through UI: 13 + 11; per-line snapshot remainder 0 / 12",
         reference=goal["reference"], batchCount=2, planLineId=line_id)


def install_guarded_route():
    """Replace only this script's route binding; all inherited helpers use it dynamically."""
    def isolated_rpc(context, procedure, payload, headers):
        isolated_guard()
        assert procedure == "operations.command", "Unexpected fixture API procedure"
        assert headers.get("x-session-id") or headers.get("authorization")
        response = context.request.post(base + "/api/trpc/" + procedure, headers=headers,
                                        data={"json": payload}, max_redirects=0)
        body = response.json()
        assert response.ok and body.get("result"), json.dumps(body, ensure_ascii=False)
        return body["result"]["data"]["json"]
    globals()["rpc"] = isolated_rpc
    def route_for(actor):
        def handle(route):
            parsed = urlparse(route.request.url)
            if parsed.hostname != expected_host or not parsed.path.startswith("/api/"):
                violations.append({"reason": "unexpected-api-origin", "host": parsed.hostname})
                route.abort()
                return
            headers = {key: value for key, value in route.request.headers.items()
                       if key.lower() not in ("host", "cookie", "content-length")}
            if parsed.path == "/api/trpc/operations.snapshot":
                auth[actor] = headers
            # Authentication writes and every operation are redirected before transmission.
            target = base + parsed.path + ("?" + parsed.query if parsed.query else "")
            isolated_guard()
            response = route.fetch(url=target, headers=headers, max_redirects=0)
            assert not 300 <= response.status < 400, "Isolated API redirect forbidden"
            if parsed.path == "/api/trpc/operations.command":
                cmd = route.request.post_data_json["json"]
                requests.setdefault(cmd["action"], []).append(cmd)
                headers_by_action[cmd["action"]] = headers
                body = response.json()
                assert response.ok and body.get("result"), json.dumps(body, ensure_ascii=False)
                results.setdefault(cmd["action"], []).append(body["result"]["data"]["json"])
            # This scenario needs no private file/network service; fail rather than go live.
            assert parsed.path != "/api/trpc/operationsFiles.open", "Unexpected download; review isolated file handling"
            route.fulfill(response=response)
        return handle
    globals()["routed"] = route_for


class GuardedBrowser:
    def __init__(self, browser):
        self.browser = browser

    def new_context(self, **kwargs):
        context = self.browser.new_context(**kwargs)
        def fence(route):
            request = route.request
            parsed = urlparse(request.url)
            if request.method not in ("GET", "HEAD", "OPTIONS"):
                violations.append({"reason": "non-api-write-blocked", "method": request.method, "host": parsed.hostname})
                route.abort()
            elif parsed.hostname != urlparse(PREVIEW).hostname:
                # API is handled by the later, more specific route installed by account().
                evidence.setdefault("blockedExternalReads", []).append({"host": parsed.hostname,
                    "reason": "No live asset network; external GET/HEAD blocked before transmission"})
                route.abort()
            else:
                route.continue_()
        context.route("**/*", fence)
        return context


def goal_layout(page):
    for width, height in ((390, 844), (1366, 768)):
        page.set_viewport_size({"width": width, "height": height})
        metrics = page.evaluate("""() => {
          const controls=[], scrolledTabs=[];
          for (const e of document.querySelectorAll('input,textarea,[role=button]')) {
            const b=e.getBoundingClientRect(),s=getComputedStyle(e);
            if (!b.width || s.visibility==='hidden' || (b.left>=-1 && b.right<=innerWidth+1)) continue;
            let scroller=e.parentElement;
            while(scroller && !(['auto','scroll'].includes(getComputedStyle(scroller).overflowX) && scroller.scrollWidth>scroller.clientWidth)) scroller=scroller.parentElement;
            const box=scroller?.getBoundingClientRect();
            const name=e.getAttribute('aria-label')||e.textContent;
            if (box && box.left>=-1 && box.right<=innerWidth+1) scrolledTabs.push(name);
            else controls.push(name);
          }
          return {width:innerWidth,document:document.documentElement.scrollWidth,body:document.body.scrollWidth,controls,scrolledTabs};
        }""")
        assert metrics["document"]<=width+1 and metrics["body"]<=width+1 and not metrics["controls"], json.dumps(metrics,ensure_ascii=False)
        page.screenshot(path=str(validation / f"monthly-goals-final-{width}.png"), animations="disabled")
        evidence["layout"].append(metrics)
    page.set_viewport_size({"width":390,"height":844})


def run_authorized(production_only=False, layout_only=False):
    global accounts, people, evidence, period, period_start, period_end, product
    isolated_guard()
    load_safe_helpers()
    evidence = {"passed": False, "executionStatus": "running", "factoryWrites": 0,
                "steps": [], "layout": [], "denied": [], "uiReceipts": [], "fixtureApiWrites": [],
                "labels": LABELS, "coverageMode": "production-line-only" if production_only else "all-goals-and-signatures-through-UI",
                "scope": "isolated fixture accounts / loopback API and DB only"}
    accounts, people = {}, {}
    validation.mkdir(parents=True, exist_ok=True)
    install_guarded_route()
    # Use sync_playwright directly so inherited diagnostic contexts cannot create old evidence.
    with sync_playwright() as playwright:
        bundled = Path(playwright.chromium.executable_path)
        executable = str(bundled) if bundled.exists() else (shutil.which("chromium") or shutil.which("google-chrome"))
        browser = playwright.chromium.launch(headless=True, executable_path=executable, args=["--no-sandbox"])
        try:
            guarded = GuardedBrowser(browser)
            for key, username in FIXTURES.items():
                accounts[key] = account(guarded, key, username, "production" if key == "production" else "sales" if key == "seller" else "planning")
                people[key] = me_for(key)
            assert people["admin"]["role"] == "admin"
            assert people["marketing"]["position"] == "مدير التسويق والمبيعات" and people["marketing"]["role"] == "manager"
            assert people["gm"]["position"] == "المدير العام" and people["gm"]["role"] == "manager"
            prod = people["production"]
            assert prod["position"] == "مدير الإنتاج" and prod["department"] == "production"
            assert "planning" not in (prod.get("allowedSections") or [])
            tools = prod.get("toolPermissions") or {}
            assert tools.get("operations_configured") is True and tools.get("production") is True and tools.get("planning") is not True
            baseline = state_for("admin")
            assert not baseline["movements"] and not any(row["kind"] in ("goal", "batch", "production_order", "invoice", "collection") for row in baseline["records"]), "Use a fresh synthetic namespace"
            assert state_for("production")["goalWorkflowAccess"]["canPrepare"] is False
            assert "planning" not in state_for("production")["permissions"], "Unexpected original planning permission"
            evidence["identities"] = {key: {"username": value["username"], "role": value["role"], "position": value.get("position"), "id": value["id"]} for key, value in people.items()}
            instant = datetime.fromisoformat(baseline["serverTime"].replace("Z", "+00:00")).astimezone(timezone(timedelta(hours=3)))
            day = instant.date()
            period = {"تاريخ بداية الهدف": day.isoformat(), "وقت بداية الهدف": "08:15",
                      "تاريخ نهاية الهدف": (day + timedelta(days=7)).isoformat(), "وقت نهاية الهدف": "17:45"}
            period_start = datetime.fromisoformat(period["تاريخ بداية الهدف"] + "T08:15:00+03:00").astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            period_end = datetime.fromisoformat(period["تاريخ نهاية الهدف"] + "T17:45:00+03:00").astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            product = next((row for row in baseline.get("productCatalog", baseline["records"]) if row["kind"] == "product" and row["status"] == "active" and row["data"].get("yarnComposition")), None)
            product = product or reference_fixture("product.save", {"name": "جورب هدف شهري معزول", "size": "M", "color": "أبيض", "colorNumber": "0031", "type": "رياضي", "yarnComposition": [{"name": "قطن ممشط", "percentage": 100}], "signature": fixture_signature})
            step("Synthetic identities verified; production has explicit production permission and no original planning grant")
            plan = prepare_goal("production")
            if layout_only:
                evidence["evidenceFile"] = "monthly-goals-layout-result.json"
                evidence["coverageMode"] = "layout-only-with-real-ui-goal"
                goal_layout(page=open_goals("marketing", "production"))
                assert not errors and not violations
                evidence.update(passed=True,executionStatus="completed",notCovered=["Workflow and line allocation: separate acceptance evidence"])
                step("Mobile/desktop goal layout passed; intentionally scrollable horizontal tabs preserved")
                return
            if production_only:
                plan = decide("gm", plan, "goal.approve", "اعتماد بند الإنتاج لاختبار الحصص فقط")
                plan = decide("production", plan, "goal.receive", "استلام بند الإنتاج لاختبار الحصص فقط")
            else:
                plan = decide("gm", plan, "goal.approve", "اعتماد أولي مع مراجعة الطاقة الإنتاجية")
                visible = state_for("production")
                assert any(row["id"] == plan["id"] for row in visible["records"])
                assert visible["goalWorkflowAccess"] == {"readPlanning": True, "canPrepare": False}
                plan = decide("production", plan, "goal.return", "يرجى توضيح بندي الإنتاج قبل التشغيل")
                step("GM approval/comment and assigned production return completed through scoped UI")
                plan = correction(plan)
                plan = decide("gm", plan, "goal.approve", "اعتماد المعالجة وحصص البندين")
                plan = decide("production", plan, "goal.receive", "تم الاستلام والموافقة على النسخة المعالجة")
                step("Corrected production goal reapproved and finally received", reference=plan["reference"])
                custom = prepare_goal("custom")
                custom = decide("gm", custom, "goal.approve", "مراجعة هدف التصنيع الخاص")
                custom = decide("production", custom, "goal.return", "طلب توضيح حدود التصنيع الخاص")
                custom = decide("marketing", custom, "goal.dispute", "اعتراض موثق؛ المطلوب متابعة الهدف المجمل دون تشغيل مباشر")
                custom = decide("gm", custom, "goal.resolve", "تنفيذ الهدف المجمل دون اختراع مواصفات تشغيل", execute=True)
                assert custom["data"]["resolutionDecision"] == "execute"
                custom = decide("production", custom, "goal.receive", "استلام هدف خاص للتخطيط والمتابعة فقط")
                step("Custom-goal dispute branch: return → marketing objection → GM execute resolution → receipt", reference=custom["reference"])
                financial = []
                for goal_type in ("sales", "collection"):
                    goal = prepare_goal(goal_type)
                    assert goal["assigneeId"] == people["seller"]["id"]
                    goal = decide("gm", goal, "goal.approve", "اعتماد الهدف المالي وتخصيصه للمندوب")
                    goal = decide("seller", goal, "goal.receive", "استلام الهدف المخصص للمندوب")
                    financial.append(goal)
                step("Sales/collection fields, sums, seller assignment and actual seller signatures checked through UI")
            start_received_line(plan)
            page = open_goals("marketing", "production")
            goal_layout(page)
            state = state_for("admin")
            assert not state["movements"]
            assert not errors and not violations, json.dumps({"errors": errors, "violations": violations}, ensure_ascii=False)
            assert not requests.get("goal.signManager"), "Legacy path must not substitute v2 approval"
            evidence.update(passed=True, executionStatus="completed", references={"production": plan["reference"]} if production_only else {"production": plan["reference"], "customDispute": custom["reference"], "sales": financial[0]["reference"], "collection": financial[1]["reference"]},
                            signatures="All goal preparation/approval/return/dispute/resolution/receipt signatures drawn in their exact UI root",
                            notCovered=(["Other goal workflows: separate monthly-goals-workflow-result.json evidence"] if production_only else []) + ["GM resolve revise branch", "financial actual invoices/collections achievement", "batch finishing/downstream production"])
            step("Focused monthly goals acceptance passed")
        except BaseException as error:
            evidence.update(passed=False, executionStatus="failed", failure={"type": type(error).__name__, "message": str(error)})
            # Keep failure evidence small; no sessions, tokens or full signed payloads are dumped.
            if accounts:
                key = evidence.get("activeActor", next(reversed(accounts)))
                try:
                    accounts[key][1].screenshot(path=str(validation / "monthly-goals-failure.png"), animations="disabled")
                except Exception:
                    pass
            save_evidence()
            raise
        finally:
            browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("preview", nargs="?", default=PREVIEW, help="Managed Preview frontend origin (API is intercepted to loopback)")
    parser.add_argument("--execute", action="store_true", help="Explicitly run after authorization and isolated backend readiness")
    parser.add_argument("--show-labels", action="store_true", help="Print source-pinned labels without loading helpers/browser/network")
    parser.add_argument("--production-only", action="store_true", help="Only prepare/approve/receive production and validate per-line machine quotas")
    parser.add_argument("--layout-only", action="store_true", help="Only prepare one UI goal and check mobile/desktop layout, preserving horizontal scroll tabs")
    options = parser.parse_args()
    if options.show_labels:
        print(json.dumps(LABELS, ensure_ascii=False, indent=2))
    elif not options.execute:
        parser.error("Prepared only. Wait for execution authorization, then pass --execute inside the isolated harness.")
    elif options.preview.rstrip("/") != PREVIEW:
        parser.error("Unexpected Preview; re-review source-pinned harness before using another origin")
    else:
        # Older helpers expect argv[1] to be the Preview, never a CLI flag.
        sys.argv = [sys.argv[0], options.preview.rstrip("/")]
        run_authorized(production_only=options.production_only, layout_only=options.layout_only)
