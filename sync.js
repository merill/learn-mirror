#!/usr/bin/env node

// Runs learn-mirror over local checkouts of mirror repositories and pushes
// what changed — the desktop counterpart of the GitHub action.
//
// Learn rations cloud addresses far more tightly than a home connection, so a
// machine at home can refresh every mirror in minutes where a GitHub runner may
// be held to a slice of one. The two share each mirror's state file through
// git, so either can run whenever it is able to and the other picks up after it.
//
// Usage:
//   node sync.js <mirror checkout>... [learn-mirror options]
//
// Schedule it with launchd, cron or Task Scheduler. Each checkout must already
// be cloned with push access.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const MIRROR = path.join(__dirname, 'learn-mirror.js');

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

function syncMirror(dir, mirrorArgs) {
  console.log(`\n🔁 ${dir}`);
  if (!fs.existsSync(path.join(dir, 'learn-mirror.config.json'))) {
    throw new Error(`${dir} has no learn-mirror.config.json`);
  }
  if (git(dir, 'status', '--porcelain')) throw new Error(`${dir} has uncommitted changes; not syncing over them`);
  git(dir, 'pull', '--rebase', '-q');

  const messageFile = path.join(os.tmpdir(), `mirror-learn-${process.pid}-${path.basename(dir)}.txt`);
  const run = spawnSync(process.execPath, [MIRROR, `--message-file=${messageFile}`, ...mirrorArgs], { cwd: dir, stdio: 'inherit' });
  if (run.status !== 0) throw new Error(`learn-mirror failed in ${dir}`);

  if (!git(dir, 'status', '--porcelain')) {
    console.log('Nothing changed on Learn.');
    return;
  }
  git(dir, 'add', '-A');
  const message = fs.existsSync(messageFile) ? fs.readFileSync(messageFile, 'utf8') : '';
  if (message.startsWith('Mirror Learn:') && !message.startsWith('Mirror Learn: metadata only')) {
    git(dir, 'commit', '-q', '-F', messageFile);
  } else {
    git(dir, 'commit', '-q', '-m', 'Refresh Learn mirror state');
  }
  fs.rmSync(messageFile, { force: true });

  // The mirror workflow may have pushed while this ran.
  for (let attempt = 1; ; attempt++) {
    try {
      git(dir, 'push', '-q');
      break;
    } catch (error) {
      if (attempt >= 3) throw error;
      git(dir, 'pull', '--rebase', '-q');
    }
  }
  console.log(`⬆️  pushed ${git(dir, 'log', '-1', '--format=%h %s')}`);
}

function main() {
  const argv = process.argv.slice(2);
  const dirs = argv.filter(arg => !arg.startsWith('--')).map(dir => path.resolve(dir));
  const mirrorArgs = argv.filter(arg => arg.startsWith('--'));
  if (dirs.length === 0) {
    console.error('Usage: node sync.js <mirror checkout>... [learn-mirror options]');
    process.exit(2);
  }
  let failed = 0;
  for (const dir of dirs) {
    try {
      syncMirror(dir, mirrorArgs);
    } catch (error) {
      failed++;
      console.error(`❌ ${error.message}`);
    }
  }
  process.exit(failed ? 1 : 0);
}

if (require.main === module) main();
