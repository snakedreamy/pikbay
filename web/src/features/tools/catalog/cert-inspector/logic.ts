// Pure-TypeScript RFC 5280 X.509 Certificate & PKCS#10 CSR ASN.1 DER offline inspector
import { sha1Pure, sha256Pure } from '../../../../lib/digest';

export type CertDocKind = 'certificate' | 'csr';

export type CertValidityState = 'valid' | 'expiring_soon' | 'expired' | 'not_yet_valid';

export interface SanEntry {
  kind: 'DNS' | 'IP' | 'URI' | 'Email' | 'DirName' | 'EdiParty' | 'RID' | 'OtherName';
  value: string;
}

export interface DnAttribute {
  oid: string;
  shortName: string;
  value: string;
}

export interface ParsedCertDocument {
  kind: CertDocKind;
  index: number;
  version: number;
  serialHex: string;
  subjectSummary: string;
  subjectCn: string;
  subjectAttrs: DnAttribute[];
  issuerSummary: string;
  issuerCn: string;
  issuerAttrs: DnAttribute[];
  isSelfIssued: boolean;
  /** True when the next certificate in a pasted PEM chain matches this certificate's Issuer DN */
  issuerMatchesNextInChain: boolean | null;
  notBeforeMs: number | null;
  notAfterMs: number | null;
  notBeforeLocal: string;
  notAfterLocal: string;
  notBeforeIso: string;
  notAfterIso: string;
  validityState: CertValidityState | null;
  daysDelta: number | null;
  publicKeyAlgorithm: string;
  publicKeyDetail: string;
  signatureAlgorithm: string;
  isCa: boolean;
  pathLenConstraint: number | null;
  sans: SanEntry[];
  keyUsages: string[];
  extKeyUsages: string[];
  subjectKeyId: string;
  authorityKeyId: string;
  sha256Fingerprint: string;
  sha1Fingerprint: string;
  derBytes: number;
}

export type CertInspectError = 'empty' | 'invalid_pem_or_der' | 'unsupported_asn1';

export type CertInspectResult =
  | { ok: true; documents: ParsedCertDocument[] }
  | { ok: false; error: CertInspectError };

// ---------------------------------------------------------------------------
// Minimal strict ASN.1 DER reader
// ---------------------------------------------------------------------------

interface Asn1Node {
  tag: number;
  tagClass: number; // 0 = universal, 1 = application, 2 = context-specific, 3 = private
  constructed: boolean;
  tagNumber: number;
  headerStart: number;
  contentStart: number;
  contentLen: number;
  end: number;
  bytes: Uint8Array;
}

function readAsn1Node(buf: Uint8Array, offset: number, limit = buf.length): Asn1Node | null {
  if (offset < 0 || offset >= limit) return null;
  const headerStart = offset;
  const first = buf[offset]!;
  offset += 1;

  const tagClass = (first >>> 6) & 0x03;
  const constructed = (first & 0x20) !== 0;
  let tagNumber = first & 0x1f;

  if (tagNumber === 0x1f) {
    tagNumber = 0;
    let count = 0;
    while (offset < limit) {
      const b = buf[offset]!;
      offset += 1;
      count += 1;
      if (count > 5) return null;
      tagNumber = (tagNumber << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) break;
    }
  }

  if (offset >= limit) return null;
  const lenByte = buf[offset]!;
  offset += 1;

  let contentLen = 0;
  if ((lenByte & 0x80) === 0) {
    contentLen = lenByte;
  } else {
    const numOctets = lenByte & 0x7f;
    // Indefinite length (0x80) is BER-only, forbidden in DER; cap > 4 bytes (~4 GiB)
    if (numOctets === 0 || numOctets > 4 || offset + numOctets > limit) {
      return null;
    }
    for (let i = 0; i < numOctets; i += 1) {
      contentLen = contentLen * 256 + buf[offset + i]!;
    }
    offset += numOctets;
  }

  const contentStart = offset;
  const end = contentStart + contentLen;
  if (end > limit || !Number.isSafeInteger(end)) return null;

  return {
    tag: first,
    tagClass,
    constructed,
    tagNumber,
    headerStart,
    contentStart,
    contentLen,
    end,
    bytes: buf,
  };
}

function readAsn1Children(node: Asn1Node): Asn1Node[] | null {
  const out: Asn1Node[] = [];
  let pos = node.contentStart;
  while (pos < node.end) {
    const child = readAsn1Node(node.bytes, pos, node.end);
    if (!child) return null;
    out.push(child);
    pos = child.end;
  }
  return pos === node.end ? out : null;
}

function nodeSlice(node: Asn1Node): Uint8Array {
  return node.bytes.subarray(node.contentStart, node.end);
}

