// Minimal typing for the Workers nodejs_compat AsyncLocalStorage (the app
// doesn't pull in all of @types/node).
declare module 'node:async_hooks' {
  export class AsyncLocalStorage<T> {
    getStore(): T | undefined;
    run<R>(store: T, callback: () => R): R;
  }
}
