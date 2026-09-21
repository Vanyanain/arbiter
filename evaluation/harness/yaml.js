'use strict';

// A parser for the fixed YAML subset that scoring.yml and
// acceptance-criteria.yml are written in. The project is stdlib-only by
// design, so rather than pull in a YAML dependency these two files keep to one
// rigid layout and anything outside it is a hard error:
//
//   key: value                 <- indent 0, a top-level scalar
//   key:                       <- indent 0, opens a list of maps
//     - field: value           <- indent 2, starts an item
//       field: value           <- indent 4, a field of that item
//       field:                 <- indent 4, opens a list of scalars
//         - value              <- indent 6, an entry in that list
//
// A value runs to the end of the line, so a sentence may contain a colon. A
// line whose first non-space character is # is a comment.

function parseSimpleYaml(text, where) {
  const top = {};
  let list = null;
  let item = null;
  let sublist = null;

  const fail = (lineNumber, message) => {
    throw new Error(where + ':' + lineNumber + ': ' + message);
  };

  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].replace(/\s+$/, '');
    if (raw.trim() === '' || raw.trimStart().startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    const body = raw.trim();
    const lineNumber = i + 1;

    if (indent === 0) {
      const match = /^([A-Za-z_][A-Za-z0-9_-]*):(?:\s+(.*))?$/.exec(body);
      if (match === null) fail(lineNumber, 'expected a top-level key');
      list = null;
      item = null;
      sublist = null;
      if (match[2] === undefined || match[2] === '') {
        top[match[1]] = [];
        list = top[match[1]];
      } else {
        top[match[1]] = match[2];
      }
      continue;
    }

    if (indent === 2) {
      if (list === null) fail(lineNumber, 'list item outside a list block');
      const match = /^-\s+([A-Za-z_][A-Za-z0-9_-]*):(?:\s+(.*))?$/.exec(body);
      if (match === null) fail(lineNumber, 'expected "- key: value" starting an item');
      item = {};
      sublist = null;
      list.push(item);
      if (match[2] === undefined || match[2] === '') {
        item[match[1]] = [];
        sublist = item[match[1]];
      } else {
        item[match[1]] = match[2];
      }
      continue;
    }

    if (indent === 4) {
      if (item === null) fail(lineNumber, 'field outside a list item');
      const match = /^([A-Za-z_][A-Za-z0-9_-]*):(?:\s+(.*))?$/.exec(body);
      if (match === null) fail(lineNumber, 'expected "key: value"');
      if (item[match[1]] !== undefined) fail(lineNumber, 'duplicate field ' + match[1]);
      sublist = null;
      if (match[2] === undefined || match[2] === '') {
        item[match[1]] = [];
        sublist = item[match[1]];
      } else {
        item[match[1]] = match[2];
      }
      continue;
    }

    if (indent === 6) {
      if (sublist === null) fail(lineNumber, 'list entry outside a nested list');
      const match = /^-\s+(.*)$/.exec(body);
      if (match === null) fail(lineNumber, 'expected "- value"');
      sublist.push(match[1].trim());
      continue;
    }

    fail(lineNumber, 'unexpected indentation of ' + indent + ' spaces');
  }

  return top;
}

module.exports = { parseSimpleYaml };