function decodeOid(node: Asn1Node): string | null {
  if (node.tagClass !== 0 || node.tagNumber !== 0x06 || node.contentLen === 0) {
    return null;
  }
  const raw = nodeSlice(node);
  const first = raw[0]!;
  const arc0 = first < 40 ? 0 : first < 80 ? 1 : 2;
  const arc1 = first - arc0 * 40;
  const parts: string[] = [String(arc0), String(arc1)];

  let val = 0n;
  let inArc = false;
  for (let i = 1; i < raw.length; i += 1) {
    const b = raw[i]!;
    val = (val << 7n) | BigInt(b & 0x7f);
    inArc = true;
    if ((b & 0x80) === 0) {
      parts.push(val.toString());
      val = 0n;
      inArc = false;
    }
  }
  if (inArc) return null;
  return parts.join('.');
}

function decodeAsn1String(node: Asn1Node): string {
  const raw = nodeSlice(node);
  // BMPString (UCS-2 big-endian)
  if (node.tagClass === 0 && node.tagNumber === 0x1e) {
    const chars: string[] = [];
    for (let i = 0; i + 1 < raw.length; i += 2) {
      chars.push(String.fromCharCode((raw[i]! << 8) | raw[i + 1]!));
    }
    return chars.join('');
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(raw);
}

function decodeAsn1TimeMs(node: Asn1Node): number | null {
  if (node.tagClass !== 0) return null;
  const text = new TextDecoder('ascii').decode(nodeSlice(node)).trim();

  if (node.tagNumber === 0x17) {
    // UTCTime: YYMMDDHHMM[SS]Z (RFC 5280 §4.1.2.5.1: YY >= 50 -> 19YY, YY < 50 -> 20YY)
    const m = text.match(/^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z$/);
    if (!m) return null;
    const yy = Number(m[1]);
    const year = yy >= 50 ? 1900 + yy : 2000 + yy;
    return Date.UTC(
      year,
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6] ?? '0')
    );
  }

  if (node.tagNumber === 0x18) {
    // GeneralizedTime: YYYYMMDDHHMM[SS[.fff]]Z
    const m = text.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\.\d+)?Z$/);
    if (!m) return null;
    return Date.UTC(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6] ?? '0')
    );
  }

  return null;
}

function bytesToColonHex(bytes: Uint8Array): string {
  // Strip single leading 0x00 sign pad byte when length > 1 for positive ASN.1 integers if requested by caller
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(':');
}

function formatLocalTimestamp(ms: number): string {
  const d = new Date(ms);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZoneName: 'shortOffset',
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const hh = get('hour') === '24' ? '00' : get('hour');
  const offset = get('timeZoneName') || tz;
  return `${get('year')}-${get('month')}-${get('day')} ${hh}:${get('minute')}:${get('second')} (${offset})`;
}

// ---------------------------------------------------------------------------
// OID Lookup Tables
// ---------------------------------------------------------------------------

const DN_OID_NAMES: Readonly<Record<string, string>> = {
  '2.5.4.3': 'CN',
  '2.5.4.6': 'C',
  '2.5.4.7': 'L',
  '2.5.4.8': 'ST',
  '2.5.4.9': 'STREET',
  '2.5.4.10': 'O',
  '2.5.4.11': 'OU',
  '2.5.4.5': 'serialNumber',
  '1.2.840.113549.1.9.1': 'emailAddress',
  '0.9.2342.19200300.100.1.25': 'DC',
};

const SIG_AND_KEY_OIDS: Readonly<Record<string, string>> = {
  '1.2.840.113549.1.1.1': 'RSA',
  '1.2.840.113549.1.1.5': 'SHA1withRSA',
  '1.2.840.113549.1.1.10': 'RSASSA-PSS',
  '1.2.840.113549.1.1.11': 'SHA256withRSA',
  '1.2.840.113549.1.1.12': 'SHA384withRSA',
  '1.2.840.113549.1.1.13': 'SHA512withRSA',
  '1.2.840.10045.2.1': 'ECDSA',
  '1.2.840.10045.4.3.2': 'ECDSA-with-SHA256',
  '1.2.840.10045.4.3.3': 'ECDSA-with-SHA384',
  '1.2.840.10045.4.3.4': 'ECDSA-with-SHA512',
  '1.3.101.110': 'X25519',
  '1.3.101.112': 'Ed25519',
  '1.3.101.113': 'Ed448',
};

const EC_CURVE_OIDS: Readonly<Record<string, string>> = {
  '1.2.840.10045.3.1.7': 'P-256 (prime256v1)',
  '1.3.132.0.34': 'P-384 (secp384r1)',
  '1.3.132.0.35': 'P-521 (secp521r1)',
  '1.3.132.0.10': 'secp256k1',
};

