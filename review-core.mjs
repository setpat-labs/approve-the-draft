import fs from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';

const pending = '.reviewing';
const published = 'approved';
const names = ['draft.txt', 'receipt.json'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const stat = path => fs.lstatSync(path, { bigint: true, throwIfNoEntry: false });
const identity = s => [s.dev, s.ino].join('/');
const version = s => [identity(s), s.size, s.mtimeNs, s.ctimeNs].join('/');

function requireThat(ok, message) {
  if (!ok) throw new Error(message);
}

function workspace() {
  requireThat(process.platform !== 'win32' && fs.constants.O_NOFOLLOW,
    'Use a local POSIX filesystem.');
  const dir = stat('.');
  requireThat(dir.uid === BigInt(process.getuid()) && !(dir.mode & 0o022n),
    'Use a reviewer-owned directory without group or public write access.');
  return version(dir);
}

function regular(s) {
  requireThat(s?.isFile() && s.nlink === 1n, 'Expected a single-link regular file.');
}

function read(path, limit) {
  const before = stat(path);
  regular(before);
  requireThat(before.size > 0n && before.size <= BigInt(limit), 'Invalid file size.');
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const fd = fs.openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const bytes = Buffer.alloc(Number(before.size) + 1);
    const count = fs.readSync(fd, bytes);
    requireThat(count === bytes.length - 1 &&
      version(fs.fstatSync(fd, { bigint: true })) === version(before) &&
      version(stat(path)) === version(before), 'File changed while reading.');
    return { bytes: bytes.subarray(0, count), stamp: version(before) };
  } finally {
    fs.closeSync(fd);
  }
}

function snapshot() {
  requireThat(!stat('STOP'), 'STOP is present.');
  const config = read('review.json', 1024);
  // A deliberately narrow JSON grammar excludes duplicate keys and escaped paths.
  const json = config.bytes.toString('latin1');
  const shape = /^\s*\{\s*"draft"\s*:\s*"[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.txt"\s*,\s*"stop"\s*:\s*(?:true|false)\s*\}\s*$/;
  requireThat(shape.test(json) && !/[^\x20-\x7e\n]/.test(json),
    'Expected draft and stop in review.json. Check the filename and format.');
  const { draft, stop } = JSON.parse(json);
  requireThat(!stop, 'Review stopped by configuration.');
  const source = read(draft, 16384);
  const text = source.bytes.toString('latin1');
  requireThat(!/[^\x20-\x7e\n]/.test(text) && text.trim(), 'Expected visible ASCII text and LF only.');
  const digest = hash(source.bytes);
  const receipt = Buffer.from(JSON.stringify({
    decision: 'accepted',
    sha256: digest,
    reviewSha256: hash(config.bytes),
    inputVersion: hash(config.stamp + '\n' + source.stamp),
  }) + '\n');
  return { draft, text, digest, bytes: source.bytes, config: config.bytes, receipt };
}

function unchanged(first, revision) {
  const next = snapshot();
  requireThat(first.bytes.equals(next.bytes) && first.config.equals(next.config) &&
    first.receipt.equals(next.receipt) && workspace() === revision,
    'Inputs or directory changed. Start over.');
}

function directory(path, id) {
  const s = stat(path);
  requireThat(s?.isDirectory() && s.uid === BigInt(process.getuid()) &&
    !(s.mode & 0o077n) && (!id || id === identity(s)), 'Unsafe approval directory.');
  return identity(s);
}

function inspect(path, id) {
  directory(path, id);
  const entries = fs.readdirSync(path).sort();
  requireThat(entries.length === names.length && names.every((n, i) => n === entries[i]),
    'Unexpected approval contents.');
  for (const name of names) {
    const s = stat(path + '/' + name);
    regular(s);
    requireThat(s.uid === BigInt(process.getuid()) && !(s.mode & 0o077n),
      'Unsafe output permissions.');
  }
}

function checkPair(path, id, first) {
  inspect(path, id);
  requireThat(read(path + '/draft.txt', 16384).bytes.equals(first.bytes) &&
    read(path + '/receipt.json', 1024).bytes.equals(first.receipt),
    'Approval does not match the inputs.');
  directory(path, id);
}

// Only remove the two reserved files. Never follow links or delete recursively.
function discard(path, id) {
  directory(path, id);
  for (const name of ['receipt.json', 'draft.txt']) {
    const file = path + '/' + name;
    const s = stat(file);
    if (s) {
      regular(s);
      fs.unlinkSync(file);
    }
  }
  fs.rmdirSync(path);
}

export function verify() {
  const revision = workspace();
  requireThat(!stat(pending), 'Review in progress or interrupted.');
  const first = snapshot();
  checkPair(published, directory(published), first);
  unchanged(first, revision);
  requireThat(!stat(pending), 'Review in progress or interrupted.');
  return first.digest;
}

function display(first, challenge) {
  const lines = first.text.match(/[^\n]*\n|[^\n]+$/g).map(line => '| ' + JSON.stringify(line));
  return [
    'Review ' + first.draft + ' (' + first.bytes.length + ' bytes)',
    'Each quoted line is JSON. A trailing \\n marks a line break.',
    ...lines,
    'SHA-256 ' + first.digest,
    'Type ' + challenge + ' to approve these bytes, or REJECT to decline.',
    '> ',
  ].join('\n');
}

export async function review(decide, announce) {
  workspace();
  requireThat(!stat(pending), 'Review in progress or interrupted.');
  fs.mkdirSync(pending, { mode: 0o700 });
  const id = directory(pending);
  let location = pending;
  // Keep the lock if the previous pair cannot be retired safely.
  if (stat(published)) {
    const old = directory(published);
    inspect(published, old);
    discard(published, old);
  }
  try {
    const revision = workspace();
    const first = snapshot();
    const challenge = 'ACCEPT ' + first.digest.slice(0, 12) + ' ' + randomBytes(3).toString('hex');
    const answer = await decide(display(first, challenge));
    if (answer === 'REJECT') throw new Error('Rejected.');
    requireThat(answer === challenge, 'Cancelled or incorrect confirmation.');
    unchanged(first, revision);
    directory(pending, id);
    fs.writeFileSync(pending + '/draft.txt', first.bytes, { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(pending + '/receipt.json', first.receipt, { flag: 'wx', mode: 0o600 });
    checkPair(pending, id, first);
    requireThat(!stat(published), 'Output appeared during review.');
    unchanged(first, revision);
    fs.renameSync(pending, published);
    location = published;
    requireThat(verify() === first.digest, 'Post-write check failed.');
    announce('Approved. Verify before use with node review.mjs verify review.json\n');
  } catch (error) {
    discard(location, id);
    throw error;
  }
}
