"""Run the offline test cases from the repository root on one shared pool."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import partial
from itertools import zip_longest
import os
import subprocess
import sys
from time import monotonic
import traceback


REAL_TUI = "test_tui_real"


@dataclass
class Outcome:
    passed: bool
    output: str
    skipped: bool = False


@dataclass
class TimedOutcome:
    started: float
    finished: float
    outcome: Outcome


def command_output(command):
    return subprocess.run(command, capture_output=True, text=True, errors="replace")


def run_command(command):
    result = command_output(command)
    output = result.stdout + result.stderr
    if result.returncode:
        output += f"\nCommand exited with status {result.returncode}: {' '.join(command)}\n"
    return Outcome(result.returncode == 0, output)


def run_worktree_case(command, name):
    result = command_output(command)
    output = result.stdout + result.stderr
    filesystem_cases = {
        "test_worktree.WorktreeContracts.test_land_accepts_a_case_only_rename",
        "test_worktree.WorktreeContracts.test_land_blocks_an_ignored_case_variant",
    }
    marker = f"SKIP {name}: fixture filesystem is case-sensitive\n"
    if name in filesystem_cases and result.returncode == 77 and result.stdout == "" and result.stderr == marker:
        return Outcome(False, output, skipped=True)
    if result.returncode:
        output += f"\nCommand exited with status {result.returncode}: {' '.join(command)}\n"
    return Outcome(result.returncode == 0, output)


def discover_suites():
    suites = {}
    for script, interpreter in (("test_quill.sh", "zsh"),
                                ("test_large_context.ts", "bun"),
                                ("test_tui_real.ts", "bun"),
                                ("test_tui.ts", "bun"),
                                ("test_worktree.ts", "bun"),
                                ("test_release.sh", "zsh")):
        command = ([interpreter, "--no-env-file", "--config=/dev/null", script]
                   if script in ("test_tui.ts", "test_worktree.ts") else [interpreter, script])
        listed = command_output([*command, "--list-cases"])
        if listed.returncode:
            raise RuntimeError(f"{script} case discovery exited with status {listed.returncode}\n"
                               f"{listed.stdout}{listed.stderr}")
        suites[script] = [
            (name, partial(run_worktree_case, [*command, "--case", name], name))
            if script == "test_worktree.ts" else
            (name, partial(run_command, [*command, "--case", name]))
            for name in listed.stdout.splitlines()
        ]

    for suite, cases in suites.items():
        if not cases:
            raise RuntimeError(f"{suite} discovered no test cases")
    return suites


def run_case(test, prerequisite=None):
    if prerequisite is not None and not prerequisite.result().outcome.passed:
        return None
    started = monotonic()
    try:
        outcome = test()
    except Exception:
        outcome = Outcome(False, traceback.format_exc())
    return TimedOutcome(started, monotonic(), outcome)


def report_suite(suite, jobs):
    results = [(name, job.result()) for name, job in jobs]
    duration = max(result.finished for _, result in results) - min(result.started for _, result in results)
    passed = sum(result.outcome.passed for _, result in results)
    skipped = sum(result.outcome.skipped for _, result in results)
    failed = len(results) - passed - skipped
    print(f"{suite}: {duration:.2f}s, {passed} passed, {skipped} skipped, {failed} failed", flush=True)
    for name, result in results:
        outcome = result.outcome
        if not (outcome.passed or outcome.skipped):
            print(f"  FAIL {name}\n{outcome.output.rstrip()}", flush=True)
    return failed == 0


def main():
    suites = discover_suites()
    jobs = {suite: [] for suite in suites}
    real_suite = f"{REAL_TUI}.ts"
    with ThreadPoolExecutor(max_workers=os.cpu_count() or 1) as workers:
        setup = workers.submit(run_case, partial(run_command, ["./scripts/setup-deps"]))
        # Interleave the suites in one queue so any free worker can take the next case.
        for round_cases in zip_longest(*suites.values()):
            for suite, case in zip(suites, round_cases):
                if case is not None:
                    name, test = case
                    prerequisite = setup if suite == real_suite else None
                    jobs[suite].append((name, workers.submit(run_case, test, prerequisite)))

        setup_result = setup.result()
        setup_elapsed = setup_result.finished - setup_result.started
        print(f"scripts/setup-deps: {setup_elapsed:.2f}s", flush=True)
        print(setup_result.outcome.output.rstrip(), flush=True)

        passed = [setup_result.outcome.passed]
        for suite, cases in jobs.items():
            if suite == real_suite and not setup_result.outcome.passed:
                print(f"{suite}: blocked by scripts/setup-deps failure", flush=True)
            else:
                passed.append(report_suite(suite, cases))
    return 0 if all(passed) else 1


if __name__ == "__main__":
    sys.exit(main())
