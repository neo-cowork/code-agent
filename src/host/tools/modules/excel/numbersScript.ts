// The native runner passes a single JSON argument to run. Never interpolate request data here.
export const NUMBERS_SCRIPT = String.raw`
function run(argv) {
  var p = JSON.parse(argv[0]);
  ObjC.import('AppKit');
  if (!ObjC.unwrap($.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier(p.bundle))) {
    return JSON.stringify({ status: 'missing' });
  }
  var app = Application(p.bundle);
  if (!app.running()) return JSON.stringify({ status: 'stopped' });

  function name(item) { return item.name(); }
  function readCell(cell) {
    var value = cell.value();
    if (Object.prototype.toString.call(value) !== '[object Date]') return value;
    // Keep the local calendar day and the instant, even at a DST boundary.
    var offset = -value.getTimezoneOffset();
    var local = new Date(value.getTime() + offset * 60000);
    var minutes = Math.abs(offset);
    return local.toISOString().slice(0, -1) + (offset < 0 ? '-' : '+') +
      ('0' + Math.floor(minutes / 60)).slice(-2) + ':' + ('0' + minutes % 60).slice(-2);
  }
  function select(items, wanted) {
    var matches = wanted === undefined ? items : items.filter(function (item) { return name(item) === wanted; });
    return matches.length === 1 ? matches[0] : null;
  }
  function invalid(message) { return JSON.stringify({ status: 'invalid', message: message }); }
  var docs = app.documents();
  var doc = select(docs, p.document);
  if (!docs.length || (p.operation !== 'list_documents' && (!doc || (p.id && doc.id() !== p.id)))) {
    return JSON.stringify({ status: 'noDocument', names: docs.map(name) });
  }
  if (p.operation === 'list_documents') {
    return JSON.stringify({ documents: docs.map(function (d) {
      return { name: name(d), sheets: d.sheets().map(function (s) {
        return { name: name(s), tables: s.tables().map(name) };
      }) };
    }) });
  }

  var sheets = doc.sheets();
  var sheet = select(sheets, p.sheet);
  if (!sheet) return invalid('Specify one sheet from ' + JSON.stringify(sheets.map(name)));
  var tables = sheet.tables();
  var table = select(tables, p.table);
  if (!table) return invalid('Specify one table from ' + JSON.stringify(tables.map(name)));
  if (p.operation === 'resolve') {
    return JSON.stringify({ id: doc.id(), document: name(doc), sheet: name(sheet), table: name(table) });
  }

  var rows = table.rowCount(), cols = table.columnCount();
  if (p.operation === 'read' || p.operation === 'write' || p.operation === 'set_formula') {
    var box = p.box;
    if (box.bottom > rows || box.right > cols) return invalid('Range exceeds the table.');
    var data = [];
    for (var r = box.top; r <= box.bottom; r++) {
      var row = [];
      for (var c = box.left; c <= box.right; c++) {
        var cell = table.rows[r - 1].cells[c - 1];
        if (p.operation === 'read') row.push(readCell(cell));
        else cell.value = p.data[r - box.top][c - box.left];
      }
      if (p.operation === 'read') data.push(row);
    }
    if (p.operation === 'read') return JSON.stringify({ data: data });
  } else {
    var byRow = p.operation === 'insert_rows' || p.operation === 'delete_rows';
    var size = byRow ? rows : cols;
    var deleting = p.operation === 'delete_rows' || p.operation === 'delete_columns';
    if (p.index > size || (deleting && (p.index + p.count - 1 > size || p.count >= size))) {
      return invalid('Invalid row or column span.');
    }
    for (var i = 0; i < p.count; i++) {
      var anchor = p.index - 1 + (deleting ? p.count - 1 - i : 0);
      if (deleting) app.remove(byRow ? table.rows[anchor] : table.columns[anchor]);
      else if (p.operation === 'insert_rows') app.addRowBelow(table.rows[anchor]);
      else if (p.operation === 'insert_columns') app.addColumnAfter(table.columns[anchor]);
      else return invalid('Unsupported operation.');
    }
  }
  return JSON.stringify({ operation: p.operation, document: name(doc), sheet: name(sheet), table: name(table) });
}
`;
