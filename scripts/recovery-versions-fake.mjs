// A versions object store for the recovery storage fakes: its requests run in
// turn and its transaction completes after the last one.
export function versionsStore(transaction, versions) {
  let pending = 0;
  const request = run => {
    const handle = {}; pending++;
    setTimeout(() => { handle.result = run(); handle.onsuccess?.(); if (--pending === 0) setTimeout(() => transaction.oncomplete?.(), 0); }, 0);
    return handle;
  };
  return { get: key => request(() => versions.get(key)), getAllKeys: () => request(() => [...versions.keys()]),
    put: (value, key) => request(() => { versions.set(key, value); }), delete: key => request(() => { versions.delete(key); }) };
}
