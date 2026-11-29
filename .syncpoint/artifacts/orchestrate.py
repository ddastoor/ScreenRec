import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile

WORKSPACE = WORKSPACES[0] if WORKSPACES else "/home/dastoor/Projects/ScreenRec"
WF_DIR = os.path.join(WORKSPACE, ".workflow")
PLAN_PATH = os.path.join(WF_DIR, "change-code-plan.md")
LOCKED_TESTS_PATH = os.path.join(WF_DIR, "locked-tests.json")
FAILURES_DIR = os.path.join(WF_DIR, "failures")
BLOCKED_REPORT_PATH = os.path.join(WF_DIR, "blocked-report.md")

MODEL_HIGH = "pro"
MODEL_CODER = "flash"
MODEL_LOW = "flash_lite"

FAST_BUILD_CMD = "make -C native && npm run lint && npm run build && npm run build:deb"
NATIVE_TEST_CMD = "make -C native test"
NPM_TEST_CMD = "npm test"

TARGET_SPEC = (
    "make the workflow screen recording smoother and more intuitive - right now it's a little confusing."
)

RESULT_SCHEMA = {
    "type": "object",
    "properties": {
        "status": {"type": "string"},
        "summary": {"type": "string"},
    },
    "required": ["status", "summary"],
}

SHARED_CHILD_RULES = """
STRICT WORKFLOW RULES FOR THIS REPOSITORY:
1. NEVER run git commit, git tag, git push, gh release, or bump version numbers in package.json, package-lock.json, src/version.ts, native/src/core.h, or README.md (the parent orchestrator handles versioning and release after all tests pass).
2. Always preserve `#define _DEFAULT_SOURCE` and `#define _POSIX_C_SOURCE 200809L` in `native/src/*.c` (NEVER add `_GNU_SOURCE`) and keep `native/bin/screenrec` executable (`0755`).
3. You MUST end your turn by calling the `finish` tool with JSON matching {"status": "ok", "summary": "<concise summary>"}.
""".strip()


def run_shell(cmd, timeout=300):
    return subprocess.run(
        cmd,
        shell=True,
        cwd=WORKSPACE,
        capture_output=True,
        text=True,
        timeout=timeout,
    )


def snapshot_locked_tests():
    if not os.path.exists(LOCKED_TESTS_PATH):
        return {}
    with open(LOCKED_TESTS_PATH, "r", encoding="utf-8") as f:
        data = json.load(f)
    paths = data.get("locked_tests", [])
    snap = {}
    for raw_p in paths:
        rel = os.path.normpath(raw_p)
        if os.path.isabs(rel):
            rel = os.path.relpath(rel, WORKSPACE)
        full = os.path.join(WORKSPACE, rel)
        if os.path.exists(full) and os.path.isfile(full):
            with open(full, "rb") as tf:
                content = tf.read()
            snap[rel] = {
                "exists": True,
                "bytes": content,
                "sha256": hashlib.sha256(content).hexdigest(),
            }
        else:
            snap[rel] = {"exists": False, "bytes": b"", "sha256": ""}
    return snap


def enforce_locked_tests(snap):
    reverted = []
    for rel, info in snap.items():
        full = os.path.join(WORKSPACE, rel)
        if info["exists"]:
            current_bytes = None
            if os.path.exists(full) and os.path.isfile(full):
                with open(full, "rb") as tf:
                    current_bytes = tf.read()
            if current_bytes != info["bytes"]:
                os.makedirs(os.path.dirname(full), exist_ok=True)
                with open(full, "wb") as tf:
                    tf.write(info["bytes"])
                reverted.append(rel)
        else:
            if os.path.exists(full):
                os.remove(full)
                reverted.append(rel)
    if reverted:
        log(f"Reverted unauthorized edit(s) to locked test file(s): {', '.join(reverted)}")
    return reverted


def list_workspace_files_excluding_workflow():
    res = run_shell("git ls-files --cached --others --exclude-standard")
    files = []
    for line in res.stdout.splitlines():
        rel = line.strip()
        if not rel:
            continue
        norm = os.path.normpath(rel)
        if norm == ".workflow" or norm.startswith(".workflow" + os.sep):
            continue
        if norm.startswith(("node_modules" + os.sep, "dist" + os.sep, "dist-deb" + os.sep)):
            continue
        full = os.path.join(WORKSPACE, norm)
        if os.path.isfile(full):
            files.append(norm)
    return files


