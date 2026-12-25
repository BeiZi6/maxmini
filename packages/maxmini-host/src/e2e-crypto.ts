/**
 * __maxmini_e2e__ Mutual-Authenticated E2E Key Agreement & AEAD Framing.
 */

import crypto from "node:crypto";
import {
  MAXMINI_E2E_MARKER,
  MAXMINI_STEWARD_NAME,
  type E2EEncryptedEnvelope,
  type E2EInitiatorHi,
  type E2EInitiatorOk,
  type E2EResponderHi,
} from "../../../protocol/types.js";

const KDF_INFO_PREFIX = Buffer.from("maxmini-e2e-v1", "utf8");

export function generatePairingSecretB64Url(): string {
  return crypto.randomBytes(32).toString("base64url");
}

function buildTranscript(deviceId: string, epkI: string, nI: string, epkR: string, nR: string): Buffer {
  return Buffer.from(`${deviceId}|${epkI}|${nI}|${epkR}|${nR}`, "utf8");
}

function deriveSessionKeys(dhSecret: Buffer, pairingSecretB64Url: string, transcript: Buffer): {
  kI2R: Buffer;
  kR2I: Buffer;
  kConfirm: Buffer;
} {
  const salt = Buffer.from(pairingSecretB64Url, "base64url");
  const info = Buffer.concat([KDF_INFO_PREFIX, transcript]);
  const derived = Buffer.from(crypto.hkdfSync("sha256", dhSecret, salt, info, 96));
  return {
    kI2R: derived.subarray(0, 32),
    kR2I: derived.subarray(32, 64),
    kConfirm: derived.subarray(64, 96),
  };
}

function computeConfirmMac(kConfirm: Buffer, roleLabel: "initiator" | "responder", transcript: Buffer): string {
  return crypto
    .createHmac("sha256", kConfirm)
    .update(roleLabel)
    .update(transcript)
    .digest("base64url");
}

