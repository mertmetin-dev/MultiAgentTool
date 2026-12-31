import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto'

// What the server shows to prove that it is the paired computer. Both are PEM texts. The key must stay secret.
export interface Identity {
  key: string
  certificate: string
}

const SEQUENCE = 0x30
const SET = 0x31
const INTEGER = 0x02
const BIT_STRING = 0x03
const OBJECT_ID = 0x06
const UTF8_TEXT = 0x0c
const UTC_TIME = 0x17
const VERSION = 0xa0

const COMMON_NAME = encode(OBJECT_ID, Buffer.from([0x55, 0x04, 0x03]))
const ECDSA_WITH_SHA256 = encode(SEQUENCE, encode(OBJECT_ID, Buffer.from([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])))

// Node can read certificates, but not make them. The phone trusts exactly this one by its fingerprint, so it holds no
// addresses and does not have to be renewed.
export function createIdentity(): Identity {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const name = encode(SEQUENCE, encode(SET, encode(SEQUENCE, COMMON_NAME, encode(UTF8_TEXT, Buffer.from('MultiAgentTool')))))
  const serial = randomBytes(16)
  // Positive, and without a leading zero.
  serial[0] = (serial[0] & 0x3f) | 0x40
  const content = encode(SEQUENCE,
    encode(VERSION, encode(INTEGER, Buffer.from([2]))),
    encode(INTEGER, serial),
    ECDSA_WITH_SHA256,
    name,
    encode(SEQUENCE, encode(UTC_TIME, Buffer.from('250101000000Z')), encode(UTC_TIME, Buffer.from('491231235959Z'))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }))
  // The first byte says that no bits are left over.
  const signature = encode(BIT_STRING, Buffer.from([0]), sign('sha256', content, privateKey))
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    certificate: new X509Certificate(encode(SEQUENCE, content, ECDSA_WITH_SHA256, signature)).toString()
  }
}

// SHA-256 of the whole certificate (DER).
export function getFingerprint({ certificate }: Identity): string {
  return createHash('sha256').update(new X509Certificate(certificate).raw).digest('base64url')
}

// One value in DER: its type, its length and its content.
function encode(tag: number, ...parts: Buffer[]): Buffer {
  const content = Buffer.concat(parts)
  const { length } = content
  const size = length < 0x80 ? [length] : length < 0x100 ? [0x81, length] : [0x82, length >>> 8, length & 0xff]
  return Buffer.concat([Buffer.from([tag, ...size]), content])
}