def capture_checkpoint(old_ckpt_dir=None):
    if old_ckpt_dir and os.path.exists(old_ckpt_dir):
        shutil.rmtree(old_ckpt_dir, ignore_errors=True)
    ckpt_dir = tempfile.mkdtemp(prefix="screenrec-wf-ckpt-")
    files_dir = os.path.join(ckpt_dir, "files")
    os.makedirs(files_dir, exist_ok=True)
    existing = list_workspace_files_excluding_workflow()
    for rel in existing:
        src = os.path.join(WORKSPACE, rel)
        dst = os.path.join(files_dir, rel)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(src, dst)
    with open(os.path.join(ckpt_dir, "manifest.json"), "w", encoding="utf-8") as mf:
        json.dump({"existing": existing}, mf)
    return ckpt_dir


def restore_checkpoint(ckpt_dir):
    with open(os.path.join(ckpt_dir, "manifest.json"), "r", encoding="utf-8") as mf:
        manifest = json.load(mf)
    expected_set = set(manifest["existing"])
    current_files = list_workspace_files_excluding_workflow()
    for rel in current_files:
        if rel not in expected_set:
            full = os.path.join(WORKSPACE, rel)
            if os.path.exists(full):
                os.remove(full)
    files_dir = os.path.join(ckpt_dir, "files")
    for rel in manifest["existing"]:
        src = os.path.join(files_dir, rel)
        dst = os.path.join(WORKSPACE, rel)
        if os.path.exists(src):
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(src, dst)
    run_shell(FAST_BUILD_CMD)


def count_unchecked_checklist():
    if not os.path.exists(PLAN_PATH):
        return ["Missing .workflow/change-code-plan.md"]
    with open(PLAN_PATH, "r", encoding="utf-8") as pf:
        lines = pf.readlines()
    unchecked = []
    for idx, line in enumerate(lines, start=1):
        if re.match(r"^\s*-\s*\[\s\]\s+", line):
            unchecked.append(f"Line {idx}: {line.strip()}")
    return unchecked


def is_browser_check_required():
    if not os.path.exists(PLAN_PATH):
        return False
    with open(PLAN_PATH, "r", encoding="utf-8") as pf:
        text = pf.read()
    return bool(re.search(r"BROWSER_CHECK_REQUIRED\s*:\s*true", text, re.IGNORECASE))


def count_build_errors(output):
    ts_errs = len(re.findall(r"error TS\d+:", output))
    c_errs = len(re.findall(r":\d+:\d+:\s*error:", output))
    return max(1, ts_errs + c_errs)


def count_native_test_failures(output):
    matches = len(
        re.findall(
            r"(Assertion.*failed|\[SelfTest\].*(?:missing|too small|failed|did not|unexpected|empty)|Aborted)",
            output,
        )
    )
    return max(1, matches)


def count_npm_test_failures(output):
    m = re.search(r"^[ℹ#]\s*fail\s+(\d+)", output, re.MULTILINE)
    if m:
        return max(1, int(m.group(1)))
    failing_lines = len(re.findall(r"^\s*(?:✖|not ok)\b", output, re.MULTILINE))
    return max(1, failing_lines)


def read_failures_excerpt():
    if not os.path.exists(FAILURES_DIR):
        return "No failure logs recorded."
    parts = []
    for fname in sorted(os.listdir(FAILURES_DIR)):
        fpath = os.path.join(FAILURES_DIR, fname)
        if os.path.isfile(fpath):
            with open(fpath, "r", encoding="utf-8", errors="replace") as f:
                txt = f.read()
            parts.append(f"### {fname}\n```text\n{txt[-3000:]}\n```")
    return "\n\n".join(parts) if parts else "No failure logs recorded."