const EKU_OIDS: Readonly<Record<string, string>> = {
  '1.3.6.1.5.5.7.3.1': 'TLS Web Server Auth',
  '1.3.6.1.5.5.7.3.2': 'TLS Web Client Auth',
  '1.3.6.1.5.5.7.3.3': 'Code Signing',
  '1.3.6.1.5.5.7.3.4': 'Email Protection',
  '1.3.6.1.5.5.7.3.8': 'Time Stamping',
  '1.3.6.1.5.5.7.3.9': 'OCSP Signing',
};

const KEY_USAGE_BITS: readonly string[] = [
  'Digital Signature',
  'Non-Repudiation',
  'Key Encipherment',
  'Data Encipherment',
  'Key Agreement',
  'Certificate Sign',
  'CRL Sign',
  'Encipher Only',
  'Decipher Only',
];

function parseDistinguishedName(nameNode: Asn1Node): {
  attrs: DnAttribute[];
  summary: string;
  cn: string;
} {
  const rdns = readAsn1Children(nameNode) ?? [];
  const attrs: DnAttribute[] = [];

  for (const rdnSet of rdns) {
    const atvs = readAsn1Children(rdnSet) ?? [];
    for (const atv of atvs) {
      const pair = readAsn1Children(atv);
      if (!pair || pair.length < 2) continue;
      const oid = decodeOid(pair[0]!);
      if (!oid) continue;
      const shortName = DN_OID_NAMES[oid] ?? oid;
      const value = decodeAsn1String(pair[1]!);
      attrs.push({ oid, shortName, value });
    }
  }

  const cn = attrs.find((a) => a.shortName === 'CN')?.value ?? '';
  const summary = attrs.map((a) => `${a.shortName}=${a.value}`).join(', ');
  return { attrs, summary, cn };
}

function parseAlgorithmIdentifier(algNode: Asn1Node): {
  oid: string;
  name: string;
  paramNode: Asn1Node | null;
} {
  const parts = readAsn1Children(algNode) ?? [];
  const oid = parts[0] ? decodeOid(parts[0]) ?? 'unknown' : 'unknown';
  const name = SIG_AND_KEY_OIDS[oid] ?? oid;
  return { oid, name, paramNode: parts[1] ?? null };
}

function computeIntegerBitLength(intBytes: Uint8Array): number {
  let idx = 0;
  while (idx < intBytes.length && intBytes[idx] === 0) {
    idx += 1;
  }
  if (idx >= intBytes.length) return 0;
  const top = intBytes[idx]!;
  const topBits = 32 - Math.clz32(top);
  return (intBytes.length - idx - 1) * 8 + topBits;
}

function parseSubjectPublicKeyInfo(spkiNode: Asn1Node): {
  algorithm: string;
  detail: string;
} {
  const children = readAsn1Children(spkiNode);
  if (!children || children.length < 2) {
    return { algorithm: 'Unknown', detail: '' };
  }
  const algInfo = parseAlgorithmIdentifier(children[0]!);
  const bitStrNode = children[1]!;
  const bitRaw = nodeSlice(bitStrNode);
  const keyBytes = bitRaw.length > 1 ? bitRaw.subarray(1) : new Uint8Array(0);

  if (algInfo.oid === '1.2.840.113549.1.1.1') {
    // RSAPublicKey ::= SEQUENCE { modulus INTEGER, publicExponent INTEGER }
    const rsaSeq = readAsn1Node(keyBytes, 0);
    const rsaParts = rsaSeq ? readAsn1Children(rsaSeq) : null;
    if (rsaParts && rsaParts.length >= 2) {
      const modBits = computeIntegerBitLength(nodeSlice(rsaParts[0]!));
      return {
        algorithm: 'RSA',
        detail: `RSA ${modBits}-bit`,
      };
    }
    return { algorithm: 'RSA', detail: 'RSA' };
  }

  if (algInfo.oid === '1.2.840.10045.2.1') {
    const curveOid = algInfo.paramNode ? decodeOid(algInfo.paramNode) : null;
    const curveName = curveOid ? EC_CURVE_OIDS[curveOid] ?? curveOid : 'EC';
    return {
      algorithm: 'ECDSA',
      detail: `ECDSA ${curveName}`,
    };
  }

  if (algInfo.name === 'Ed25519') {
    return { algorithm: 'Ed25519', detail: 'Ed25519 (256-bit)' };
  }
  if (algInfo.name === 'Ed448') {
    return { algorithm: 'Ed448', detail: 'Ed448 (448-bit)' };
  }
  if (algInfo.name === 'X25519') {
    return { algorithm: 'X25519', detail: 'X25519 (256-bit)' };
  }

  return { algorithm: algInfo.name, detail: algInfo.name };
}

