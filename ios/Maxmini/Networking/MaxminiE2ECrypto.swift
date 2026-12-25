import CryptoKit
import Foundation

/// Pure Apple CryptoKit implementation of the __maxmini_e2e__ handshake & AEAD channel.
/// Wire-compatible byte-for-byte with packages/maxmini-host/src/e2e-crypto.ts:
///  - X25519 SPKI DER public keys (12-byte ASN.1 header + 32-byte raw key)
///  - HKDF-SHA256(dhSecret, salt=b64url(pairingSecret), info="maxmini-e2e-v1" || transcript, 96 bytes)
///  - HMAC-SHA256 mutual confirmation (responder / initiator)
///  - AES-256-GCM directional 12-byte nonce (UInt32BE(dir) || UInt64BE(counter))
enum MaxminiE2EError: Error, LocalizedError {
    case invalidBase64Url
    case invalidPublicKey
    case invalidHandshakeFrame
    case responderMacMismatch
    case replayOrOutOfOrderNonce

    var errorDescription: String? {
        switch self {
        case .invalidBase64Url: return "Invalid base64url encoding in E2E frame."
        case .invalidPublicKey: return "Invalid X25519 SPKI public key."
        case .invalidHandshakeFrame: return "Malformed __maxmini_e2e__ handshake frame."
        case .responderMacMismatch: return "Host identity confirmation MAC mismatch."
        case .replayOrOutOfOrderNonce: return "Rejected replayed or out-of-order E2E nonce."
        }
    }
}

enum Base64URL {
    static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    static func decode(_ string: String) throws -> Data {
        var b64 = string
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let rem = b64.count % 4
        if rem > 0 { b64 += String(repeating: "=", count: 4 - rem) }
        guard let data = Data(base64Encoded: b64) else {
            throw MaxminiE2EError.invalidBase64Url
        }
        return data
    }
}

struct E2EInitiatorHiFrame: Codable, Sendable {
    let marker: String
    let type: String
    let v: Int
    let deviceId: String
    let epk_i: String
    let n_i: String
}

struct E2EResponderHiFrame: Codable, Sendable {
    let marker: String
    let type: String
    let v: Int
    let hostName: String
    let stewardName: String
    let epk_r: String
    let n_r: String
    let cr: String
}

struct E2EInitiatorOkFrame: Codable, Sendable {
    let marker: String
    let type: String
    let ci: String
}

struct E2EDataEnvelopeFrame: Codable, Sendable {
    let marker: String
    let type: String
    let nonce: UInt64
    let ct: String
    let tag: String
}

final class MaxminiE2EChannel: @unchecked Sendable {
    static let marker = "__maxmini_e2e__"
    private let sendKey: SymmetricKey
    private let recvKey: SymmetricKey
    private let sendDir: UInt32
    private let recvDir: UInt32
    private var sendCounter: UInt64 = 0
    private var lastRecvCounter: UInt64 = 0
    private let lock = NSLock()

    init(sendKey: SymmetricKey, recvKey: SymmetricKey, sendDir: UInt32 = 1, recvDir: UInt32 = 2) {
        self.sendKey = sendKey
        self.recvKey = recvKey
        self.sendDir = sendDir
        self.recvDir = recvDir
    }

    private static func makeNonce(dir: UInt32, counter: UInt64) throws -> AES.GCM.Nonce {
        var bytes = Data(count: 12)
        var d = dir.bigEndian
        var c = counter.bigEndian
        bytes.replaceSubrange(0..<4, with: Data(bytes: &d, count: 4))
        bytes.replaceSubrange(4..<12, with: Data(bytes: &c, count: 8))
        return try AES.GCM.Nonce(data: bytes)
    }

    func encrypt(_ plaintext: Data) throws -> E2EDataEnvelopeFrame {
        lock.lock()
        sendCounter &+= 1
        let counter = sendCounter
        lock.unlock()

        let nonce = try Self.makeNonce(dir: sendDir, counter: counter)
        let sealed = try AES.GCM.seal(plaintext, using: sendKey, nonce: nonce)
        return E2EDataEnvelopeFrame(
            marker: Self.marker,
            type: "data",
            nonce: counter,
            ct: Base64URL.encode(sealed.ciphertext),
            tag: Base64URL.encode(sealed.tag)
        )
    }

