import hashlib
import json
import os
import shutil
import subprocess
import tempfile

WORKSPACE = WORKSPACES[0] if WORKSPACES else "/home/dastoor/Projects/ScreenRec"
WF_DIR = os.path.join(WORKSPACE, ".workflow")
PLAN_PATH = os.path.join(WF_DIR, "change-code-plan.md")
LOCKED_TESTS_PATH = os.path.join(WF_DIR, "locked-tests.json")
FAILURES_DIR = os.path.join(WF_DIR, "failures")
TRIAGE_PATH = os.path.join(FAILURES_DIR, "triage.md")
BLOCKED_REPORT_PATH = os.path.join(WF_DIR, "blocked-report.md")

MODEL_HIGH = "pro"
MODEL_CODER = "flash"
MODEL_LOW = "flash_lite"

MAX_CONSECUTIVE_RETRIES = 4
MAX_TOTAL_RUNS = 8

FAST_BUILD_CMD = "make -C native && npm run lint && npm run build && npm run build:deb"
DEFAULT_TEST_COMMANDS = [
    "make -C native clean && make -C native test",
    "npm test",
]

TARGET_SPEC = """The UI workflow seems clunky and awkward. The first card on the screen is Capture Target, which lets me select Entire Screen, App Window, Browser Tab, or Select Area. The second card is Audio Pointer and Delay Options. But when I click Start Recording button, it again asks me for which screen to share with ScreenRec. This is awkward and repetitious. Change this workflow so that when I click Entire Screen or App Window or Select Area in the first card itself, it should show me the screen sharing option at that point, and when I click Start Recording, it should minimize the ScreenRec app and actually start recording, and then have some kind of system tray for Stop Recording, or I should be able to restore the app again and stop recording again. Fix this please for both X11 and Wayland."""

COMMON_CHILD_CONSTRAINTS = """
STRICT WORKSPACE & POLICY CONSTRAINTS:
1. NEVER run `git commit`, `git tag`, `git push`, `gh release`, or `npm version`.
2. NEVER edit version numbers (`package.json`, `package-lock.json`, `src/version.ts`, `native/src/core.h`, `README.md`).
3. Keep `#define _DEFAULT_SOURCE` and `#define _POSIX_C_SOURCE 200809L` in `native/src/*.c` (do NOT add `_GNU_SOURCE`).
4. Keep `native/bin/screenrec` executable (`0755`) and do NOT add new external C shared library dependencies to `DEBIAN/control` (use already-linked `gtk+-3.0`, `gio-unix-2.0`/GDBus, `cairo`, `libX11`).
5. Preserve programmatic toggles cleanly in `--gui-self-test` (e.g., `in_self_test` / `suppress_auto_picker`) so headless Xvfb self-tests do not block on interactive human modal dialogs or portal pickers.
6. Keep your final `finish` summary concise and factual.
"""

RESULT_SCHEMA = {
    "type": "object",
    "properties": {
        "status": {"type": "string"},
        "summary": {"type": "string"},
    },
    "required": ["status", "summary"],
}


def ensure_dirs():
    os.makedirs(WF_DIR, exist_ok=True)
    os.makedirs(FAILURES_DIR, exist_ok=True)