function formatIpFromBytes(raw: Uint8Array): string {
  if (raw.length === 4) {
    return `${raw[0]}.${raw[1]}.${raw[2]}.${raw[3]}`;
  }
  if (raw.length === 16) {
    const groups: string[] = [];
    for (let i = 0; i < 16; i += 2) {
      const word = ((raw[i]! << 8) | raw[i + 1]!).toString(16);
      groups.push(word);
    }
    return groups.join(':').replace(/(?:^|:)0(?::0)+(?::|$)/, '::');
  }
  return bytesToColonHex(raw);
}

interface ParsedExtensions {
  isCa: boolean;
  pathLenConstraint: number | null;
  sans: SanEntry[];
  keyUsages: string[];
  extKeyUsages: string[];
  subjectKeyId: string;
  authorityKeyId: string;
}

function parseExtensionsSequence(extSeqNode: Asn1Node): ParsedExtensions {
  const out: ParsedExtensions = {
    isCa: false,
    pathLenConstraint: null,
    sans: [],
    keyUsages: [],
    extKeyUsages: [],
    subjectKeyId: '',
    authorityKeyId: '',
  };

  const extNodes = readAsn1Children(extSeqNode) ?? [];
  for (const extNode of extNodes) {
    const parts = readAsn1Children(extNode);
    if (!parts || parts.length < 2) continue;
    const oid = decodeOid(parts[0]!);
    if (!oid) continue;
    // Extension ::= SEQUENCE { extnID OID, critical BOOLEAN OPTIONAL, extnValue OCTET STRING }
    const valOctet = parts[parts.length - 1]!;
    if (valOctet.tagClass !== 0 || valOctet.tagNumber !== 0x04) continue;
    const innerBytes = nodeSlice(valOctet);
    const innerRoot = readAsn1Node(innerBytes, 0);
    if (!innerRoot) continue;

    if (oid === '2.5.29.17') {
      // SubjectAltName ::= GeneralNames
      const gnList = readAsn1Children(innerRoot) ?? [];
      for (const gn of gnList) {
        if (gn.tagClass !== 2) continue;
        const raw = nodeSlice(gn);
        const text = new TextDecoder('utf-8', { fatal: false }).decode(raw);
        if (gn.tagNumber === 2) {
          out.sans.push({ kind: 'DNS', value: text });
        } else if (gn.tagNumber === 7) {
          out.sans.push({ kind: 'IP', value: formatIpFromBytes(raw) });
        } else if (gn.tagNumber === 6) {
          out.sans.push({ kind: 'URI', value: text });
        } else if (gn.tagNumber === 1) {
          out.sans.push({ kind: 'Email', value: text });
        } else if (gn.tagNumber === 4) {
          out.sans.push({ kind: 'DirName', value: bytesToColonHex(raw) });
        } else if (gn.tagNumber === 5) {
          out.sans.push({ kind: 'EdiParty', value: bytesToColonHex(raw) });
        } else if (gn.tagNumber === 8) {
          const ridOid = decodeOid({ ...gn, tagClass: 0, tagNumber: 0x06 });
          out.sans.push({ kind: 'RID', value: ridOid ?? bytesToColonHex(raw) });
        } else {
          out.sans.push({ kind: 'OtherName', value: bytesToColonHex(raw) });
        }
      }
    } else if (oid === '2.5.29.19') {
      // BasicConstraints ::= SEQUENCE { cA BOOLEAN DEFAULT FALSE, pathLenConstraint INTEGER OPTIONAL }
      const bcParts = readAsn1Children(innerRoot) ?? [];
      for (const item of bcParts) {
        if (item.tagClass === 0 && item.tagNumber === 0x01 && item.contentLen >= 1) {
          out.isCa = nodeSlice(item)[0] !== 0;
        } else if (item.tagClass === 0 && item.tagNumber === 0x02 && item.contentLen >= 1) {
          let n = 0;
          for (const b of nodeSlice(item)) n = n * 256 + b;
          out.pathLenConstraint = n;
        }
      }
    } else if (oid === '2.5.29.15') {
      // KeyUsage ::= BIT STRING
      const kuRaw = nodeSlice(innerRoot);
      if (kuRaw.length >= 2) {
        const unusedBits = kuRaw[0]!;
        for (let bitIdx = 0; bitIdx < KEY_USAGE_BITS.length; bitIdx += 1) {
          const byteOffset = 1 + Math.floor(bitIdx / 8);
          if (byteOffset >= kuRaw.length) break;
          const totalValidBits = (kuRaw.length - 1) * 8 - unusedBits;
          if (bitIdx >= totalValidBits) break;
          const mask = 0x80 >>> (bitIdx % 8);
          if ((kuRaw[byteOffset]! & mask) !== 0) {
            out.keyUsages.push(KEY_USAGE_BITS[bitIdx]!);
          }
        }
      }
    } else if (oid === '2.5.29.37') {
      // ExtKeyUsageSyntax ::= SEQUENCE SIZE (1..MAX) OF KeyPurposeId
      const ekuList = readAsn1Children(innerRoot) ?? [];
      for (const kp of ekuList) {
        const ekuOid = decodeOid(kp);
        if (ekuOid) {
          out.extKeyUsages.push(EKU_OIDS[ekuOid] ?? ekuOid);
        }
      }
    } else if (oid === '2.5.29.14') {
      // SubjectKeyIdentifier ::= OCTET STRING
      if (innerRoot.tagClass === 0 && innerRoot.tagNumber === 0x04) {
        out.subjectKeyId = bytesToColonHex(nodeSlice(innerRoot));
      }
    } else if (oid === '2.5.29.35') {
      // AuthorityKeyIdentifier ::= SEQUENCE { keyIdentifier [0] IMPLICIT OCTET STRING OPTIONAL, ... }
      const akiParts = readAsn1Children(innerRoot) ?? [];
      for (const p of akiParts) {
        if (p.tagClass === 2 && p.tagNumber === 0) {
          out.authorityKeyId = bytesToColonHex(nodeSlice(p));
        }
      }
    }
  }

  return out;
}

