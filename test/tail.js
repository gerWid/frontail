'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const tail = require('../lib/tail');

const SPAWN_DELAY = 10;

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frontail-test-'));
let tempCounter = 0;

/**
 * Create an empty temp file and hand its path and write descriptor to `cb`.
 */
function openTemp(cb) {
  tempCounter += 1;
  const file = path.join(tempDir, `log${tempCounter}`);
  const fd = fs.openSync(file, 'w');
  setImmediate(cb, null, { path: file, fd });
}

function writeLines(fd, count) {
  for (let i = 0; i < count; i += 1) {
    fs.writeSync(
      fd,
      `line${i}
`
    );
  }
  fs.closeSync(fd);
}

describe('tail', () => {
  after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('calls event line if new line appear in file', (done) => {
    openTemp((err, info) => {
      tail(info.path).on('line', (line) => {
        line.should.equal('line0');
        done();
      });

      setTimeout(writeLines, SPAWN_DELAY, info.fd, 1);
    });
  });

  it('buffers lines on start', (done) => {
    openTemp((err, info) => {
      writeLines(info.fd, 20);

      const tailer = tail(info.path, {
        buffer: 2,
      });
      setTimeout(() => {
        tailer.getBuffer().should.be.eql(['line18', 'line19']);
        done();
      }, SPAWN_DELAY);
    });
  });

  it('buffers no lines on start by default', (done) => {
    openTemp((err, info) => {
      writeLines(info.fd, 3);

      const tailer = tail(info.path);
      setTimeout(() => {
        tailer.getBuffer().should.be.empty;
        done();
      }, SPAWN_DELAY);
    });
  });

  it('reads the last lines of a file once', (done) => {
    openTemp((err, info) => {
      writeLines(info.fd, 20);

      tail.readLast(info.path, 3).then((lines) => {
        lines.should.be.eql(['line17', 'line18', 'line19']);
        done();
      });
    });
  });

  it('reads nothing from a missing file', (done) => {
    tail.readLast('/nonexistent/frontail-test.log', 3).then((lines) => {
      lines.should.be.eql([]);
      done();
    });
  });
});