def clear_failures():
    if os.path.isdir(FAILURES_DIR):
        shutil.rmtree(FAILURES_DIR)
    os.makedirs(FAILURES_DIR, exist_ok=True)


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def verify_locked_tests():
    if not os.path.isfile(LOCKED_TESTS_PATH):
        return True, []
    try:
        with open(LOCKED_TESTS_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception as exc:
        return False, [f"Failed to parse locked-tests.json: {exc}"]

    tampered = []
    locked_files = data.get("locked_files", {})
    if isinstance(locked_files, dict):
        for rel_path, expected_hash in locked_files.items():
            abs_path = rel_path if os.path.isabs(rel_path) else os.path.join(WORKSPACE, rel_path)
            if not os.path.isfile(abs_path):
                tampered.append(f"Missing locked test file: {rel_path}")
                continue
            actual_hash = sha256_file(abs_path)
            if actual_hash != expected_hash:
                tampered.append(f"Modified locked test file: {rel_path}")
    return len(tampered) == 0, tampered


def load_test_commands():
    cmds = list(DEFAULT_TEST_COMMANDS)
    if os.path.isfile(LOCKED_TESTS_PATH):
        try:
            with open(LOCKED_TESTS_PATH, "r", encoding="utf-8") as f:
                data = json.load(f)
            extra = data.get("test_commands", [])
            if isinstance(extra, list) and extra:
                cmds = [str(c) for c in extra if str(c).strip()]
        except Exception:
            pass
    return cmds


def snapshot_workspace():
    """Save git diff + untracked workspace files (excluding .workflow) to a temp dir."""
    snap_dir = tempfile.mkdtemp(prefix="sr_ckpt_")
    diff_res = subprocess.run(
        ["git", "diff", "--binary", "HEAD"],
        cwd=WORKSPACE,
        capture_output=True,
    )
    with open(os.path.join(snap_dir, "head.patch"), "wb") as f:
        f.write(diff_res.stdout)

    untracked_res = subprocess.run(
        ["git", "ls-files", "--others", "--exclude-standard"],
        cwd=WORKSPACE,
        capture_output=True,
        text=True,
    )
    untracked_dir = os.path.join(snap_dir, "untracked")
    os.makedirs(untracked_dir, exist_ok=True)
    untracked_list = []
    for rel in untracked_res.stdout.splitlines():
        rel = rel.strip()
        if not rel or rel == ".workflow" or rel.startswith(".workflow/"):
            continue
        src = os.path.join(WORKSPACE, rel)
        if os.path.isfile(src):
            dst = os.path.join(untracked_dir, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(src, dst)
            untracked_list.append(rel)
    with open(os.path.join(snap_dir, "untracked.json"), "w", encoding="utf-8") as f:
        json.dump(untracked_list, f)
    return snap_dir


def restore_snapshot(snap_dir):
    """Restore tracked files and untracked files to checkpoint while preserving .workflow/."""
    subprocess.run(["git", "checkout", "--", "."], cwd=WORKSPACE, capture_output=True)

    current_untracked = subprocess.run(
        ["git", "ls-files", "--others", "--exclude-standard"],
        cwd=WORKSPACE,
        capture_output=True,
        text=True,
    )
    for rel in current_untracked.stdout.splitlines():
        rel = rel.strip()
        if not rel or rel == ".workflow" or rel.startswith(".workflow/"):
            continue
        p = os.path.join(WORKSPACE, rel)
        if os.path.isfile(p):
            os.remove(p)

    patch_path = os.path.join(snap_dir, "head.patch")
    if os.path.isfile(patch_path) and os.path.getsize(patch_path) > 0:
        subprocess.run(
            ["git", "apply", "--whitespace=nowarn", patch_path],
            cwd=WORKSPACE,
            capture_output=True,
        )

    untracked_manifest = os.path.join(snap_dir, "untracked.json")
    untracked_dir = os.path.join(snap_dir, "untracked")
    if os.path.isfile(untracked_manifest):
        with open(untracked_manifest, "r", encoding="utf-8") as f:
            rels = json.load(f)
        for rel in rels:
            src = os.path.join(untracked_dir, rel)
            dst = os.path.join(WORKSPACE, rel)
            if os.path.isfile(src):
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                shutil.copy2(src, dst)


def run_phase4_tests():
    """Zero-token deterministic subprocess runner writing verbatim logs to .workflow/failures/."""
    clear_failures()
    cmds = load_test_commands()
    failure_count = 0
    results = []

    for idx, cmd in enumerate(cmds, start=1):
        proc = subprocess.run(
            cmd,
            cwd=WORKSPACE,
            shell=True,
            capture_output=True,
            text=True,
        )
        ok = proc.returncode == 0
        results.append((cmd, proc.returncode, ok))
        if not ok:
            failure_count += 1
            log_path = os.path.join(FAILURES_DIR, f"failure_{idx}.log")
            with open(log_path, "w", encoding="utf-8") as f:
                f.write(f"COMMAND: {cmd}\n")
                f.write(f"EXIT_CODE: {proc.returncode}\n")
                f.write("--- STDOUT ---\n")
                f.write(proc.stdout or "")
                f.write("\n--- STDERR ---\n")
                f.write(proc.stderr or "")
                f.write("\n")

    summary_path = os.path.join(FAILURES_DIR, "summary.txt")
    with open(summary_path, "w", encoding="utf-8") as f:
        f.write(f"Failure count: {failure_count}\n")
        for cmd, rc, ok in results:
            f.write(f"[{'PASS' if ok else 'FAIL'} rc={rc}] {cmd}\n")

    return failure_count, results


async def main():
    ensure_dirs()

    plan_exists = os.path.isfile(PLAN_PATH) and os.path.getsize(PLAN_PATH) > 500
    plan_checked_off = False
    if plan_exists:
        with open(PLAN_PATH, "r", encoding="utf-8") as f:
            plan_txt = f.read()
        plan_checked_off = ("- [x]" in plan_txt) and ("- [ ]" not in plan_txt)

    if plan_exists:
        phase("Phase 1: Scoped Architecture Plan (Already Completed)")
        log("Reusing completed .workflow/change-code-plan.md from prior run.")
    else:
        phase("Phase 1: Scoped Architecture Plan")
        log("Planning architecture with MODEL_HIGH (pro)...")
        plan_res = await agent(
            role="Architecture Planner",
            type_name="self",
            workspace="inherit",
            model=MODEL_HIGH,
            schema=RESULT_SCHEMA,
            prompt=f"""You are executing Phase 1 of an automated engineering workflow in {WORKSPACE}.

TARGET FEATURE SPECIFICATION:
{TARGET_SPEC}

ARCHITECTURE DESIGN REQUIREMENTS TO COVER:
1. Inspect ONLY the directly relevant files in `native/src/`, `native/Makefile`, `src/`, `tests/`, `scripts/build-deb.mjs`, and `DEBIAN/control`.
2. Cover BOTH Native GTK3 (`native/src/*`) for X11 and Wayland AND Web Studio (`src/components/RecorderStudio.tsx`, `src/hooks/*`, etc.):
   - **Native GTK3 (X11 + Wayland)**:
     * Card 1 (`Capture Target`: `Entire Screen`, `App Window`, `Select Area`) immediately presents/runs the capture source selection when clicked (instead of waiting until `Start Recording` and re-prompting):
       - On Wayland: invoke `xdg-desktop-portal` ScreenCast (and area selection if `Select Area`) right on Card 1 interaction, caching `SrWaylandPortalStream` (`pipewire_fd`, `node_id`, `session_handle`, cleanly closing any previously cached superseded portal stream when switching targets or closing), and show a concise acquired/ready indicator + `"Change Source"` button on Card 1.
       - On X11: present window/monitor/area confirmation right on Card 1 (showing selected source/monitor/window/region + `"Change Source"`), so clicking `Start Recording` never pops a duplicate target/screen-sharing dialog.
       - Add an `in_self_test` / `suppress_auto_picker` guard around programmatic button toggles inside `--gui-self-test` so headless Xvfb self-tests do not block on modal dialogs or external portals.
     * Clicking `Start Recording` with an already-chosen/ready source starts recording immediately (respecting Delay if set), pumps GTK events, and minimizes/iconifies the main window (`gtk_window_iconify`) cleanly (avoiding redundant re-prompting).
     * Active recording tray & restore UX (zero new external shared libraries in `DEBIAN/control` — reuse linked `gtk+-3.0`, `gio-unix-2.0`/GDBus, `cairo`, `libX11`):
       - Provide a system tray integration (`GtkStatusIcon` on X11 + Wayland/GNOME-compatible `org.kde.StatusNotifierItem` over `GDBusConnection` when session bus allows, plus a compact unobtrusive controller / tray indicator bar fallback or synced state) exposing `Stop Recording`, `Pause / Resume`, and `Restore Window`.
       - Clicking tray `Stop Recording` OR restoring the main window (`gtk_window_deiconify` + `gtk_window_present`) and clicking `Stop Recording` cleanly stops recording, auto-restores the main window if minimized, and brings forward the Save MP4 flow.
   - **Web Studio (`src/`)**:
     * Card 1 clicking `Entire Screen`, `App Window`, `Browser Tab`, or `Select Area` immediately triggers `getDisplayMedia` upfront (with proper MediaStream track cleanup on switch/unmount, `"Change Source"` action, and crop-area setup when `Select Area`), so clicking `Start Recording` starts immediately with zero second screen-sharing prompt!
     * Clicking `Start Recording` collapses/minimizes the main studio view into a compact floating/pinned recording tray bar (`Stop & Save MP4`, `Pause / Resume`, `Restore Studio`, live timer + target label), while keeping Document PiP / restore-to-stop working smoothly.
3. Write `.workflow/change-code-plan.md` containing:
   - Scoped architecture plan & minimal file change list.
   - Exact file paths, module exports, struct fields, and function/type/API signatures.
   - Exact UI `data-testid` selectors / widget names.
   - Confirmed build and test commands (`make -C native`, `make -C native clean && make -C native test`, `npm run lint && npm run build && npm run build:deb`, `npm test`, and confirm native GUI self-test coverage).
   - Itemized `- [ ]` acceptance checklist mapped 1:1 to every spec requirement.

{COMMON_CHILD_CONSTRAINTS}

Call `finish` with `{{"status": "done", "summary": "..."}}` once `.workflow/change-code-plan.md` is written cleanly.""",
        )
        log(f"Phase 1 finished: {plan_res}")

    if plan_checked_off:
        phase("Phase 2: Initial Implementation (Already Completed)")
        log("Reusing completed Phase 2 implementation (all checklist items marked [x]).")
    else:
        phase("Phase 2: Initial Implementation")
        log("Implementing changes with MODEL_CODER (flash)...")
        impl_res = await agent(
            role="Feature Implementer",
            type_name="self",
            workspace="inherit",
            model=MODEL_CODER,
            schema=RESULT_SCHEMA,
            prompt=f"""You are executing Phase 2 of an automated engineering workflow in {WORKSPACE}.

INSTRUCTIONS:
1. Read `.workflow/change-code-plan.md` completely.
2. Implement EVERY requirement and UI `data-testid` / GTK widget update cleanly across the planned files, following the exact signatures and invariants in `.workflow/change-code-plan.md`.
3. Do NOT write or alter any files tracked as external locked tests; update `[x]` on completed checklist items in `.workflow/change-code-plan.md`.
4. Before calling `finish`, you MUST run and pass the full build command:
   `{FAST_BUILD_CMD}`
   Fix any compiler warnings/errors, TypeScript errors, Vite build errors, or `.deb` packaging errors before finishing.
5. Verify `native/bin/screenrec` has executable permissions (`0755`) and no `_GNU_SOURCE` was introduced in `native/src/*.c`.

{COMMON_CHILD_CONSTRAINTS}

Call `finish` with `{{"status": "done", "summary": "..."}}` when built cleanly.""",
        )
        log(f"Phase 2 finished: {impl_res}")

    phase("Phase 3: Spec-Anchored Test Suite")
    log("Writing spec-anchored tests with MODEL_HIGH (pro)...")
    test_write_res = await agent(
        role="Spec-Anchored Test Author",
        type_name="self",
        workspace="inherit",
        model=MODEL_HIGH,
        schema=RESULT_SCHEMA,
        prompt=f"""You are executing Phase 3 of an automated engineering workflow in {WORKSPACE}.

TARGET FEATURE SPECIFICATION:
{TARGET_SPEC}

INSTRUCTIONS:
1. Read `.workflow/change-code-plan.md` (and inspect only the test files / relevant interfaces needed to write solid tests).
2. Write high-coverage unit, functional, edge-case, and integration tests anchored STRICTLY to the Target Feature Specification:
   - Native C tests in `native/` (including X11 + Wayland upfront stream/target state machine, stream reuse without double-prompting, cleanup on switch/cancel, tray/restore state transitions, minimize-on-start + restore-on-stop, and `--gui-self-test` verification under Xvfb without modal deadlocks).
   - TypeScript / Web workflow tests under `tests/` and/or `src/utils/*.test.ts` testing upfront Card 1 source acquisition (`getDisplayMedia` triggered on target click rather than Start Recording, source swap cleanup, `"Change Source"`, Start Recording minimizing to tray bar, Pause/Resume, Restore Studio, and Stop & Save MP4).
3. Compute SHA-256 hex digests of every locked test file (including all newly added or updated test files in `tests/`, `native/src/`, `src/utils/*.test.ts` that define spec tests) and write `.workflow/locked-tests.json` with schema:
   `{{"test_commands": ["make -C native clean && make -C native test", "npm test"], "locked_files": {{"relative/path/to/test": "<sha256_hex>"}}}}`
   Ensure exact commands in `test_commands` run cleanly via `subprocess.run(..., shell=True)` and cover every new test.
4. Run the test commands once to confirm valid test syntax/execution (if implementation bugs cause legitimate spec assertions to fail, leave the spec assertions intact for Phase 4-6 to repair!).

{COMMON_CHILD_CONSTRAINTS}

Call `finish` with `{{"status": "locked", "summary": "..."}}` when `.workflow/locked-tests.json` is written.""",
    )
    log(f"Phase 3 finished: {test_write_res}")

    # Phase 4-6 Bounded Repair Loop
    total_runs = 0
    consecutive_retries = 0
    prev_failure_count = None
    no_improvement_streak = 0
    escalated_once = False
    checkpoint_dir = snapshot_workspace()

    try:
        while True:
            ok_locked, tampered = verify_locked_tests()
            if not ok_locked:
                reason = "Locked test integrity violation:\n" + "\n".join(tampered)
                with open(BLOCKED_REPORT_PATH, "w", encoding="utf-8") as f:
                    f.write("# Blocked Report\n\n" + reason + "\n")
                return {"status": "blocked", "summary": reason}

            total_runs += 1
            phase(f"Phase 4: Test Execution Run #{total_runs}")
            log(f"Running deterministic 0-token test suite (run #{total_runs})...")
            failure_count, results = run_phase4_tests()
            log(f"Run #{total_runs} finished with {failure_count} failing command(s).")

            if failure_count == 0:
                log("All test suites passed cleanly!")
                return {
                    "status": "passed",
                    "summary": f"Completed cleanly in {total_runs} Phase 4 test run(s) with 0 failures.",
                }

            # Rollback check if failure count regressed strictly
            if prev_failure_count is not None and failure_count > prev_failure_count:
                log(
                    f"Failure count regressed ({prev_failure_count} -> {failure_count}); rolling back to last checkpoint..."
                )
                restore_snapshot(checkpoint_dir)
                subprocess.run(FAST_BUILD_CMD, cwd=WORKSPACE, shell=True, capture_output=True)
            else:
                shutil.rmtree(checkpoint_dir, ignore_errors=True)
                checkpoint_dir = snapshot_workspace()

            if prev_failure_count is not None and failure_count >= prev_failure_count:
                no_improvement_streak += 1
            else:
                no_improvement_streak = 0
            prev_failure_count = failure_count

            if total_runs >= MAX_TOTAL_RUNS or consecutive_retries >= MAX_CONSECUTIVE_RETRIES:
                reason = (
                    f"Circuit breaker triggered: total_runs={total_runs}/{MAX_TOTAL_RUNS}, "
                    f"consecutive_retries={consecutive_retries}/{MAX_CONSECUTIVE_RETRIES}, "
                    f"remaining_failures={failure_count}."
                )
                with open(BLOCKED_REPORT_PATH, "w", encoding="utf-8") as f:
                    f.write("# Blocked Report\n\n" + reason + "\n")
                return {"status": "blocked", "summary": reason}

            consecutive_retries += 1

            phase(f"Phase 5: Failure Triage #{consecutive_retries}")
            log("Triaging failures with MODEL_HIGH (pro)...")
            triage_res = await agent(
                role="Failure Triage Analyst",
                type_name="self",
                workspace="inherit",
                model=MODEL_HIGH,
                schema=RESULT_SCHEMA,
                prompt=f"""You are executing Phase 5 Failure Triage in {WORKSPACE}.

INSTRUCTIONS:
1. Read `.workflow/failures/summary.txt` and every `.workflow/failures/failure_*.log`.
2. Read relevant sections of `.workflow/change-code-plan.md` and the failing source/test lines.
3. Write a crisp, actionable root-cause analysis and minimal code-fix plan (NO edits to locked test files unless a genuine typo exists in locked test path config, otherwise fix implementation code ONLY) into `.workflow/failures/triage.md`.

{COMMON_CHILD_CONSTRAINTS}

Call `finish` with `{{"status": "triaged", "summary": "..."}}` when `.workflow/failures/triage.md` is written.""",
            )
            log(f"Phase 5 triage #{consecutive_retries} finished: {triage_res}")

            use_high_escalation = no_improvement_streak >= 2 and not escalated_once
            repair_model = MODEL_HIGH if use_high_escalation else MODEL_CODER
            if use_high_escalation:
                escalated_once = True
                log("Stall detected; triggering single MODEL_HIGH escalation for Phase 6 repair...")

            phase(f"Phase 6: Targeted Repair #{consecutive_retries}")
            repair_res = await agent(
                role="Targeted Repair Engineer",
                type_name="self",
                workspace="inherit",
                model=repair_model,
                schema=RESULT_SCHEMA,
                prompt=f"""You are executing Phase 6 Targeted Repair in {WORKSPACE}.

INSTRUCTIONS:
1. Read `.workflow/failures/triage.md` and `.workflow/change-code-plan.md`.
2. Apply ONLY the minimal implementation fixes needed to pass the failing tests.
3. NEVER modify any file listed in `.workflow/locked-tests.json` under `locked_files`.
4. Before calling `finish`, run and pass:
   `{FAST_BUILD_CMD}`

{COMMON_CHILD_CONSTRAINTS}

Call `finish` with `{{"status": "repaired", "summary": "..."}}` when the fix builds cleanly.""",
            )
            log(f"Phase 6 repair #{consecutive_retries} finished: {repair_res}")
    finally:
        shutil.rmtree(checkpoint_dir, ignore_errors=True)


result = await main()
log(f"Workflow complete: {result}")
if isinstance(result, dict) and result.get("status") != "passed":
    raise RuntimeError(result.get("summary", "Workflow blocked"))
