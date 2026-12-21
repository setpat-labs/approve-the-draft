import { writeSync } from 'node:fs';
import { review, verify } from './review-core.mjs';

function print(message) {
  const bytes = Buffer.from(message);
  let offset = 0;
  while (offset < bytes.length) {
    const written = writeSync(1, bytes, offset);
    if (!written) throw new Error('Display failed.');
    offset += written;
  }
}

function ask(prompt) {
  const input = process.stdin;
  if (!input.isTTY || !process.stdout.isTTY || input.isRaw) {
    throw new Error('Review requires an interactive terminal.');
  }
  print(prompt);
  return new Promise(resolve => {
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'];
    function finish(answer) {
      input.pause();
      input.off('data', onData);
      for (const event of ['end', 'close', 'error']) input.off(event, cancel);
      for (const signal of signals) process.off(signal, cancel);
      resolve(answer);
    }
    function cancel() { finish(null); }
    function onData(bytes) {
      const line = bytes.toString('latin1');
      finish(/^[\x20-\x7e]+\n$/.test(line) ? line.slice(0, -1) : null);
    }
    for (const signal of signals) process.once(signal, cancel);
    for (const event of ['end', 'close', 'error']) input.once(event, cancel);
    input.once('data', onData);
  });
}

try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === 'review.json') {
    await review(ask, print);
  } else if (args.length === 2 && args[0] === 'verify' && args[1] === 'review.json') {
    print('Verified. SHA-256 ' + verify() + '\n');
  } else {
    throw new Error('Usage: node review.mjs [verify] review.json');
  }
} catch (error) {
  // Native errors may include untrusted paths. Keep them out of terminal output.
  const reason = error.code || !(error instanceof Error) ? 'File or terminal error.' : error.message;
  process.stderr.write('Refused. ' + reason + '\n');
  process.exitCode = 1;
}
