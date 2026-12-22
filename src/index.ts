/** @redirect to=settleAsync */
export function settle<T>(value: T | Promise<T>): T {
  return value as T;
}

export async function settleAsync<T>(value: T | Promise<T>): Promise<T> {
  return await value;
}

function later(): Promise<number> {
  return new Promise((resolve) => setTimeout(() => resolve(7), 5));
}

/** @server */
export function probe(): number {
  const n = settle(later());

  return n + 1;
}
