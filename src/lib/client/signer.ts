"use client";

import { generateDeviceKey, withPublicHex, type DeviceKey } from "./signer-core";

/**
 * Keeps the device key in IndexedDB. A non-extractable CryptoKey can be stored
 * there as-is, so the private key survives reloads without ever being readable.
 */

const DB_NAME = "unwrap";
const STORE = "keys";
const KEY_ID = "device";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const request = work(tx.objectStore(STORE));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        tx.oncomplete = () => db.close();
      }),
  );
}

let cached: DeviceKey | null = null;

/** The key this device already holds, if any. */
export async function loadDeviceKey(): Promise<DeviceKey | null> {
  if (cached) return cached;
  if (typeof indexedDB === "undefined" || !globalThis.crypto?.subtle) return null;
  const pair = await run<CryptoKeyPair | undefined>("readonly", (store) => store.get(KEY_ID));
  if (!pair) return null;
  cached = await withPublicHex(pair);
  return cached;
}

/** The device key, created on first use. */
export async function getOrCreateDeviceKey(): Promise<DeviceKey> {
  const existing = await loadDeviceKey();
  if (existing) return existing;
  if (!globalThis.crypto?.subtle || typeof indexedDB === "undefined") {
    throw new Error("This browser cannot create a secure wallet key. Try a current version of Chrome, Safari or Firefox.");
  }
  const key = await generateDeviceKey();
  await run("readwrite", (store) => store.put({ privateKey: key.privateKey, publicKey: key.publicKey }, KEY_ID));
  // Ask the browser not to evict this origin's storage under pressure.
  await navigator.storage?.persist?.().catch(() => false);
  cached = key;
  return key;
}
