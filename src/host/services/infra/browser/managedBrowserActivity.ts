// Transient work can own a browser before a Surface binding pins its lease.
// Count overlapping/nested operations so one completion cannot unprotect another.
const activeOperations = new WeakMap<object, number>();

export function hasManagedBrowserActivity(browser: object): boolean {
  return activeOperations.has(browser);
}

export function beginManagedBrowserActivity(browser: object): () => void {
  activeOperations.set(browser, (activeOperations.get(browser) ?? 0) + 1);
  return () => {
    const remaining = (activeOperations.get(browser) ?? 1) - 1;
    if (remaining > 0) activeOperations.set(browser, remaining);
    else activeOperations.delete(browser);
  };
}

export async function withManagedBrowserActivity<T>(browser: object, operation: () => Promise<T>): Promise<T> {
  const end = beginManagedBrowserActivity(browser);
  try {
    return await operation();
  } finally {
    end();
  }
}