function parseSingleDerDocument(
  der: Uint8Array,
  hintKind: CertDocKind | 'auto',
  index: number,
  nowMs: number
): ParsedCertDocument | null {
  const root = readAsn1Node(der, 0);
  if (!root || root.tagClass !== 0 || root.tagNumber !== 0x10) return null;
  const top = readAsn1Children(root);
  if (!top || top.length < 3) return null;

  const tbs = top[0]!;
  const sigAlg = parseAlgorithmIdentifier(top[1]!);
  const tbsChildren = readAsn1Children(tbs);
  if (!tbsChildren || tbsChildren.length < 4) return null;

  const sha256Fingerprint = bytesToColonHex(sha256Pure(der));
  const sha1Fingerprint = bytesToColonHex(sha1Pure(der));

  // Distinguish X.509 TBSCertificate vs PKCS#10 CertificationRequestInfo:
  // TBSCertificate starts with `[0] EXPLICIT Version` (tagClass 2, tagNumber 0) or `serialNumber INTEGER` followed by `AlgorithmIdentifier SEQUENCE`.
  // CertificationRequestInfo starts with `version INTEGER (0)` followed by `subject Name SEQUENCE` and `subjectPKInfo SEQUENCE`.
  const firstChild = tbsChildren[0]!;
  const isCsr =
    hintKind === 'csr' ||
    (hintKind === 'auto' &&
      firstChild.tagClass === 0 &&
      firstChild.tagNumber === 0x02 &&
      tbsChildren.length === 4 &&
      tbsChildren[3]!.tagClass === 2 &&
      tbsChildren[3]!.tagNumber === 0);

  if (isCsr) {
    // CertificationRequestInfo ::= SEQUENCE { version INTEGER, subject Name, subjectPKInfo, attributes [0] }
    const subject = parseDistinguishedName(tbsChildren[1]!);
    const spki = parseSubjectPublicKeyInfo(tbsChildren[2]!);
    let exts: ParsedExtensions = {
      isCa: false,
      pathLenConstraint: null,
      sans: [],
      keyUsages: [],
      extKeyUsages: [],
      subjectKeyId: '',
      authorityKeyId: '',
    };

    const attrContainer = tbsChildren[3];
    if (attrContainer && attrContainer.tagClass === 2 && attrContainer.tagNumber === 0) {
      const attrs = readAsn1Children(attrContainer) ?? [];
      for (const attr of attrs) {
        const attrParts = readAsn1Children(attr);
        if (!attrParts || attrParts.length < 2) continue;
        const attrOid = decodeOid(attrParts[0]!);
        // PKCS#9 extensionRequest (1.2.840.113549.1.9.14)
        if (attrOid === '1.2.840.113549.1.9.14') {
          const valSet = readAsn1Children(attrParts[1]!);
          if (valSet && valSet[0]) {
            exts = parseExtensionsSequence(valSet[0]);
          }
        }
      }
    }

    return {
      kind: 'csr',
      index,
      version: 1,
      serialHex: '',
      subjectSummary: subject.summary,
      subjectCn: subject.cn,
      subjectAttrs: subject.attrs,
      issuerSummary: '',
      issuerCn: '',
      issuerAttrs: [],
      isSelfIssued: false,
      issuerMatchesNextInChain: null,
      notBeforeMs: null,
      notAfterMs: null,
      notBeforeLocal: '',
      notAfterLocal: '',
      notBeforeIso: '',
      notAfterIso: '',
      validityState: null,
      daysDelta: null,
      publicKeyAlgorithm: spki.algorithm,
      publicKeyDetail: spki.detail,
      signatureAlgorithm: sigAlg.name,
      isCa: exts.isCa,
      pathLenConstraint: exts.pathLenConstraint,
      sans: exts.sans,
      keyUsages: exts.keyUsages,
      extKeyUsages: exts.extKeyUsages,
      subjectKeyId: exts.subjectKeyId,
      authorityKeyId: exts.authorityKeyId,
      sha256Fingerprint,
      sha1Fingerprint,
      derBytes: der.length,
    };
  }

  // X.509 TBSCertificate
  let ptr = 0;
  let version = 1;
  if (firstChild.tagClass === 2 && firstChild.tagNumber === 0) {
    const verInner = readAsn1Children(firstChild);
    if (verInner && verInner[0] && verInner[0].contentLen >= 1) {
      version = (nodeSlice(verInner[0])[0] ?? 0) + 1;
    }
    ptr = 1;
  }

  if (tbsChildren.length < ptr + 6) return null;
  const serialNode = tbsChildren[ptr]!;
  let serialRaw = nodeSlice(serialNode);
  if (serialRaw.length > 1 && serialRaw[0] === 0x00) {
    serialRaw = serialRaw.subarray(1);
  }
  const serialHex = bytesToColonHex(serialRaw);

  const issuer = parseDistinguishedName(tbsChildren[ptr + 2]!);
  const validityParts = readAsn1Children(tbsChildren[ptr + 3]!);
  if (!validityParts || validityParts.length < 2) return null;

  const notBeforeMs = decodeAsn1TimeMs(validityParts[0]!);
  const notAfterMs = decodeAsn1TimeMs(validityParts[1]!);
  if (notBeforeMs === null || notAfterMs === null) return null;

  const subject = parseDistinguishedName(tbsChildren[ptr + 4]!);
  const spki = parseSubjectPublicKeyInfo(tbsChildren[ptr + 5]!);

  let exts: ParsedExtensions = {
    isCa: false,
    pathLenConstraint: null,
    sans: [],
    keyUsages: [],
    extKeyUsages: [],
    subjectKeyId: '',
    authorityKeyId: '',
  };

  for (let i = ptr + 6; i < tbsChildren.length; i += 1) {
    const extra = tbsChildren[i]!;
    if (extra.tagClass === 2 && extra.tagNumber === 3) {
      const extWrapper = readAsn1Children(extra);
      if (extWrapper && extWrapper[0]) {
        exts = parseExtensionsSequence(extWrapper[0]);
      }
    }
  }

  let validityState: CertValidityState = 'valid';
  let daysDelta = Math.floor((notAfterMs - nowMs) / 86_400_000);
  if (nowMs < notBeforeMs) {
    validityState = 'not_yet_valid';
    daysDelta = Math.ceil((notBeforeMs - nowMs) / 86_400_000);
  } else if (nowMs > notAfterMs) {
    validityState = 'expired';
    daysDelta = Math.ceil((nowMs - notAfterMs) / 86_400_000);
  } else if (notAfterMs - nowMs <= 30 * 86_400_000) {
    validityState = 'expiring_soon';
  }

  return {
    kind: 'certificate',
    index,
    version,
    serialHex,
    subjectSummary: subject.summary,
    subjectCn: subject.cn,
    subjectAttrs: subject.attrs,
    issuerSummary: issuer.summary,
    issuerCn: issuer.cn,
    issuerAttrs: issuer.attrs,
    isSelfIssued: Boolean(subject.summary && subject.summary === issuer.summary),
    issuerMatchesNextInChain: null,
    notBeforeMs,
    notAfterMs,
    notBeforeLocal: formatLocalTimestamp(notBeforeMs),
    notAfterLocal: formatLocalTimestamp(notAfterMs),
    notBeforeIso: new Date(notBeforeMs).toISOString(),
    notAfterIso: new Date(notAfterMs).toISOString(),
    validityState,
    daysDelta,
    publicKeyAlgorithm: spki.algorithm,
    publicKeyDetail: spki.detail,
    signatureAlgorithm: sigAlg.name,
    isCa: exts.isCa,
    pathLenConstraint: exts.pathLenConstraint,
    sans: exts.sans,
    keyUsages: exts.keyUsages,
    extKeyUsages: exts.extKeyUsages,
    subjectKeyId: exts.subjectKeyId,
    authorityKeyId: exts.authorityKeyId,
    sha256Fingerprint,
    sha1Fingerprint,
    derBytes: der.length,
  };
}

