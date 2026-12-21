"""Exercise the documented CLI with synthetic fixtures and a real terminal."""

import errno
import hashlib
import os
from pathlib import Path
import pty
import re
import select
import shutil
import signal
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
CLI = ["node", str(ROOT / "review.mjs")]
PROMPT = rb"Type (ACCEPT [0-9a-f]{12} [0-9a-f]{6}) to approve these bytes, or REJECT to decline\.\r?\n> "


def terminal_review(directory, cancel=False):
    pid, terminal = pty.fork()
    if pid == 0:
        os.chdir(directory)
        os.execvp(CLI[0], [*CLI, "review.json"])

    output = b""
    answered = False
    deadline = time.monotonic() + 10
    try:
        while True:
            ready, _, _ = select.select([terminal], [], [], max(0, deadline - time.monotonic()))
            if not ready:
                raise TimeoutError(f"Review did not finish: {output!r}")
            try:
                chunk = os.read(terminal, 4096)
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
                break
            if not chunk:
                break
            output += chunk
            prompt = re.search(PROMPT, output)
            if prompt and not answered:
                os.write(terminal, b"\x04" if cancel else prompt[1] + b"\n")
                answered = True
    except BaseException:
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
        raise
    finally:
        os.close(terminal)

    _, status = os.waitpid(pid, 0)
    assert answered, output
    return os.waitstatus_to_exitcode(status), output.decode().replace("\r\n", "\n")


def check_cli(directory, args, expected):
    result = subprocess.run(
        [*CLI, *args, "review.json"], cwd=directory, text=True, capture_output=True, timeout=10
    )
    actual = (result.returncode, result.stdout, result.stderr)
    assert actual == expected, actual


def smoke():
    with tempfile.TemporaryDirectory(prefix="approve-cli-") as directory:
        work = Path(directory)
        stopped = work / "stopped"
        stopped.mkdir(mode=0o700)
        for name in ("review.json", "draft.txt"):
            shutil.copyfile(ROOT / name, work / name)
            shutil.copyfile(ROOT / "stopped" / name, stopped / name)

        draft = work / "draft.txt"
        original = draft.read_bytes()
        digest = hashlib.sha256(original).hexdigest()
        verified = (0, f"Verified. SHA-256 {digest}\n", "")

        code, output = terminal_review(work)
        assert code == 0, (code, output)
        assert f"SHA-256 {digest}\n" in output, output
        assert output.endswith("Approved. Verify before use with node review.mjs verify review.json\n"), output
        assert (work / "approved/draft.txt").read_bytes() == original
        check_cli(work, ["verify"], verified)
        print("PTY acceptance and verification passed (0, 0)")

        changed = original.replace(b"Friday", b"Saturday")
        assert changed != original
        draft.write_bytes(changed)
        check_cli(work, ["verify"], (1, "", "Refused. Approval does not match the inputs.\n"))
        print("Changed input refused (1)")

        draft.write_bytes(original)
        code, output = terminal_review(work)
        assert code == 0 and "Approved." in output, (code, output)
        check_cli(work, ["verify"], verified)
        code, output = terminal_review(work, cancel=True)
        assert code == 1, (code, output)
        assert output.endswith("Refused. Cancelled or incorrect confirmation.\n"), output
        assert not (work / "approved").exists()
        assert not (work / ".reviewing").exists()
        check_cli(work, ["verify"], (1, "", "Refused. Unsafe approval directory.\n"))
        print("PTY EOF (Ctrl-D) retired a previously verified approval (1, 1)")

        check_cli(stopped, [], (1, "", "Refused. Review stopped by configuration.\n"))
        assert not (stopped / "approved").exists()
        assert not (stopped / ".reviewing").exists()
        print("Stopped demo refused before the prompt (1)")


if __name__ == "__main__":
    smoke()
