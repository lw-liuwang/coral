import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const systemRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const skip = process.platform === 'win32' ? 'The pre-install script requires POSIX sh.'
  : process.getuid?.() === 0 ? 'Run this check as an unprivileged user.' : false;

test('generated pre-install account states reject foreign ownership without account writes', { skip }, async () => {
  const script = join(systemRoot, 'packaging/linux/preinst');
  const original = await readFile(script);
  const workspaceTmp = resolve(systemRoot, '..', '..', 'tmp');
  await mkdir(workspaceTmp, { recursive: true });
  const root = await mkdtemp(join(workspaceTmp, 'coral-preinst-properties-'));
  const bin = join(root, 'bin');
  let complete = false;
  try {
    await mkdir(bin);
    await writeFile(join(bin, 'getent'), `#!/bin/sh
printf 'getent %s\\n' "$*" >> "$CORAL_ACCOUNT_LOG"
case "$*" in
  'passwd coral')
    [ "$CORAL_ACCOUNT_EXISTS" = yes ] || exit 2
    printf '%s\\n' "$CORAL_PASSWD_ENTRY" ;;
  'group coral')
    [ "$CORAL_GROUP_EXISTS" = yes ] || exit 2
    printf '%s\\n' 'coral:x:321:' ;;
  *) printf 'UNEXPECTED getent %s\\n' "$*" >> "$CORAL_ACCOUNT_LOG"; exit 97 ;;
esac
`, { mode: 0o700 });
    await writeFile(join(bin, 'id'), `#!/bin/sh
printf 'id %s\\n' "$*" >> "$CORAL_ACCOUNT_LOG"
if [ "$*" != '-gn coral' ]; then
  printf 'UNEXPECTED id %s\\n' "$*" >> "$CORAL_ACCOUNT_LOG"
  exit 97
fi
printf '%s\\n' "$CORAL_PRIMARY_GROUP"
`, { mode: 0o700 });
    for (const command of ['useradd', 'adduser', 'groupadd', 'addgroup', 'usermod', 'groupmod',
      'userdel', 'deluser', 'groupdel', 'delgroup', 'gpasswd', 'chpasswd', 'passwd', 'newusers',
      'vipw', 'vigr', 'pwconv', 'grpconv', 'sudo', 'su', 'doas', 'chown', 'chmod', 'setfacl']) {
      await writeFile(join(bin, command), `#!/bin/sh
printf 'UNEXPECTED %s %s\\n' "\${0##*/}" "$*" >> "$CORAL_ACCOUNT_LOG"
exit 97
`, { mode: 0o700 });
    }
    const cases = [
      { name: 'absent account and group', exists: false, groupExists: false, uid: '1001', home: '/var/lib/coral', group: 'coral', shell: '/usr/sbin/nologin', accept: true },
      { name: 'foreign group only', exists: false, groupExists: true, uid: '1001', home: '/var/lib/coral', group: 'coral', shell: '/usr/sbin/nologin', accept: false },
      { name: 'root account', exists: true, groupExists: true, uid: '0', home: '/var/lib/coral', group: 'coral', shell: '/usr/sbin/nologin', accept: false },
      { name: 'foreign home', exists: true, groupExists: true, uid: '1001', home: '/home/another-app', group: 'coral', shell: '/usr/sbin/nologin', accept: false },
      { name: 'foreign primary group', exists: true, groupExists: true, uid: '1001', home: '/var/lib/coral', group: 'another-app', shell: '/usr/sbin/nologin', accept: false },
      { name: 'interactive shell', exists: true, groupExists: true, uid: '1001', home: '/var/lib/coral', group: 'coral', shell: '/bin/sh', accept: false },
      { name: 'empty shell', exists: true, groupExists: true, uid: '1001', home: '/var/lib/coral', group: 'coral', shell: '', accept: false },
    ];
    for (const uid of ['1', '999', '1000', '65534']) {
      for (const shell of ['/usr/sbin/nologin', '/sbin/nologin', '/bin/false']) {
        cases.push({ name: `service account ${uid} ${shell}`, exists: true, groupExists: true,
          uid, home: '/var/lib/coral', group: 'coral', shell, accept: true });
      }
    }
    for (const [index, item] of cases.entries()) {
      const log = join(root, `${index}.commands.log`);
      await writeFile(log, '');
      const result = spawnSync('/bin/sh', [script], {
        cwd: root, encoding: 'utf8', timeout: 5000,
        env: { PATH: bin, LC_ALL: 'C', CORAL_ACCOUNT_LOG: log,
          CORAL_ACCOUNT_EXISTS: item.exists ? 'yes' : 'no', CORAL_GROUP_EXISTS: item.groupExists ? 'yes' : 'no',
          CORAL_PASSWD_ENTRY: `coral:x:${item.uid}:321:Coral service 中文 😀:${item.home}:${item.shell}`,
          CORAL_PRIMARY_GROUP: item.group },
      });
      const commands = await readFile(log, 'utf8');
      await writeFile(join(root, `${index}.result.json`), JSON.stringify({ input: item, status: result.status,
        signal: result.signal, error: result.error?.message, stdout: result.stdout, stderr: result.stderr, commands }, null, 2));
      assert.equal(result.error, undefined, item.name);
      assert.equal(result.signal, null, item.name);
      assert.doesNotMatch(commands, /^UNEXPECTED /m, item.name);
      assert.doesNotMatch(result.stderr, /not found|Permission denied/, item.name);
      assert.equal(result.stdout, '', item.name);
      assert.equal(result.status, item.accept ? 0 : 1, item.name);
      if (item.accept) assert.equal(result.stderr, '', item.name);
      else assert.match(result.stderr, /existing coral (?:account|group)|interactive user/, item.name);
    }
    assert.deepEqual(await readFile(script), original);
    complete = true;
  } finally {
    if (complete) await rm(root, { recursive: true, force: true });
    else process.stderr.write(`Account check fixture retained: ${root}\n`);
  }
});