def write_blocked_report(reason, attempt, best_failures, fixes_tried):
    excerpt = read_failures_excerpt()
    report = f"""# Blocked Report

- **Reason**: {reason}
- **Attempts Executed**: {attempt}
- **Best Failing Test Count Achieved**: {best_failures}

## Fixes Attempted
{chr(10).join(f"- {item}" for item in fixes_tried) if fixes_tried else "- None"}

## Remaining Failure Excerpts
{excerpt}

## Recommended Manual Resolution
Inspect `.workflow/change-code-plan.md` and the failure logs above, resolve the remaining discrepancy in the implicated React or Native GTK3 source files, and re-run `make -C native test && npm run lint && npm run build && npm run build:deb && npm test`.
"""
    with open(BLOCKED_REPORT_PATH, "w", encoding="utf-8") as bf:
        bf.write(report)


async def run_phase_4(attempt):
    phase(f"Phase 4: Test Execution #{attempt}")
    shutil.rmtree(FAILURES_DIR, ignore_errors=True)
    os.makedirs(FAILURES_DIR, exist_ok=True)

    failing_count = 0

    build_res = run_shell(FAST_BUILD_CMD)
    if build_res.returncode != 0:
        raw = (build_res.stdout or "") + "\n" + (build_res.stderr or "")
        with open(os.path.join(FAILURES_DIR, "build.log"), "w", encoding="utf-8") as f:
            f.write(raw)
        failing_count += count_build_errors(raw)
        log(f"Build failed on attempt #{attempt}; skipping remaining test suites until build passes.")
        return failing_count

    native_res = run_shell(NATIVE_TEST_CMD)
    if native_res.returncode != 0:
        raw = (native_res.stdout or "") + "\n" + (native_res.stderr or "")
        with open(os.path.join(FAILURES_DIR, "native-test.log"), "w", encoding="utf-8") as f:
            f.write(raw)
        failing_count += count_native_test_failures(raw)

    npm_res = run_shell(NPM_TEST_CMD)
    if npm_res.returncode != 0:
        raw = (npm_res.stdout or "") + "\n" + (npm_res.stderr or "")
        with open(os.path.join(FAILURES_DIR, "npm-test.log"), "w", encoding="utf-8") as f:
            f.write(raw)
        failing_count += count_npm_test_failures(raw)

    if is_browser_check_required():
        log(f"Running live browser verification via {MODEL_LOW} on attempt #{attempt}.")
        browser_res = await agent(
            prompt=f"""Run the live browser verification described in `.workflow/change-code-plan.md` against the local dev server WITHOUT editing any project or test files.
If any interactive check fails, write the verbatim failure trace into `.workflow/failures/browser.log`.
If everything passes, ensure `.workflow/failures/browser.log` does not exist.
{SHARED_CHILD_RULES}""",
            schema=RESULT_SCHEMA,
            role=f"Browser Verifier #{attempt}",
            type_name="self",
            workspace="inherit",
            model=MODEL_LOW,
        )
        log(f"Browser verifier finished: {browser_res['summary']}")
        browser_log = os.path.join(FAILURES_DIR, "browser.log")
        if os.path.exists(browser_log) and os.path.getsize(browser_log) > 0:
            failing_count += 1

    unchecked = count_unchecked_checklist()
    if failing_count == 0 and unchecked:
        with open(os.path.join(FAILURES_DIR, "checklist.log"), "w", encoding="utf-8") as f:
            f.write("Unchecked acceptance criteria remain in .workflow/change-code-plan.md:\n")
            f.write("\n".join(unchecked) + "\n")
        failing_count += len(unchecked)

    log(f"Phase 4 attempt #{attempt} finished with failing_test_count={failing_count}.")
    return failing_count