function constantTimeEqualB64(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function nonceBuffer(directionByte: number, counter: number): Buffer {
  const iv = Buffer.alloc(12, 0);
  iv.writeUInt32BE(directionByte, 0);
  iv.writeBigUInt64BE(BigInt(counter), 4);
  return iv;
}

export class MaxminiE2EChannel {
  private readonly sendKey: Buffer;
  private readonly recvKey: Buffer;
  private readonly sendDir: number;
  private readonly recvDir: number;
  private sendCounter = 0;
  private lastRecvCounter = 0;

  constructor(role: "initiator" | "responder", kI2R: Buffer, kR2I: Buffer) {
    if (role === "initiator") {
      this.sendKey = kI2R;
      this.recvKey = kR2I;
      this.sendDir = 1;
      this.recvDir = 2;
    } else {
      this.sendKey = kR2I;
      this.recvKey = kI2R;
      this.sendDir = 2;
      this.recvDir = 1;
    }
  }

  encrypt(plaintext: string | Buffer): E2EEncryptedEnvelope {
    this.sendCounter += 1;
    const iv = nonceBuffer(this.sendDir, this.sendCounter);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.sendKey, iv);
    const buf = typeof plaintext === "string" ? Buffer.from(plaintext, "utf8") : plaintext;
    const ct = Buffer.concat([cipher.update(buf), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      marker: MAXMINI_E2E_MARKER,
      type: "data",
      nonce: this.sendCounter,
      ct: ct.toString("base64url"),
      tag: tag.toString("base64url"),
    };
  }

  decrypt(envelope: E2EEncryptedEnvelope): Buffer {
    if (envelope.marker !== MAXMINI_E2E_MARKER || envelope.type !== "data") {
      throw new Error("Invalid __maxmini_e2e__ data envelope");
    }
    if (!Number.isSafeInteger(envelope.nonce) || envelope.nonce <= this.lastRecvCounter) {
      throw new Error(`Replay or out-of-order nonce rejected: got ${envelope.nonce}, last ${this.lastRecvCounter}`);
    }
    const iv = nonceBuffer(this.recvDir, envelope.nonce);
    const decipher = crypto.createDecipheriv("aes-256-gcm", this.recvKey, iv);
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64url"));
    const pt = Buffer.concat([decipher.update(Buffer.from(envelope.ct, "base64url")), decipher.final()]);
    this.lastRecvCounter = envelope.nonce;
    return pt;
  }
}

export class MaxminiE2EHostHandshake {
  private readonly pairingSecretB64Url: string;
  private readonly hostName: string;
  private pendingKeys: { kI2R: Buffer; kR2I: Buffer; kConfirm: Buffer; transcript: Buffer } | null = null;

  constructor(pairingSecretB64Url: string, hostName: string) {
    this.pairingSecretB64Url = pairingSecretB64Url;
    this.hostName = hostName;
  }

  acceptInitiatorHi(hi: E2EInitiatorHi): E2EResponderHi {
    if (hi.marker !== MAXMINI_E2E_MARKER || hi.type !== "hi" || hi.v !== 1) {
      throw new Error("Invalid initiator hi frame");
    }
    const { privateKey, publicKey } = crypto.generateKeyPairSync("x25519");
    const epkR = publicKey.export({ type: "spki", format: "der" }).toString("base64url");
    const nR = crypto.randomBytes(16).toString("base64url");
    const peerPub = crypto.createPublicKey({
      key: Buffer.from(hi.epk_i, "base64url"),
      format: "der",
      type: "spki",
    });
    const dh = crypto.diffieHellman({ privateKey, publicKey: peerPub });
    const transcript = buildTranscript(hi.deviceId, hi.epk_i, hi.n_i, epkR, nR);
    const keys = deriveSessionKeys(dh, this.pairingSecretB64Url, transcript);
    const cr = computeConfirmMac(keys.kConfirm, "responder", transcript);
    this.pendingKeys = { ...keys, transcript };
    return {
      marker: MAXMINI_E2E_MARKER,
      type: "hi",
      v: 1,
      hostName: this.hostName,
      stewardName: MAXMINI_STEWARD_NAME,
      epk_r: epkR,
      n_r: nR,
      cr,
    };
  }

  verifyInitiatorOk(ok: E2EInitiatorOk): MaxminiE2EChannel {
    if (!this.pendingKeys) {
      throw new Error("Handshake state missing");
    }
    if (ok.marker !== MAXMINI_E2E_MARKER || ok.type !== "ok") {
      throw new Error("Invalid initiator ok frame");
    }
    const expectedCi = computeConfirmMac(this.pendingKeys.kConfirm, "initiator", this.pendingKeys.transcript);
    if (!constantTimeEqualB64(ok.ci, expectedCi)) {
      throw new Error("Initiator confirmation MAC mismatch");
    }
    const channel = new MaxminiE2EChannel("responder", this.pendingKeys.kI2R, this.pendingKeys.kR2I);
    this.pendingKeys = null;
    return channel;
  }
}

export class MaxminiE2EClientHandshake {
  private readonly deviceId: string;
  private readonly pairingSecretB64Url: string;
  private readonly privateKey: crypto.KeyObject;
  private readonly epkI: string;
  private readonly nI: string;

  constructor(deviceId: string, pairingSecretB64Url: string) {
    this.deviceId = deviceId;
    this.pairingSecretB64Url = pairingSecretB64Url;
    const pair = crypto.generateKeyPairSync("x25519");
    this.privateKey = pair.privateKey;
    this.epkI = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64url");
    this.nI = crypto.randomBytes(16).toString("base64url");
  }

  createInitiatorHi(): E2EInitiatorHi {
    return {
      marker: MAXMINI_E2E_MARKER,
      type: "hi",
      v: 1,
      deviceId: this.deviceId,
      epk_i: this.epkI,
      n_i: this.nI,
    };
  }

  acceptResponderHi(resp: E2EResponderHi): { okFrame: E2EInitiatorOk; channel: MaxminiE2EChannel } {
    if (resp.marker !== MAXMINI_E2E_MARKER || resp.type !== "hi" || resp.v !== 1) {
      throw new Error("Invalid responder hi frame");
    }
    const peerPub = crypto.createPublicKey({
      key: Buffer.from(resp.epk_r, "base64url"),
      format: "der",
      type: "spki",
    });
    const dh = crypto.diffieHellman({ privateKey: this.privateKey, publicKey: peerPub });
    const transcript = buildTranscript(this.deviceId, this.epkI, this.nI, resp.epk_r, resp.n_r);
    const keys = deriveSessionKeys(dh, this.pairingSecretB64Url, transcript);
    const expectedCr = computeConfirmMac(keys.kConfirm, "responder", transcript);
    if (!constantTimeEqualB64(resp.cr, expectedCr)) {
      throw new Error("Responder confirmation MAC mismatch (wrong pairing secret or MITM)");
    }
    const ci = computeConfirmMac(keys.kConfirm, "initiator", transcript);
    const okFrame: E2EInitiatorOk = {
      marker: MAXMINI_E2E_MARKER,
      type: "ok",
      ci,
    };
    const channel = new MaxminiE2EChannel("initiator", keys.kI2R, keys.kR2I);
    return { okFrame, channel };
  }
}
