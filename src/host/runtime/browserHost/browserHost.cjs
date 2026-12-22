// Source entry for tsx evaluations. Packaged callers get the bundled child under
// this same name. Register TypeScript only in this isolated Node process.
require('tsx/cjs');
require('./child.ts');
