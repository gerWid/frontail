'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const logDir = require('../lib/log_dir');

describe('logDir', () => {
  const tempDirs = [];
  const mkTempDir = (prefix) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
    tempDirs.push(dir);
    return dir;
  };

  after(() => {
    tempDirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
  });

  describe('discover', () => {
    it('finds regular files and skips rotated, compressed and binary logs', () => {
      const dir = mkTempDir('frontail-logdir');
      [
        'foo.log',
        'messages',
        'bar.log.1',
        'baz.gz',
        'wtmp',
        'wtmp.db',
        'old.log.old',
      ].forEach((name) => fs.writeFileSync(path.join(dir, name), ''));
      fs.mkdirSync(path.join(dir, 'subdir'));

      const result = logDir.discover(dir);

      (result.error === null).should.be.true;
      result.files.should.be.eql([
        path.join(dir, 'foo.log'),
        path.join(dir, 'messages'),
      ]);
    });

    it('follows symlinks to regular files and skips broken ones', () => {
      const dir = mkTempDir('frontail-logdir-links');
      fs.mkdirSync(path.join(dir, 'targets'));
      fs.writeFileSync(path.join(dir, 'targets', 'unifi.orig'), 'x');
      fs.symlinkSync(
        path.join(dir, 'targets', 'unifi.orig'),
        path.join(dir, 'unifi.log')
      );
      fs.symlinkSync(
        path.join(dir, 'targets', 'gone.orig'),
        path.join(dir, 'broken.log')
      );

      const result = logDir.discover(dir);

      result.files.should.be.eql([path.join(dir, 'unifi.log')]);
    });

    it('reports an error for a missing directory', () => {
      const result = logDir.discover('/does/not/exist');

      result.files.should.be.eql([]);
      result.error.should.be.ok;
    });
  });

  describe('pickDefault', () => {
    it('prefers the first explicitly passed file', () => {
      logDir
        .pickDefault(['/log/dpkg.log'], ['/log/a.log', '/log/dpkg.log'])
        .should.be.equal('/log/dpkg.log');
    });

    it('falls back to a file named messages', () => {
      logDir
        .pickDefault([], ['/log/a.log', '/log/messages'])
        .should.be.equal('/log/messages');
    });

    it('falls back to the first file found', () => {
      logDir
        .pickDefault([], ['/log/a.log', '/log/b.log'])
        .should.be.equal('/log/a.log');
    });

    it('returns null when there are no files', () => {
      (logDir.pickDefault([], []) === null).should.be.true;
    });
  });
});
