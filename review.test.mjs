import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { review, verify } from './review-core.mjs';

const cli = fileURLToPath(new URL('./review.mjs', import.meta.url));
const body = 'The gate opens on Monday.\nBring a "map".';
const config = '{"draft":"notice.txt","stop":false}\n';
const quiet = () => {};
const answer = prompt => prompt.match(/^Type (ACCEPT [0-9a-f]{12} [0-9a-f]{6}) /m)[1];
const approve = () => review(answer, quiet);
const write = fs.writeFileSync;
const read = file => fs.readFileSync(file, 'utf8');

function scenario(title, run) {
  test(title, async t => {
    const cwd = process.cwd();
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'draft-test-'));
    try {
      process.chdir(temp);
      write('review.json', config);
      write('notice.txt', body);
      await run(t);
    } finally {
      process.chdir(cwd);
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
}

function noApproval() {
  assert.throws(verify);
  assert.equal(fs.existsSync('approved'), false);
  assert.equal(fs.existsSync('.reviewing'), false);
}

scenario('display reconstructs the exact bytes, including an unterminated final line', async () => {
  const digest = createHash('sha256').update(body).digest('hex');
  await review(prompt => {
    const shown = prompt.split('\n').filter(line => line.startsWith('| '));
    assert.equal(shown.map(line => JSON.parse(line.slice(2))).join(''), body);
    assert.ok(prompt.includes('SHA-256 ' + digest));
    assert.ok(answer(prompt).includes(digest.slice(0, 12)));
    assert.throws(verify);
    return answer(prompt);
  }, quiet);
  assert.equal(verify(), digest);
  assert.equal(read('approved/draft.txt'), body);
  const receipt = JSON.parse(read('approved/receipt.json'));
  assert.equal(receipt.decision, 'accepted');
  assert.equal(receipt.sha256, digest);
  assert.deepEqual(fs.readdirSync('approved').sort(), ['draft.txt', 'receipt.json']);
  const result = spawnSync(process.execPath, [cli, 'verify', 'review.json'], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.ok(result.stdout.includes(digest));
});

scenario('one word invalidates approval and a fresh review succeeds', async () => {
  await approve();
  write('notice.txt', body.replace('Monday', 'Tuesday'));
  assert.throws(verify);
  await approve();
  assert.equal(read('approved/draft.txt'), read('notice.txt'));
  verify();
});

for (const [label, change] of [
  ['changed word', () => write('notice.txt', body.replace('Monday', 'Sunday'))],
  ['missing draft', () => fs.unlinkSync('notice.txt')],
  ['missing configuration', () => fs.unlinkSync('review.json')],
  ['configuration whitespace', () => write('review.json', config + '\n')],
  ['stop flag', () => write('review.json', config.replace('false', 'true'))],
  ['stop file', () => write('STOP', '')],
  ['replacement with identical bytes', () => {
    write('other.txt', body);
    fs.renameSync('other.txt', 'notice.txt');
  }],
]) {
  scenario(label + ' during review blocks publication', async () => {
    await assert.rejects(review(prompt => { change(); return answer(prompt); }, quiet));
    noApproval();
  });
  scenario(label + ' after review blocks verification', async () => {
    await approve();
    change();
    assert.throws(verify);
  });
}

scenario('a change reverted during review is detected', async () => {
  await assert.rejects(review(prompt => {
    write('notice.txt', 'Changed');
    write('notice.txt', body);
    return answer(prompt);
  }, quiet));
  noApproval();
});

for (const response of ['REJECT', 'ACCEPT', 'yes', '', null, undefined]) {
  scenario('no stale approval for response ' + JSON.stringify(response), async () => {
    await approve();
    await assert.rejects(review(() => response, quiet));
    noApproval();
  });
}

scenario('wrong fingerprint and input errors fail closed', async () => {
  await assert.rejects(review(prompt => answer(prompt).replace(/[0-9a-f]{12}/, '000000000000'), quiet));
  await assert.rejects(review(() => { throw new Error('interrupted'); }, quiet));
  noApproval();
});

scenario('a stale approval is removed even when the new input is missing', async () => {
  await approve();
  fs.unlinkSync('notice.txt');
  await assert.rejects(approve());
  noApproval();
});

scenario('CLI refuses piped decisions, EOF and unexpected arguments', async () => {
  for (const [args, input] of [
    [['review.json'], 'ACCEPT\n'], [['review.json'], ''],
    [['../review.json'], ''], [['review.json', '--yes'], ''], [[], ''],
  ]) {
    const result = spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^Refused\./);
    noApproval();
  }
});

scenario('unsafe names, duplicate fields, unknown fields and malformed JSON never display', async () => {
  for (const value of [
    ...['../notice.txt', '/notice.txt', 'a/b.txt', 'a\\b.txt', '.secret.txt',
      'bad\u001b.txt', 'notice.txt\n'].map(draft => JSON.stringify({ draft, stop: false })),
    '{}', '{', config.replace('false', '"false"'), config.replace('false', 'false,"stop":false'),
    config.replace('false', 'false,"extra":0'), config.replace('false', 'true'),
  ]) {
    write('review.json', value);
    let shown = false;
    await assert.rejects(review(() => { shown = true; }, quiet));
    assert.equal(shown, false);
    noApproval();
  }
});

scenario('empty, oversized, binary and terminal-spoofing drafts never display', async () => {
  for (const value of ['', ' \n', 'x'.repeat(16385), 'x\u001b[2J', 'x\r', '\0x', 'x\t',
    'x\u202e', 'x\u009b', Buffer.from([255])]) {
    write('notice.txt', value);
    let shown = false;
    await assert.rejects(review(() => { shown = true; }, quiet));
    assert.equal(shown, false);
    noApproval();
  }
});

for (const name of ['review.json', 'notice.txt']) {
  scenario('refuse symlinks, hard links and directories for ' + name, async () => {
    fs.renameSync(name, 'original');
    fs.symlinkSync('original', name);
    await assert.rejects(approve());
    fs.unlinkSync(name);
    fs.linkSync('original', name);
    await assert.rejects(approve());
    fs.unlinkSync(name);
    fs.mkdirSync(name);
    await assert.rejects(approve());
    noApproval();
  });
}

for (const file of ['approved/draft.txt', 'approved/receipt.json']) {
  scenario('tamper, deletion and link substitution in ' + file, async () => {
    await approve();
    const original = read(file);
    write(file, original + ' ');
    assert.throws(verify);
    fs.unlinkSync(file);
    assert.throws(verify);
    write('outside', original);
    fs.symlinkSync('../outside', file);
    assert.throws(verify);
    await assert.rejects(approve());
    assert.equal(read('outside'), original);
  });
}

scenario('do not follow a linked publication directory or a dangling STOP', async () => {
  fs.mkdirSync('outside');
  fs.symlinkSync('outside', 'approved');
  await assert.rejects(approve());
  assert.deepEqual(fs.readdirSync('outside'), []);
  fs.unlinkSync('approved');
  fs.rmdirSync('.reviewing');
  fs.symlinkSync('absent', 'STOP');
  await assert.rejects(approve());
  noApproval();
});

scenario('unexpected output files and unsafe permissions are preserved and refused', async () => {
  await approve();
  write('approved/extra', 'keep');
  assert.throws(verify);
  await assert.rejects(approve());
  assert.equal(read('approved/extra'), 'keep');
  fs.unlinkSync('approved/extra');
  assert.throws(verify, /interrupted/);
  fs.rmdirSync('.reviewing');
  fs.chmodSync('approved', 0o755);
  assert.throws(verify);
  await assert.rejects(approve());
});

scenario('a failed retirement cannot revive an earlier decision', async t => {
  await approve();
  const unlink = t.mock.method(fs, 'unlinkSync', () => { throw new Error('read only'); });
  await assert.rejects(approve(), /read only/);
  unlink.mock.restore();
  assert.throws(verify, /interrupted/);
  await assert.rejects(approve(), /interrupted/);
});

scenario('a transient stop entry during review invalidates the directory version', async () => {
  await assert.rejects(review(prompt => {
    write('STOP', '');
    fs.unlinkSync('STOP');
    return answer(prompt);
  }, quiet));
  noApproval();
});

scenario('an altered receipt decision or substituted draft and receipt is refused', async () => {
  await approve();
  const receipt = JSON.parse(read('approved/receipt.json'));
  receipt.decision = 'rejected';
  write('approved/receipt.json', JSON.stringify(receipt) + '\n');
  assert.throws(verify);
  const substitute = 'A different draft.';
  write('approved/draft.txt', substitute);
  receipt.decision = 'accepted';
  receipt.sha256 = createHash('sha256').update(substitute).digest('hex');
  write('approved/receipt.json', JSON.stringify(receipt) + '\n');
  assert.throws(verify);
});

scenario('competing reviewer and abandoned lock block approval and verification', async () => {
  await review(async prompt => {
    await assert.rejects(approve());
    assert.throws(verify);
    return answer(prompt);
  }, quiet);
  verify();
  fs.mkdirSync('.reviewing');
  assert.throws(verify);
  await assert.rejects(approve());
});

scenario('a replaced staging directory is never followed', async () => {
  fs.mkdirSync('outside');
  await assert.rejects(review(prompt => {
    fs.renameSync('.reviewing', 'moved');
    fs.symlinkSync('outside', '.reviewing');
    return answer(prompt);
  }, quiet));
  assert.deepEqual(fs.readdirSync('outside'), []);
  assert.throws(verify);
});

scenario('a receipt write failure cleans up the staged copy', async t => {
  let attempted = false;
  t.mock.method(fs, 'writeFileSync', (file, ...args) => {
    if (file === '.reviewing/receipt.json') {
      attempted = true;
      throw new Error('disk full');
    }
    return write(file, ...args);
  });
  await assert.rejects(approve(), /disk full/);
  assert.ok(attempted);
  noApproval();
});

scenario('a change while staging fails the final comparison', async t => {
  t.mock.method(fs, 'writeFileSync', (file, ...args) => {
    write(file, ...args);
    if (file === '.reviewing/receipt.json') write('notice.txt', 'Changed');
  });
  await assert.rejects(approve(), /changed/);
  noApproval();
});

scenario('rename and terminal write failures leave no approval', async t => {
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error('rename failed'); });
  await assert.rejects(approve(), /rename failed/);
  noApproval();
  rename.mock.restore();
  await assert.rejects(review(answer, () => { throw new Error('no display'); }), /no display/);
  noApproval();
});