    func decrypt(_ envelope: E2EDataEnvelopeFrame) throws -> Data {
        guard envelope.marker == Self.marker, envelope.type == "data" else {
            throw MaxminiE2EError.invalidHandshakeFrame
        }
        lock.lock()
        defer { lock.unlock() }
        guard envelope.nonce > lastRecvCounter else {
            throw MaxminiE2EError.replayOrOutOfOrderNonce
        }
        let nonce = try Self.makeNonce(dir: recvDir, counter: envelope.nonce)
        let ct = try Base64URL.decode(envelope.ct)
        let tag = try Base64URL.decode(envelope.tag)
        let box = try AES.GCM.SealedBox(nonce: nonce, ciphertext: ct, tag: tag)
        let pt = try AES.GCM.open(box, using: recvKey)
        lastRecvCounter = envelope.nonce
        return pt
    }
}

final class MaxminiE2EClientHandshake: Sendable {
    private static let spkiPrefix = Data([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00])
    private static let kdfPrefix = Data("maxmini-e2e-v1".utf8)

    let deviceId: String
    let pairingSecretB64Url: String
    private let privateKey: Curve25519.KeyAgreement.PrivateKey
    let epkI: String
    let nI: String

    init(deviceId: String, pairingSecretB64Url: String) {
        self.deviceId = deviceId
        self.pairingSecretB64Url = pairingSecretB64Url
        let key = Curve25519.KeyAgreement.PrivateKey()
        self.privateKey = key
        var spki = Self.spkiPrefix
        spki.append(key.publicKey.rawRepresentation)
        self.epkI = Base64URL.encode(spki)
        var nonceBytes = Data(count: 16)
        for idx in 0..<16 { nonceBytes[idx] = UInt8.random(in: 0...255) }
        self.nI = Base64URL.encode(nonceBytes)
    }

    func makeInitiatorHi() -> E2EInitiatorHiFrame {
        E2EInitiatorHiFrame(
            marker: MaxminiE2EChannel.marker,
            type: "hi",
            v: 1,
            deviceId: deviceId,
            epk_i: epkI,
            n_i: nI
        )
    }

    func acceptResponderHi(_ resp: E2EResponderHiFrame) throws -> (E2EInitiatorOkFrame, MaxminiE2EChannel) {
        guard resp.marker == MaxminiE2EChannel.marker, resp.type == "hi", resp.v == 1 else {
            throw MaxminiE2EError.invalidHandshakeFrame
        }
        let spkiData = try Base64URL.decode(resp.epk_r)
        let rawPeerKey: Data
        if spkiData.count == 44 && spkiData.starts(with: Self.spkiPrefix) {
            rawPeerKey = spkiData.suffix(32)
        } else if spkiData.count == 32 {
            rawPeerKey = spkiData
        } else {
            throw MaxminiE2EError.invalidPublicKey
        }
        let peerPub = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: rawPeerKey)
        let shared = try privateKey.sharedSecretFromKeyAgreement(with: peerPub)

        let transcript = Data("\(deviceId)|\(epkI)|\(nI)|\(resp.epk_r)|\(resp.n_r)".utf8)
        let salt = try Base64URL.decode(pairingSecretB64Url)
        var info = Self.kdfPrefix
        info.append(transcript)

        let derived = shared.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: salt,
            sharedInfo: info,
            outputByteCount: 96
        )
        let derivedData = derived.withUnsafeBytes { Data($0) }
        let kI2R = SymmetricKey(data: derivedData.subdata(in: 0..<32))
        let kR2I = SymmetricKey(data: derivedData.subdata(in: 32..<64))
        let kConfirm = SymmetricKey(data: derivedData.subdata(in: 64..<96))

        let expectedCr = Self.confirmMac(key: kConfirm, role: "responder", transcript: transcript)
        guard expectedCr == resp.cr else {
            throw MaxminiE2EError.responderMacMismatch
        }
        let ci = Self.confirmMac(key: kConfirm, role: "initiator", transcript: transcript)
        let ok = E2EInitiatorOkFrame(marker: MaxminiE2EChannel.marker, type: "ok", ci: ci)
        let channel = MaxminiE2EChannel(sendKey: kI2R, recvKey: kR2I, sendDir: 1, recvDir: 2)
        return (ok, channel)
    }

    private static func confirmMac(key: SymmetricKey, role: String, transcript: Data) -> String {
        var msg = Data(role.utf8)
        msg.append(transcript)
        let mac = HMAC<SHA256>.authenticationCode(for: msg, using: key)
        return Base64URL.encode(Data(mac))
    }
}
