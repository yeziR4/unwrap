import {
  ECDH,
  createECDH,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  randomBytes,
  sign,
  timingSafeEqual,
  verify,
  type KeyObject,
} from "node:crypto";

const P256_ORDER = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");

export type SignerKey = {
  /** Compressed P-256 public key, 66 hex characters. This is `signer_public_key`. */
  publicKey: string;
  key: KeyObject;
};

function keyFromScalar(scalarHex: string): SignerKey {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(scalarHex, "hex"));
  const point = ecdh.getPublicKey();
  const key = createPrivateKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      d: Buffer.from(scalarHex, "hex").toString("base64url"),
      x: point.subarray(1, 33).toString("base64url"),
      y: point.subarray(33).toString("base64url"),
    },
  });
  return { publicKey: ecdh.getPublicKey("hex", "compressed"), key };
}

/**
 * Every gift wallet has its own signer key, derived from one secret seed and the
 * gift id. Nothing per-gift is stored, so a leaked database holds no signing keys.
 */
export function deriveSignerKey(seed: string, context: string): SignerKey {
  const material = Buffer.from(
    hkdfSync("sha256", Buffer.from(seed, "utf8"), Buffer.from("unwrap-signer-v1"), Buffer.from(context), 48),
  );
  const scalar = (BigInt("0x" + material.toString("hex")) % (P256_ORDER - 1n)) + 1n;
  return keyFromScalar(scalar.toString(16).padStart(64, "0"));
}

/**
 * Stamp one unsigned payload exactly as True Markets returned it. The stamp is
 * base64url(JSON{publicKey, signature(DER hex), scheme}).
 */
export function stamp(signer: SignerKey, payload: string): string {
  const signature = sign("sha256", Buffer.from(payload), signer.key).toString("hex");
  return Buffer.from(
    JSON.stringify({ publicKey: signer.publicKey, signature, scheme: "SIGNATURE_SCHEME_TK_API_P256" }),
  ).toString("base64url");
}

/** Turn a compressed P-256 public key (66 hex chars) into a verifying key. */
export function publicKeyFromCompressed(hex: string): KeyObject {
  if (!/^0[23][0-9a-f]{64}$/i.test(hex)) throw new Error("not a compressed P-256 public key");
  const uncompressed = Buffer.from(ECDH.convertKey(Buffer.from(hex, "hex"), "prime256v1", undefined, undefined, "uncompressed") as Buffer);
  return createPublicKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      x: uncompressed.subarray(1, 33).toString("base64url"),
      y: uncompressed.subarray(33).toString("base64url"),
    },
  });
}

/** Verify a DER signature (hex) made by a compressed P-256 key over a message. */
export function verifySignature(publicKeyHex: string, message: string, signatureDerHex: string): boolean {
  try {
    return verify(
      "sha256",
      Buffer.from(message),
      publicKeyFromCompressed(publicKeyHex),
      Buffer.from(signatureDerHex, "hex"),
    );
  } catch {
    return false;
  }
}

/** Check a stamp: right key, right scheme, valid signature over the payload. */
export function verifyStamp(stampValue: string, payload: string, expectedPublicKey?: string): boolean {
  try {
    const parsed = JSON.parse(Buffer.from(stampValue, "base64url").toString("utf8")) as {
      publicKey: string;
      signature: string;
      scheme: string;
    };
    if (parsed.scheme !== "SIGNATURE_SCHEME_TK_API_P256") return false;
    if (expectedPublicKey && parsed.publicKey.toLowerCase() !== expectedPublicKey.toLowerCase()) return false;
    return verifySignature(parsed.publicKey, payload, parsed.signature);
  } catch {
    return false;
  }
}

/** A URL-safe secret. 20 bytes is 160 bits of entropy. */
export function randomToken(bytes = 20): string {
  return randomBytes(bytes).toString("base64url");
}

/** Lowercase id safe for a Gateway external_ref_id. */
export function randomId(length = 12): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

/** Only hashes of link secrets and session tokens are stored. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function hmac(secret: string, message: string): string {
  return createHmac("sha256", secret).update(message).digest("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
