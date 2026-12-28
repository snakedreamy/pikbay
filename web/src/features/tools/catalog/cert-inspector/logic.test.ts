import { describe, expect, it } from 'vitest';
import {
  buildSampleCsrPem,
  buildSampleHomelabCertPem,
  inspectCertificateBinary,
  inspectCertificateInput,
} from './logic';

describe('cert-inspector logic', () => {
  it('parses X.509 v3 Ed25519 certificate DNS/IPv4/IPv6 SANs, usages, validity, and fingerprints', () => {
    const pem = buildSampleHomelabCertPem();
    const fixedNow = Date.UTC(2026, 11, 28);
    const res = inspectCertificateInput(pem, fixedNow);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.documents).toHaveLength(1);

    const doc = res.documents[0]!;
    expect(doc.kind).toBe('certificate');
    expect(doc.version).toBe(3);
    expect(doc.subjectCn).toBe('pikbay.example.ts.net');
    expect(doc.issuerCn).toBe('Homelab Root Authority');
    expect(doc.isSelfIssued).toBe(false);
    expect(doc.publicKeyDetail).toBe('Ed25519 (256-bit)');
    expect(doc.signatureAlgorithm).toBe('Ed25519');
    expect(doc.validityState).toBe('valid');
    expect(doc.isCa).toBe(false);
    expect(doc.sans).toEqual([
      { kind: 'DNS', value: 'pikbay.example.ts.net' },
      { kind: 'DNS', value: '*.example.ts.net' },
      { kind: 'IP', value: '10.24.8.10' },
      { kind: 'IP', value: 'fd7a:115c:a1e0::10' },
    ]);
    expect(doc.keyUsages).toEqual(['Digital Signature']);
    expect(doc.extKeyUsages).toEqual(['TLS Web Server Auth', 'TLS Web Client Auth']);
    expect(doc.sha256Fingerprint).toMatch(/^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/);
    expect(doc.sha1Fingerprint).toMatch(/^[0-9A-F]{2}(?::[0-9A-F]{2}){19}$/);
  });

  it('detects expiring-soon and expired certificate states accurately', () => {
    const pem = buildSampleHomelabCertPem(); // valid until 2029-01-01T00:00:00Z
    const tenDaysBeforeExpiry = Date.UTC(2028, 11, 22);
    const soon = inspectCertificateInput(pem, tenDaysBeforeExpiry);
    expect(soon.ok && soon.documents[0]?.validityState).toBe('expiring_soon');

    const afterExpiry = Date.UTC(2029, 2, 1);
    const expired = inspectCertificateInput(pem, afterExpiry);
    expect(expired.ok && expired.documents[0]?.validityState).toBe('expired');
  });

  it('parses PKCS#10 Certificate Signing Requests (CSR) and extensionRequest SANs', () => {
    const csrPem = buildSampleCsrPem();
    const res = inspectCertificateInput(csrPem);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const csr = res.documents[0]!;
    expect(csr.kind).toBe('csr');
    expect(csr.subjectCn).toBe('gw.example.ts.net');
    expect(csr.publicKeyDetail).toBe('ECDSA P-256 (prime256v1)');
    expect(csr.signatureAlgorithm).toBe('ECDSA-with-SHA256');
    expect(csr.sans).toEqual([{ kind: 'DNS', value: 'gw.example.ts.net' }]);
  });

  it('parses multi-block PEM bundles and raw binary DER inputs while rejecting garbage', () => {
    const bundle = `${buildSampleHomelabCertPem()}\n${buildSampleCsrPem()}`;
    const res = inspectCertificateInput(bundle);
    expect(res.ok && res.documents).toHaveLength(2);

    // Strip PEM headers to raw DER bytes and verify binary DER inspection
    const pem = buildSampleHomelabCertPem();
    const b64 = pem.replace(/-----.*?-----/g, '').replace(/\s+/g, '');
    const rawDer = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const binRes = inspectCertificateBinary(rawDer);
    expect(binRes.ok && binRes.documents[0]?.subjectCn).toBe('pikbay.example.ts.net');

    expect(inspectCertificateInput('')).toEqual({ ok: false, error: 'empty' });
    expect(inspectCertificateInput('not-a-valid-pem!!')).toEqual({
      ok: false,
      error: 'invalid_pem_or_der',
    });
    expect(inspectCertificateBinary(new Uint8Array([0x30, 0x05, 0x02]))).toEqual({
      ok: false,
      error: 'unsupported_asn1',
    });
  });
});
