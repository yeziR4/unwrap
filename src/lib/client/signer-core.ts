/**
 * The recipient's signer key, in WebCrypto. The private key is created
 * non-extractable: the browser will sign with it but will never hand it to
 * JavaScript, to this app's server, or to True Markets.
 *
 * These functions only use `crypto.subtle`, so the same code runs in the browser
 * and in the Node test suite.
 */

export type DeviceKey = { privateKey: CryptoKey; publicKey: CryptoKey; publicKeyHex: string };

const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const;

const toHex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

function base64url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Compress an uncompressed P-256 point (0x04 || x || y) to 33 bytes: the form Gateway registers. */
export function compressPublicKey(raw: Uint8Array): string {
  if (raw.length !== 65 || raw[0] !== 4) throw new Error("unexpected public key encoding");
  const x = raw.slice(1, 33);
  const yIsOdd = (raw[64] & 1) === 1;
  return (yIsOdd ? "03" : "02") + toHex(x);
}

/** WebCrypto signs as r || s (64 bytes). True Markets and Turnkey expect ASN.1 DER. */
export function p1363ToDer(signature: Uint8Array): Uint8Array {
  const encodeInt = (value: Uint8Array) => {
    let start = 0;
    while (start < value.length - 1 && value[start] === 0) start++;
    let body = value.slice(start);
    if (body[0] & 0x80) body = Uint8Array.from([0, ...body]);
    return Uint8Array.from([0x02, body.length, ...body]);
  };
  const r = encodeInt(signature.slice(0, 32));
  const s = encodeInt(signature.slice(32, 64));
  return Uint8Array.from([0x30, r.length + s.length, ...r, ...s]);
}

export async function generateDeviceKey(): Promise<DeviceKey> {
  const pair = await crypto.subtle.generateKey(ALGORITHM, false, ["sign", "verify"]);
  return withPublicHex(pair);
}

export async function withPublicHex(pair: CryptoKeyPair): Promise<DeviceKey> {
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { privateKey: pair.privateKey, publicKey: pair.publicKey, publicKeyHex: compressPublicKey(raw) };
}

/** ECDSA P-256 / SHA-256 over the UTF-8 bytes of the message, DER-encoded, as hex. */
export async function signDerHex(key: DeviceKey, message: string): Promise<string> {
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, new TextEncoder().encode(message));
  return toHex(p1363ToDer(new Uint8Array(signature)));
}

/**
 * Stamp one unsigned payload exactly as it arrived. The payload is never parsed
 * or re-serialized: its bytes are what True Markets and Turnkey verify.
 */
export async function stampPayload(key: DeviceKey, payload: string): Promise<string> {
  const signature = await signDerHex(key, payload);
  return base64url(JSON.stringify({ publicKey: key.publicKeyHex, signature, scheme: "SIGNATURE_SCHEME_TK_API_P256" }));
}
