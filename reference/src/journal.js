'use strict';

const fs = require('fs');
const crypto = require('crypto');

// Crash-safe grading journal (§8).
//
// Every record is appended and fsync'd before the test that produced it counts
// as complete, so a result lost to SIGKILL is treated as never having happened.
// Each line is `<byteLength>:<sha256[0..12]>:<json>` and is accepted on reload
// only if both the length and the digest check out, which makes a torn trailing
// write impossible to mistake for a completed test.

function frame(record) {
  const json = JSON.stringify(record);
  const digest = crypto.createHash('sha256').update(json).digest('hex').slice(0, 12);
  return Buffer.byteLength(json, 'utf8') + ':' + digest + ':' + json + '\n';
}

function unframe(line) {
  const first = line.indexOf(':');
  if (first < 0) return null;
  const second = line.indexOf(':', first + 1);
  if (second < 0) return null;
  const length = Number(line.slice(0, first));
  const digest = line.slice(first + 1, second);
  const json = line.slice(second + 1);
  if (!Number.isInteger(length) || Buffer.byteLength(json, 'utf8') !== length) return null;
  if (crypto.createHash('sha256').update(json).digest('hex').slice(0, 12) !== digest) return null;
  try {
    return JSON.parse(json);
  } catch (err) {
    return null;
  }
}

class Journal {
  constructor(file, fingerprint) {
    this.file = file;
    this.fingerprint = fingerprint;
    this.compileStatus = null;
    this.tests = new Map();
    this.fd = null;
  }

  /**
   * Open the journal for a bundle whose current content has `fingerprint`.
   * A journal written against different bundle content is discarded whole (§8).
   */
  static open(dir, file, fingerprint) {
    const journal = new Journal(file, fingerprint);
    let raw = null;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (err) {
      raw = null;
    }

    let usable = false;
    if (raw !== null) {
      const records = [];
      for (const line of raw.split('\n')) {
        if (line === '') continue;
        const record = unframe(line);
        if (record === null) break; // torn tail: everything after it is untrusted
        records.push(record);
      }
      if (records.length > 0 && records[0].k === 'head' && records[0].fingerprint === fingerprint) {
        usable = true;
        for (const record of records.slice(1)) {
          if (record.k === 'compile') journal.compileStatus = record.status;
          else if (record.k === 'test') journal.tests.set(record.id, record.result);
        }
      }
    }

    fs.mkdirSync(dir, { recursive: true });
    if (!usable) {
      try {
        fs.rmSync(file, { force: true });
      } catch (err) { /* ignore */ }
      journal.compileStatus = null;
      journal.tests.clear();
    }

    journal.fd = fs.openSync(file, 'a');
    if (!usable) {
      journal.append({ k: 'head', fingerprint });
      // Make the new journal file itself durable, not just its bytes.
      try {
        const dirFd = fs.openSync(dir, 'r');
        try {
          fs.fsyncSync(dirFd);
        } finally {
          fs.closeSync(dirFd);
        }
      } catch (err) { /* directory fsync is best effort on some platforms */ }
    }
    return journal;
  }

  append(record) {
    const buf = Buffer.from(frame(record), 'utf8');
    let written = 0;
    while (written < buf.length) {
      written += fs.writeSync(this.fd, buf, written, buf.length - written);
    }
    fs.fsyncSync(this.fd);
  }

  recordCompile(status) {
    this.compileStatus = status;
    this.append({ k: 'compile', status });
  }

  recordTest(id, result) {
    this.tests.set(id, result);
    this.append({ k: 'test', id, result });
  }

  completed(id) {
    return this.tests.has(id);
  }

  resultFor(id) {
    return this.tests.get(id);
  }

  close() {
    if (this.fd !== null) {
      fs.closeSync(this.fd);
      this.fd = null;
    }
  }

  /** A grade that completes leaves no journal behind (§8). */
  destroy() {
    this.close();
    try {
      fs.rmSync(this.file, { force: true });
    } catch (err) { /* ignore */ }
  }
}

module.exports = { Journal };