async def main():
    os.makedirs(FAILURES_DIR, exist_ok=True)
    if os.path.exists(BLOCKED_REPORT_PATH):
        os.remove(BLOCKED_REPORT_PATH)

    # Phase 1: Scoped Architecture Plan (MODEL_HIGH)
    phase("Phase 1: Scoped Architecture Plan")
    p1 = await agent(
        prompt=f"""You are Phase 1 (Scoped Architecture Plan) for ScreenRec.

Target Feature Specification:
"{TARGET_SPEC}"

Inspect ONLY the files directly relevant to screen recording UX and workflow clarity:
- `SPEC.md` (for quick contract lookup)
- `src/components/RecorderStudio.tsx`
- `src/App.tsx`
- `src/components/TopBar.tsx`
- `src/components/RecordingsList.tsx`
- `native/src/main.c`, `native/src/core.h`, `native/src/core.c`
- `tests/web-ui.test.ts` and `tests/debian-package.test.ts` (so all existing `data-testid` and CLI self-test contracts remain 100% compatible)

Design concrete, cohesive UX improvements across BOTH the companion React UI (`RecorderStudio.tsx` / `App.tsx`) and the Native C11+GTK3 desktop UI (`native/src/main.c`) so the screen recording workflow feels effortless, clear, and uncluttered from first launch through saving the MP4:
- Diagnose what makes the current flow confusing (e.g., cramped/noisy simultaneous options & technical command banners, unclear step order, non-obvious "Select Area" workflow vs immediate start, lack of guided next-step status / pre-record countdown option or streamlined 1-click Start, post-recording preview/save handoff friction).
- Propose minimal, well-scoped helpers/components/state improvements with exact file paths, module exports, function/type signatures, and exact `data-testid` selectors (preserving every existing `data-testid` listed in `tests/web-ui.test.ts` and `SPEC.md`, plus adding crisp new `data-testid` selectors for the improved workflow elements).
- Record exact verified build and test commands:
  - Fast build/typecheck: `make -C native && npm run lint && npm run build && npm run build:deb`
  - Unit & integration/E2E tests: `make -C native test` and `npm test`
  - Explicitly include the line `BROWSER_CHECK_REQUIRED: false` unless interactive browser UI verification cannot be covered by CLI/SSR/bundle/Xvfb E2E tests.
- Write `.workflow/change-code-plan.md` with:
  1. Scoped architecture plan & minimal file change list
  2. Exact file paths, module exports, and function/type/API signatures
  3. Exact UI `data-testid` selectors
  4. Verified fast build & unit/integration/E2E test commands + `BROWSER_CHECK_REQUIRED` flag
  5. Itemized `- [ ]` acceptance checklist mapped 1:1 to every spec requirement

{SHARED_CHILD_RULES}""",
        schema=RESULT_SCHEMA,
        role="Phase 1 Scoped Architect",
        type_name="self",
        workspace="inherit",
        model=MODEL_HIGH,
    )
    log(f"Phase 1 complete: {p1['summary']}")

    # Phase 2: Initial Implementation (MODEL_CODER)
    phase("Phase 2: Initial Implementation")
    p2 = await agent(
        prompt=f"""You are Phase 2 (Initial Implementation).
Read `.workflow/change-code-plan.md` in full, then implement all planned improvements and `data-testid` selectors cleanly across the listed React/TypeScript and Native C11+GTK3 files.
Rules:
- Mark every implemented `- [ ]` checklist item in `.workflow/change-code-plan.md` as `- [x]`.
- Keep all existing `data-testid` selectors, existing `--version`/`--probe-json`/`--gui-self-test`/`--test-region` CLI contracts, and `native/tests/test_native_core.c` assumptions intact.
- Run the fast build/typecheck command (`{FAST_BUILD_CMD}`) and fix any compiler, linter, Vite, or `.deb` packaging errors before calling `finish`.

{SHARED_CHILD_RULES}""",
        schema=RESULT_SCHEMA,
        role="Phase 2 Implementer",
        type_name="self",
        workspace="inherit",
        model=MODEL_CODER,
    )
    log(f"Phase 2 complete: {p2['summary']}")

    # Phase 3: Spec-Anchored Test Suite (MODEL_HIGH)
    phase("Phase 3: Spec-Anchored Test Suite")
    p3 = await agent(
        prompt=f"""You are Phase 3 (Spec-Anchored Test Suite).
Read the Target Feature Specification ("{TARGET_SPEC}") and `.workflow/change-code-plan.md` contracts.
Write comprehensive unit, functional, edge-case, integration, and UI/E2E tests anchored STRICTLY to the spec and planned UX workflow contracts (do NOT copy bugs from Phase 2 code; include stress/load tests ONLY if explicit throughput/latency targets appear in the spec).
Ensure both React/TypeScript workflow tests (`src/utils/*.test.ts`, `tests/web-ui.test.ts`, etc.) and Native C11 / GTK3 headless Xvfb workflow assertions (`native/tests/test_native_core.c`, `native/src/main.c` `--gui-self-test`, `tests/debian-package.test.ts`) thoroughly validate the smoother workflow, edge cases, and regressions.
Write `.workflow/locked-tests.json` containing `{{"locked_tests": [...]}}` listing EVERY test file path in the repository (both new and existing test files, relative to repo root, such as `tests/web-ui.test.ts`, `tests/debian-package.test.ts`, `tests/server-and-mp4.test.ts`, `src/utils/displayServer.test.ts`, `src/utils/recorderConfig.test.ts`, `src/utils/shortcuts.test.ts`, `native/tests/test_native_core.c`, and any new test files created).

{SHARED_CHILD_RULES}""",
        schema=RESULT_SCHEMA,
        role="Phase 3 Spec Test Author",
        type_name="self",
        workspace="inherit",
        model=MODEL_HIGH,
    )
    log(f"Phase 3 complete: {p3['summary']}")

    locked_snapshot = snapshot_locked_tests()
    best_ckpt_dir = capture_checkpoint()

    # Bounded Repair Loop (Phases 4-6)
    attempt = 1
    repairs_done = 0
    best_failures = None
    same_count_streak = 0
    last_coder_failure_count = None
    escalation_used = False
    fixes_tried = []

    while True:
        failing_count = await run_phase_4(attempt)
        has_failure_files = bool(os.path.exists(FAILURES_DIR) and os.listdir(FAILURES_DIR))

        if failing_count == 0 and not has_failure_files:
            log(f"IMMEDIATE GREEN EXIT: 0 test failures and all checklist items verified on attempt #{attempt}.")
            if os.path.exists(best_ckpt_dir):
                shutil.rmtree(best_ckpt_dir, ignore_errors=True)
            return

        if attempt == 1:
            best_failures = failing_count
            best_ckpt_dir = capture_checkpoint(best_ckpt_dir)
            last_coder_failure_count = failing_count
            improved = True
        else:
            if failing_count < best_failures:
                improved = True
                best_failures = failing_count
                best_ckpt_dir = capture_checkpoint(best_ckpt_dir)
                same_count_streak = 0
                last_coder_failure_count = failing_count
            else:
                improved = False
                if failing_count > best_failures:
                    log(f"Regression detected ({failing_count} > {best_failures}); reverting workspace to best_checkpoint.")
                    restore_checkpoint(best_ckpt_dir)
                    enforce_locked_tests(locked_snapshot)
                effective_count = min(failing_count, best_failures)
                if last_coder_failure_count is not None and effective_count == last_coder_failure_count:
                    same_count_streak += 1
                else:
                    same_count_streak = 1
                    last_coder_failure_count = effective_count

        # Circuit Breaker 3: Single Stall Escalation after 2 consecutive stalls on same failure count
        if same_count_streak >= 2 and not escalation_used:
            escalation_used = True
            phase("Stall Escalation: High-Model Direct Fix")
            esc = await agent(
                prompt=f"""You are the single allowed Stall Escalation Fix pass ({MODEL_HIGH}).
Two consecutive coder repair passes stalled on failing_test_count={best_failures}.
Read `.workflow/failures/*`, `.workflow/change-code-plan.md`, `.workflow/locked-tests.json`, and the implicated source lines.
Apply a direct fix to the production source code ONLY (unless a locked test assertion provably contradicts the spec "{TARGET_SPEC}").
Do NOT modify locked tests unnecessarily, run `{FAST_BUILD_CMD}` before finishing, and call `finish` with your summary.

{SHARED_CHILD_RULES}""",
                schema=RESULT_SCHEMA,
                role="Stall Escalation Resolver",
                type_name="self",
                workspace="inherit",
                model=MODEL_HIGH,
            )
            fixes_tried.append(f"Stall Escalation ({MODEL_HIGH}): {esc['summary']}")
            enforce_locked_tests(locked_snapshot)
            run_shell(FAST_BUILD_CMD)
            attempt += 1
            esc_failures = await run_phase_4(attempt)
            esc_has_logs = bool(os.path.exists(FAILURES_DIR) and os.listdir(FAILURES_DIR))
            if esc_failures == 0 and not esc_has_logs:
                log(f"IMMEDIATE GREEN EXIT after Stall Escalation on attempt #{attempt}.")
                shutil.rmtree(best_ckpt_dir, ignore_errors=True)
                return
            if esc_failures < best_failures:
                best_failures = esc_failures
                best_ckpt_dir = capture_checkpoint(best_ckpt_dir)
                same_count_streak = 0
                last_coder_failure_count = esc_failures
                improved = True
            else:
                if esc_failures > best_failures:
                    restore_checkpoint(best_ckpt_dir)
                    enforce_locked_tests(locked_snapshot)
                write_blocked_report(
                    "Stall escalation pass failed to reduce failures below best_failures.",
                    attempt,
                    best_failures,
                    fixes_tried,
                )
                shutil.rmtree(best_ckpt_dir, ignore_errors=True)
                raise RuntimeError("Workflow blocked after stall escalation failed to improve failure count.")

        # Circuit Breaker 1: Retry cap (4 by default, up to 8 ONLY while strictly decreasing)
        if repairs_done >= 8 or (repairs_done >= 4 and not improved):
            if failing_count > best_failures:
                restore_checkpoint(best_ckpt_dir)
                enforce_locked_tests(locked_snapshot)
            write_blocked_report(
                f"Retry budget exhausted (repairs_done={repairs_done}, improved={improved}, best_failures={best_failures}).",
                attempt,
                best_failures,
                fixes_tried,
            )
            shutil.rmtree(best_ckpt_dir, ignore_errors=True)
            raise RuntimeError("Workflow blocked: retry budget exhausted with remaining test failures.")

        # Phase 5: Failure Triage (MODEL_HIGH)
        repair_num = repairs_done + 1
        phase(f"Phase 5: Failure Triage #{repair_num}")
        p5 = await agent(
            prompt=f"""You are Phase 5 (Failure Triage #{repair_num}).
Read `.workflow/failures/*`, `.workflow/change-code-plan.md`, and ONLY the implicated source/test lines for Target Feature Specification:
"{TARGET_SPEC}"

1. Mark passing checklist items `[x]` in `.workflow/change-code-plan.md`.
2. Write or replace a concise `## Pending Fixes` section at the bottom of `.workflow/change-code-plan.md` specifying the exact root causes and targeted changes required.
3. Do NOT edit locked test files listed in `.workflow/locked-tests.json` unless you are 100% certain a test assertion directly contradicts the Target Feature Specification.

{SHARED_CHILD_RULES}""",
            schema=RESULT_SCHEMA,
            role=f"Phase 5 Failure Triage #{repair_num}",
            type_name="self",
            workspace="inherit",
            model=MODEL_HIGH,
        )
        log(f"Phase 5 triage #{repair_num}: {p5['summary']}")
        locked_snapshot = snapshot_locked_tests()

        # Phase 6: Targeted Fix (MODEL_CODER)
        phase(f"Phase 6: Targeted Fix #{repair_num}")
        p6 = await agent(
            prompt=f"""You are Phase 6 (Targeted Fix #{repair_num}).
Read `## Pending Fixes` in `.workflow/change-code-plan.md` and implement ONLY those fixes cleanly.
Rules:
- NEVER touch any test file listed in `.workflow/locked-tests.json`.
- Mark completed checklist items `[x]` in `.workflow/change-code-plan.md`.
- Run `{FAST_BUILD_CMD}` and confirm it exits 0 before calling `finish`.

{SHARED_CHILD_RULES}""",
            schema=RESULT_SCHEMA,
            role=f"Phase 6 Targeted Fix #{repair_num}",
            type_name="self",
            workspace="inherit",
            model=MODEL_CODER,
        )
        fixes_tried.append(f"Repair #{repair_num} ({MODEL_CODER}): {p6['summary']}")
        enforce_locked_tests(locked_snapshot)
        build_verify = run_shell(FAST_BUILD_CMD)
        if build_verify.returncode != 0:
            log(f"Post-Phase 6 fast build returned {build_verify.returncode}; Phase 4 will capture exact log.")

        repairs_done += 1
        attempt += 1


await main()