function decodeBase64Flexible(b64: string): Uint8Array | null {
  const cleaned = b64.replace(/[\s\r\n]+/g, '');
  if (!cleaned || cleaned.length % 4 === 1 || /[^A-Za-z0-9+/=]/.test(cleaned)) {
    return null;
  }
  try {
    const bin = atob(cleaned);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

const PEM_BLOCK_RE =
  /-----BEGIN ((?:TRUSTED |X509 |NEW )?CERTIFICATE(?: REQUEST)?)-----([\s\S]*?)-----END \1-----/g;

export function inspectCertificateInput(
  rawText: string,
  nowMs = Date.now()
): CertInspectResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: 'empty' };
  }

  const blocks: Array<{ kind: CertDocKind; der: Uint8Array }> = [];
  PEM_BLOCK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PEM_BLOCK_RE.exec(trimmed)) !== null) {
    const label = match[1]!;
    const body = match[2]!;
    const der = decodeBase64Flexible(body);
    if (!der) return { ok: false, error: 'invalid_pem_or_der' };
    blocks.push({
      kind: label.includes('REQUEST') ? 'csr' : 'certificate',
      der,
    });
  }

  if (blocks.length === 0) {
    // Allow pasting raw Base64 DER without PEM armor headers
    const rawDer = decodeBase64Flexible(trimmed);
    if (!rawDer) {
      return { ok: false, error: 'invalid_pem_or_der' };
    }
    const single = parseSingleDerDocument(rawDer, 'auto', 0, nowMs);
    if (!single) {
      return { ok: false, error: 'unsupported_asn1' };
    }
    return { ok: true, documents: [single] };
  }

  const documents: ParsedCertDocument[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const blk = blocks[i]!;
    const parsed = parseSingleDerDocument(blk.der, blk.kind, i, nowMs);
    if (!parsed) {
      return { ok: false, error: 'unsupported_asn1' };
    }
    documents.push(parsed);
  }

  // Verify issuer -> subject linkage across multi-certificate chains
  for (let i = 0; i + 1 < documents.length; i += 1) {
    const cur = documents[i]!;
    const next = documents[i + 1]!;
    if (cur.kind === 'certificate' && next.kind === 'certificate') {
      cur.issuerMatchesNextInChain = cur.issuerSummary === next.subjectSummary;
    }
  }

  return { ok: true, documents };
}

