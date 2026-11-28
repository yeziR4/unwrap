import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Redis } from "@upstash/redis";
import { env } from "./env";
import { randomToken } from "./crypto";

/**
 * A small key-value store. Production uses Upstash Redis over REST, which works
 * from serverless functions. Local development and tests use a JSON file.
 */
export interface Store {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T, ttlSeconds?: number): Promise<void>;
  del(key: string): Promise<void>;
  /** Set only if the key is absent. Returns true when this call set it. */
  setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean>;
  /** Delete the key only if it still holds this value. */
  delIfEquals(key: string, value: string): Promise<void>;
  setAdd(key: string, member: string): Promise<void>;
  setRemove(key: string, member: string): Promise<void>;
  setMembers(key: string): Promise<string[]>;
  /** Count a hit in a fixed window and return the running total. */
  increment(key: string, ttlSeconds: number): Promise<number>;
}

type FileEntry = { v: unknown; e?: number };

class FileStore implements Store {
  private data: Record<string, FileEntry> = {};
  private loaded = false;
  constructor(private readonly path: string | null) {}

  private load() {
    if (this.loaded) return;
    this.loaded = true;
    if (this.path && existsSync(this.path)) {
      try {
        this.data = JSON.parse(readFileSync(this.path, "utf8"));
      } catch {
        this.data = {};
      }
    }
  }

  private save() {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data));
    renameSync(tmp, this.path);
  }

  private live(key: string): FileEntry | undefined {
    this.load();
    const entry = this.data[key];
    if (entry?.e && entry.e < Date.now()) {
      delete this.data[key];
      return undefined;
    }
    return entry;
  }

  async get<T>(key: string) {
    return (this.live(key)?.v as T) ?? null;
  }
  async set<T>(key: string, value: T, ttlSeconds?: number) {
    this.load();
    this.data[key] = { v: value, e: ttlSeconds ? Date.now() + ttlSeconds * 1000 : undefined };
    this.save();
  }
  async del(key: string) {
    this.load();
    delete this.data[key];
    this.save();
  }
  async setIfAbsent(key: string, value: string, ttlSeconds: number) {
    if (this.live(key)) return false;
    await this.set(key, value, ttlSeconds);
    return true;
  }
  async delIfEquals(key: string, value: string) {
    if (this.live(key)?.v === value) await this.del(key);
  }
  async setAdd(key: string, member: string) {
    const members = new Set((this.live(key)?.v as string[]) ?? []);
    members.add(member);
    await this.set(key, [...members]);
  }
  async setRemove(key: string, member: string) {
    const members = new Set((this.live(key)?.v as string[]) ?? []);
    members.delete(member);
    await this.set(key, [...members]);
  }
  async setMembers(key: string) {
    return ((this.live(key)?.v as string[]) ?? []).slice();
  }
  async increment(key: string, ttlSeconds: number) {
    const entry = this.live(key);
    const next = ((entry?.v as number) ?? 0) + 1;
    this.data[key] = { v: next, e: entry?.e ?? Date.now() + ttlSeconds * 1000 };
    this.save();
    return next;
  }
}

class UpstashStore implements Store {
  private readonly redis: Redis;
  /** Every key is namespaced, so the database can be shared with other apps without collisions. */
  private k(key: string) {
    return `unwrap:${key}`;
  }
  constructor(url: string, token: string) {
    this.redis = new Redis({ url, token });
  }
  async get<T>(key: string) {
    return ((await this.redis.get<T>(this.k(key))) ?? null) as T | null;
  }
  async set<T>(key: string, value: T, ttlSeconds?: number) {
    if (ttlSeconds) await this.redis.set(this.k(key), value, { ex: ttlSeconds });
    else await this.redis.set(this.k(key), value);
  }
  async del(key: string) {
    await this.redis.del(this.k(key));
  }
  async setIfAbsent(key: string, value: string, ttlSeconds: number) {
    return (await this.redis.set(this.k(key), value, { nx: true, ex: ttlSeconds })) === "OK";
  }
  async delIfEquals(key: string, value: string) {
    await this.redis.eval(
      'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
      [this.k(key)],
      [value],
    );
  }
  async setAdd(key: string, member: string) {
    await this.redis.sadd(this.k(key), member);
  }
  async setRemove(key: string, member: string) {
    await this.redis.srem(this.k(key), member);
  }
  async setMembers(key: string) {
    return (await this.redis.smembers(this.k(key))) as string[];
  }
  async increment(key: string, ttlSeconds: number) {
    const count = await this.redis.incr(this.k(key));
    if (count === 1) await this.redis.expire(this.k(key), ttlSeconds);
    return count;
  }
}

const globalStore = globalThis as unknown as { __unwrapStore?: Store };

export function getStore(): Store {
  if (!globalStore.__unwrapStore) {
    const upstash = env.upstash;
    if (upstash) {
      globalStore.__unwrapStore = new UpstashStore(upstash.url, upstash.token);
    } else {
      const path =
        process.env.STORE_FILE === "memory" || (process.env.VERCEL && !process.env.STORE_FILE)
          ? null
          : process.env.STORE_FILE || join(process.cwd(), ".data", "store.json");
      globalStore.__unwrapStore = new FileStore(path);
    }
  }
  return globalStore.__unwrapStore;
}

/** Test hook: start from an empty in-memory store. */
export function useMemoryStore() {
  globalStore.__unwrapStore = new FileStore(null);
}

export class BusyError extends Error {
  constructor() {
    super("busy");
  }
}

/**
 * Run a function while holding a named lock, so two requests never advance the
 * same gift at once. The lock expires on its own if the function dies.
 */
export async function withLock<T>(name: string, fn: () => Promise<T>, ttlSeconds = 90, waitMs = 0): Promise<T> {
  const store = getStore();
  const key = `lock:${name}`;
  const owner = randomToken(8);
  const deadline = Date.now() + waitMs;
  while (!(await store.setIfAbsent(key, owner, ttlSeconds))) {
    if (Date.now() >= deadline) throw new BusyError();
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  try {
    return await fn();
  } finally {
    await store.delIfEquals(key, owner);
  }
}
