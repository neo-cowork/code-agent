// Source entry for tsx evaluations. Packaged callers get the bundled child under
// this same name. Register TypeScript only in this isolated Node process.
// A rejected import exits the child, which the client reports as host-crashed.
import('tsx').then(() => import('./child.ts'));