export function inspectCertificateBinary(
  rawBytes: Uint8Array,
  nowMs = Date.now()
): CertInspectResult {
  if (rawBytes.length === 0) return { ok: false, error: 'empty' };
  // Check if file is PEM text first
  if (rawBytes[0] !== 0x30) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(rawBytes);
    return inspectCertificateInput(text, nowMs);
  }
  const single = parseSingleDerDocument(rawBytes, 'auto', 0, nowMs);
  if (!single) {
    return { ok: false, error: 'unsupported_asn1' };
  }
  return { ok: true, documents: [single] };
}

// ---------------------------------------------------------------------------
// Deterministic DER sample generator (zero external dependencies, sample domains)
// ---------------------------------------------------------------------------

function derTag(tag: number, content: Uint8Array): Uint8Array {
  const len = content.length;
  let lenBytes: number[];
  if (len < 128) {
    lenBytes = [len];
  } else if (len < 256) {
    lenBytes = [0x81, len];
  } else {
    lenBytes = [0x82, (len >>> 8) & 0xff, len & 0xff];
  }
  const out = new Uint8Array(1 + lenBytes.length + len);
  out[0] = tag;
  out.set(lenBytes, 1);
  out.set(content, 1 + lenBytes.length);
  return out;
}

function derConcat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function derSeq(parts: readonly Uint8Array[]): Uint8Array {
  return derTag(0x30, derConcat(parts));
}

