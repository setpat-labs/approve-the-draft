# Approve the Draft

[English · Quickstart](#try-it-offline) · [Deutsch · Kurzstart](#kurzstart)

Review a short text at the terminal and keep a local copy of exactly what you accepted. A second command checks the copy, the decision and the current inputs together. A one-word edit requires another review. Nothing is sent or published.

## Try it offline

Use Node.js 22 or newer on macOS or Linux. Work in a dedicated local directory you own, with group and public writes disabled. The included reading-room notice is synthetic. No packages or setup are required.

**Warning:** Starting a review removes the previous approved copy and receipt before checking the new inputs, even if the review is stopped, cancelled or rejected.

```sh
node review.mjs review.json
```

Read the quoted lines and the SHA-256 fingerprint. Each line is a JSON string, so `\n` means a line break and `\\` means a literal backslash. Type the full displayed `ACCEPT` phrase, including the fingerprint prefix and fresh code, then press Enter. Expect `Approved.` and two private files in `approved/`. Type `REJECT` to decline. Piped input, a wrong phrase, Ctrl-C and EOF all fail closed.

| Try next | Expected result |
| --- | --- |
| `node review.mjs verify review.json` | `Verified.` with the same fingerprint and exit 0 |
| Change Friday to Saturday in `draft.txt` and verify again | `Refused.` and exit 1 |
| `(cd stopped && node ../review.mjs review.json)` | Exit 1 before the prompt because the stop flag is set |
| `node --test review.test.mjs` | All offline checks pass in disposable directories |

## Operate it

Keep the two input files in the working directory. Use exactly this field order and spelling in `review.json` (up to 1,024 bytes).

```json
{"draft":"draft.txt","stop":false}
```

- Choose a single filename ending in `.txt`. Start with a letter or digit and use up to 64 ASCII letters, digits, hyphens or underscores before the extension. Paths and links are refused.
- Use printable ASCII and LF only for both files. The draft must contain visible text and fit in 16,384 bytes. These limits prevent terminal controls and hidden formatting. Use a terminal with enough scrollback to inspect the whole draft.
- Set `stop` to `true` or place a `STOP` entry in the directory to block review and verification. The file acts as a temporary hold while present. Keep the directory quiet during review. Even unrelated directory entry changes can cancel it.
- Reserve `approved/` and `.reviewing/` for the tool. Starting a review retires the previous pair **before** reading the new inputs, even if you later decline. It stages the copy and receipt together and renames the directory after rechecking the inputs. No rejection history is kept.
- After a crash or unsafe output, a lock or untrusted files may remain. Confirm no review is running, set aside both reserved directories without following links, inspect them privately and start a fresh review. Never recover an approval by removing only the lock.

**Verify immediately before use.** Only use `approved/draft.txt` when verification exits 0. Verification is read-only. Files left after a failed check carry no authority. The unsigned `receipt.json` stores the decision, hashes of the draft and configuration, and a hash of both files’ identity, size and timestamps. Replacing or touching inputs can invalidate approval even if the text looks unchanged.

## Trust and limits

This same-user demo catches accidental changes. Anyone able to change the program, control the terminal or rewrite all files can manufacture a decision. A real permission boundary needs a separate reviewer account controlling the program, working directory, configuration, stop control and outputs. Give the drafting account access only to its own submission area. Have the reviewer import a regular file into the protected directory before review.

Use a trusted local filesystem with high-resolution timestamps and atomic directory rename. Checks are point-in-time. They cannot exclude hostile concurrent writers, guarantee crash durability or protect a copy changed after verification. Keep the original inputs in place and protect terminal scrollback as carefully as the draft.

## Kurzstart

**Achtung:** Beim Start einer Prüfung werden die zuletzt freigegebene Kopie und der Freigabebeleg gelöscht, bevor die neuen Eingaben geprüft werden. Das gilt auch, wenn die Prüfung gestoppt oder abgebrochen oder die Freigabe abgelehnt wird.

Im Projektordner `node review.mjs review.json` ausführen. Text und Prüfsumme lesen. Zum Freigeben die vollständige angezeigte Zeile ab `ACCEPT` bis einschließlich des Codes eingeben, zum Ablehnen `REJECT`. Vor der Verwendung `node review.mjs verify review.json` ausführen. Nur bei `Verified.` und Exitcode 0 die Datei `approved/draft.txt` verwenden. Nach jeder Änderung erneut prüfen und freigeben.

MIT licensed. See [LICENSE](LICENSE).