function derOid(oid: string): Uint8Array {
  const arcs = oid.split('.').map(Number);
  const bytes: number[] = [arcs[0]! * 40 + arcs[1]!];
  for (let i = 2; i < arcs.length; i += 1) {
    let v = arcs[i]!;
    const stack: number[] = [v & 0x7f];
    v = Math.floor(v / 128);
    while (v > 0) {
      stack.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    bytes.push(...stack.reverse());
  }
  return derTag(0x06, new Uint8Array(bytes));
}

function derUtf8(str: string): Uint8Array {
  return derTag(0x0c, new TextEncoder().encode(str));
}

function derAsciiTag(tag: number, str: string): Uint8Array {
  return derTag(tag, new TextEncoder().encode(str));
}

function derDn(entries: ReadonlyArray<[string, string]>): Uint8Array {
  return derSeq(
    entries.map(([oid, val]) =>
      derTag(0x31, derSeq([derOid(oid), derUtf8(val)]))
    )
  );
}

function toPemArmor(label: string, der: Uint8Array): string {
  let bin = '';
  for (const b of der) bin += String.fromCharCode(b);
  const b64 = btoa(bin);
  const lines: string[] = [`-----BEGIN ${label}-----`];
  for (let i = 0; i < b64.length; i += 64) {
    lines.push(b64.slice(i, i + 64));
  }
  lines.push(`-----END ${label}-----`);
  return lines.join('\n');
}

export function buildSampleHomelabCertPem(): string {
  const ed25519Alg = derSeq([derOid('1.3.101.112')]);
  const issuer = derDn([
    ['2.5.4.10', 'Pikbay Homelab Internal CA'],
    ['2.5.4.3', 'Homelab Root Authority'],
  ]);
  const subject = derDn([
    ['2.5.4.10', 'Pikbay Self-Hosted Lab'],
    ['2.5.4.3', 'pikbay.example.ts.net'],
  ]);
  const validity = derSeq([
    derAsciiTag(0x18, '20260101000000Z'),
    derAsciiTag(0x18, '20290101000000Z'),
  ]);

  const fakePub = new Uint8Array(33);
  fakePub[0] = 0x00; // 0 unused bits
  for (let i = 1; i < 33; i += 1) fakePub[i] = (i * 19 + 0x41) & 0xff;
  const spki = derSeq([ed25519Alg, derTag(0x03, fakePub)]);

  // SANs: DNS:pikbay.example.ts.net, DNS:*.example.ts.net, IP:10.24.8.10, IP:fd7a:115c:a1e0::10
  const ipv6Bytes = new Uint8Array([
    0xfd, 0x7a, 0x11, 0x5c, 0xa1, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x10,
  ]);
  const sanValue = derSeq([
    derAsciiTag(0x82, 'pikbay.example.ts.net'),
    derAsciiTag(0x82, '*.example.ts.net'),
    derTag(0x87, new Uint8Array([10, 24, 8, 10])),
    derTag(0x87, ipv6Bytes),
  ]);
  const extSan = derSeq([derOid('2.5.29.17'), derTag(0x04, sanValue)]);
  // BasicConstraints: CA=FALSE
  const extBc = derSeq([
    derOid('2.5.29.19'),
    derTag(0x01, new Uint8Array([0xff])),
    derTag(0x04, derSeq([])),
  ]);
  // KeyUsage: Digital Signature (bit 0 -> 0x80, 7 unused bits)
  const extKu = derSeq([
    derOid('2.5.29.15'),
    derTag(0x01, new Uint8Array([0xff])),
    derTag(0x04, derTag(0x03, new Uint8Array([7, 0x80]))),
  ]);
  // ExtendedKeyUsage: TLS Web Server Auth + Client Auth
  const extEku = derSeq([
    derOid('2.5.29.37'),
    derTag(0x04, derSeq([derOid('1.3.6.1.5.5.7.3.1'), derOid('1.3.6.1.5.5.7.3.2')])),
  ]);

  const tbs = derSeq([
    derTag(0xa0, derTag(0x02, new Uint8Array([2]))), // v3
    derTag(0x02, new Uint8Array([0x01, 0x8f, 0x42, 0xc9, 0x10, 0x7b, 0x3e, 0x05])),
    ed25519Alg,
    issuer,
    validity,
    subject,
    spki,
    derTag(0xa3, derSeq([extSan, extBc, extKu, extEku])),
  ]);

  const fakeSig = new Uint8Array(65);
  fakeSig[0] = 0x00;
  for (let i = 1; i < 65; i += 1) fakeSig[i] = (i * 37 + 0x17) & 0xff;

  const certDer = derSeq([tbs, ed25519Alg, derTag(0x03, fakeSig)]);
  return toPemArmor('CERTIFICATE', certDer);
}

export function buildSampleCsrPem(): string {
  const ecAlg = derSeq([derOid('1.2.840.10045.2.1'), derOid('1.2.840.10045.3.1.7')]);
  const ecdsaSha256 = derSeq([derOid('1.2.840.10045.4.3.2')]);
  const subject = derDn([
    ['2.5.4.10', 'Pikbay Edge Gateway'],
    ['2.5.4.3', 'gw.example.ts.net'],
  ]);
  const fakeEcPoint = new Uint8Array(66);
  fakeEcPoint[0] = 0x00;
  fakeEcPoint[1] = 0x04;
  const spki = derSeq([ecAlg, derTag(0x03, fakeEcPoint)]);
  const sanExt = derSeq([
    derOid('2.5.29.17'),
    derTag(0x04, derSeq([derAsciiTag(0x82, 'gw.example.ts.net')])),
  ]);
  const extReqAttr = derSeq([
    derOid('1.2.840.113549.1.9.14'),
    derTag(0x31, derSeq([sanExt])),
  ]);
  const cri = derSeq([
    derTag(0x02, new Uint8Array([0])),
    subject,
    spki,
    derTag(0xa0, extReqAttr),
  ]);
  const sig = new Uint8Array(33);
  return toPemArmor('CERTIFICATE REQUEST', derSeq([cri, ecdsaSha256, derTag(0x03, sig)]));
}
