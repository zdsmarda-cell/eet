import crypto from 'node:crypto';
import forge from 'node-forge';
import { CERT_ENCRYPTION_KEY } from './auth.ts';

export interface StoredCertificateSecret {
  rawBase64: string;
  passphrase: string;
}

export interface ParsedRegisterCertificate {
  certificateDerBase64: string;
  privateKeyPem: string;
  fingerprintSha256: string;
  subjectCn: string;
  issuerCn: string;
  validFrom: string;
  validTo: string;
}

export interface EetV4ParsedResponse {
  ok: boolean;
  pok?: string;
  test?: boolean;
  uuidZpravy?: string;
  datPrij?: string;
  datOdmit?: string;
  errorCode?: number;
  errorMessage?: string;
  warnings: Array<{ code: number; message: string }>;
  soapFault?: string;
}

export function encryptCertificatePayload(rawBase64: string, passphrase: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', CERT_ENCRYPTION_KEY, iv);
  const payload = JSON.stringify({
    data: rawBase64,
    passphrase,
    hasPass: Boolean(passphrase),
  });
  const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptCertificatePayload(blob: string | null | undefined): StoredCertificateSecret | null {
  if (!blob) return null;
  const parts = blob.split(':');
  if (parts.length !== 3) return null;
  try {
    const [ivHex, tagHex, encHex] = parts;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      CERT_ENCRYPTION_KEY,
      Buffer.from(ivHex, 'hex')
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(encHex, 'hex')),
      decipher.final(),
    ]).toString('utf8');
    const parsed = JSON.parse(decrypted) as {
      data?: string;
      passphrase?: string;
    };
    if (!parsed.data || typeof parsed.data !== 'string') return null;
    return {
      rawBase64: parsed.data,
      passphrase: typeof parsed.passphrase === 'string' ? parsed.passphrase : '',
    };
  } catch {
    return null;
  }
}

function getCommonName(attrs: forge.pki.CertificateField[]): string {
  const cn = attrs.find((a) => a.shortName === 'CN' || a.name === 'commonName');
  if (cn && typeof cn.value === 'string') return cn.value;
  const org = attrs.find((a) => a.shortName === 'O' || a.name === 'organizationName');
  if (org && typeof org.value === 'string') return org.value;
  return '';
}

function parsePemCertificate(pemText: string, passphrase: string): ParsedRegisterCertificate {
  const certMatch = pemText.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/);
  if (!certMatch) {
    throw new Error('Soubor PEM neobsahuje platný X.509 certifikát.');
  }

  let privateKeyPem: string;
  try {
    const keyObj = crypto.createPrivateKey({
      key: pemText,
      format: 'pem',
      passphrase: passphrase || undefined,
    });
    privateKeyPem = keyObj.export({ type: 'pkcs8', format: 'pem' }).toString();
  } catch {
    throw new Error(
      'Soubor PEM neobsahuje platný privátní klíč nebo bylo zadáno nesprávné heslo ke klíči.'
    );
  }

  let cert: forge.pki.Certificate;
  try {
    cert = forge.pki.certificateFromPem(certMatch[0]);
  } catch {
    throw new Error('Nepodařilo se načíst X.509 certifikát ze souboru PEM.');
  }

  const derBytes = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes();
  const derBuf = Buffer.from(derBytes, 'binary');

  return {
    certificateDerBase64: derBuf.toString('base64'),
    privateKeyPem,
    fingerprintSha256: crypto.createHash('sha256').update(derBuf).digest('hex'),
    subjectCn: getCommonName(cert.subject.attributes),
    issuerCn: getCommonName(cert.issuer.attributes),
    validFrom: cert.validity.notBefore.toISOString(),
    validTo: cert.validity.notAfter.toISOString(),
  };
}

function parsePkcs12Certificate(rawBuf: Buffer, passphrase: string): ParsedRegisterCertificate {
  let p12: forge.pkcs12.Pkcs12Pfx;
  try {
    const p12Der = forge.util.createBuffer(rawBuf.toString('binary'), 'raw');
    const p12Asn1 = forge.asn1.fromDer(p12Der, false);
    p12 = forge.pkcs12.pkcs12FromAsn1(p12Asn1, false, passphrase);
  } catch (err) {
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    if (msg.includes('mac') || msg.includes('password') || msg.includes('invalid')) {
      throw new Error(
        'Nepodařilo se odemknout certifikát (.p12 / .pfx) — zkontrolujte zadané heslo k certifikátu.'
      );
    }
    throw new Error(
      'Soubor není platný PKCS#12 certifikát (.p12 / .pfx) nebo bylo zadáno nesprávné heslo.'
    );
  }

  // Extract private key (try pkcs8ShroudedKeyBag first, then keyBag)
  const shroudedBags =
    p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[
      forge.pki.oids.pkcs8ShroudedKeyBag
    ] ?? [];
  const plainKeyBags =
    p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? [];
  const allKeyBags = [...shroudedBags, ...plainKeyBags].filter((b) => Boolean(b?.key));

  if (allKeyBags.length === 0 || !allKeyBags[0].key) {
    throw new Error('Certifikát (.p12 / .pfx) neobsahuje privátní klíč pro podpis EET zpráv.');
  }

  const keyBag = allKeyBags[0];
  const privateKey = keyBag.key!;
  const keyLocalId = keyBag.attributes?.localKeyId?.[0];

  // Extract matching leaf certificate (prefer matching localKeyId, fallback to non-CA cert, then first cert)
  const certBags = (
    p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? []
  ).filter((b) => Boolean(b?.cert));

  if (certBags.length === 0) {
    throw new Error('Certifikát (.p12 / .pfx) neobsahuje veřejný X.509 certifikát.');
  }

  let selectedCert = certBags[0].cert!;
  if (keyLocalId) {
    const matched = certBags.find((b) => b.attributes?.localKeyId?.[0] === keyLocalId);
    if (matched?.cert) {
      selectedCert = matched.cert;
    }
  } else if (certBags.length > 1) {
    // Prefer leaf (non-CA) certificate
    const leaf = certBags.find((b) => {
      const bc = b.cert?.getExtension('basicConstraints') as { cA?: boolean } | null;
      return !bc?.cA;
    });
    if (leaf?.cert) selectedCert = leaf.cert;
  }

  const privateKeyPem = forge.pki.privateKeyToPem(privateKey);
  const derBytes = forge.asn1.toDer(forge.pki.certificateToAsn1(selectedCert)).getBytes();
  const derBuf = Buffer.from(derBytes, 'binary');

  // Verify the private key can actually sign with Node crypto
  try {
    const testSign = crypto.createSign('RSA-SHA256');
    testSign.update('eet-verify');
    testSign.sign(privateKeyPem);
  } catch {
    throw new Error('Privátní klíč v certifikátu nepodporuje požadovaný podpis RSA-SHA256.');
  }

  return {
    certificateDerBase64: derBuf.toString('base64'),
    privateKeyPem,
    fingerprintSha256: crypto.createHash('sha256').update(derBuf).digest('hex'),
    subjectCn: getCommonName(selectedCert.subject.attributes),
    issuerCn: getCommonName(selectedCert.issuer.attributes),
    validFrom: selectedCert.validity.notBefore.toISOString(),
    validTo: selectedCert.validity.notAfter.toISOString(),
  };
}

export function parseRegisterCertificate(
  rawBase64: string,
  passphrase: string
): ParsedRegisterCertificate {
  const cleanB64 = rawBase64.replace(/\s+/g, '');
  if (!cleanB64) {
    throw new Error('Soubor certifikátu je prázdný.');
  }
  const rawBuf = Buffer.from(cleanB64, 'base64');
  if (rawBuf.length === 0) {
    throw new Error('Soubor certifikátu nelze dekódovat.');
  }
  if (rawBuf.length > 1_048_576) {
    throw new Error('Soubor certifikátu přesahuje maximální velikost 1 MB.');
  }

  const asUtf8 = rawBuf.toString('utf8');
  if (asUtf8.includes('-----BEGIN ')) {
    return parsePemCertificate(asUtf8, passphrase);
  }
  return parsePkcs12Certificate(rawBuf, passphrase);
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Formats an ISO date into strict EET v4.1 XSD dateTime format:
 * \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(Z|[+\-]\d\d:\d\d) — NO fractional seconds.
 */
export function formatEetDateTime(input: Date | string): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  const safe = Number.isNaN(d.getTime()) ? new Date() : d;
  return safe.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export interface EetV4RequestFields {
  uuidZpravy: string;
  datOdesl: string;
  prvniZaslani: boolean;
  overeni?: boolean;
  eicPopl: string;
  idJednotky: string;
  idPokl: string;
  poradCis: string;
  datTrzby: string;
  celkTrzba: string;
}

/**
 * Builds an EET 2.0 (v4.1) SOAP 1.1 Envelope signed with WS-Security 1.1
 * (BinarySecurityToken + Exclusive XML Canonicalization + RSA-SHA256).
 *
 * All elements and attributes in the canonicalized Body and SignedInfo strictly
 * conform to W3C Exclusive XML Canonicalization (http://www.w3.org/2001/10/xml-exc-c14n#).
 */
export function buildSignedEetV4SoapEnvelope(params: {
  fields: EetV4RequestFields;
  certificate: ParsedRegisterCertificate;
}): { soapEnvelopeXml: string; bodyTrzbaXml: string } {
  const { fields, certificate } = params;

  const bodyId = `id-${crypto.randomUUID().replace(/-/g, '')}`;
  const tokenId = `X509-${crypto.randomUUID().replace(/-/g, '')}`;
  const sigId = `SIG-${crypto.randomUUID().replace(/-/g, '')}`;
  const kiId = `KI-${crypto.randomUUID().replace(/-/g, '')}`;
  const strId = `STR-${crypto.randomUUID().replace(/-/g, '')}`;

  // Attributes on Hlavicka sorted strictly lexicographically for Exclusive C14N:
  // dat_odesl, [overeni], prvni_zaslani, uuid_zpravy
  const hlavickaAttrs: Array<[string, string]> = [
    ['dat_odesl', fields.datOdesl],
    ...(fields.overeni !== undefined ? [['overeni', fields.overeni ? 'true' : 'false'] as [string, string]] : []),
    ['prvni_zaslani', fields.prvniZaslani ? 'true' : 'false'],
    ['uuid_zpravy', fields.uuidZpravy],
  ];
  hlavickaAttrs.sort((a, b) => a[0].localeCompare(b[0]));

  // Attributes on Data sorted strictly lexicographically for Exclusive C14N:
  // celk_trzba, dat_trzby, eic_popl, id_jednotky, id_pokl, porad_cis
  const dataAttrs: Array<[string, string]> = [
    ['celk_trzba', fields.celkTrzba],
    ['dat_trzby', fields.datTrzby],
    ['eic_popl', fields.eicPopl],
    ['id_jednotky', fields.idJednotky],
    ['id_pokl', fields.idPokl],
    ['porad_cis', fields.poradCis],
  ];
  dataAttrs.sort((a, b) => a[0].localeCompare(b[0]));

  const renderAttrs = (list: Array<[string, string]>) =>
    list.map(([k, v]) => `${k}="${xmlEscape(v)}"`).join(' ');

  const bodyTrzbaXml =
    `<Trzba xmlns="http://fs.gov.cz/eet/schema/v4">` +
      `<Hlavicka ${renderAttrs(hlavickaAttrs)}></Hlavicka>` +
      `<Data ${renderAttrs(dataAttrs)}></Data>` +
    `</Trzba>`;

  // Canonical Exclusive C14N form of <soap:Body>
  const bodyC14n =
    `<soap:Body xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:wsu="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd" wsu:Id="${bodyId}">` +
      bodyTrzbaXml +
    `</soap:Body>`;

  const bodyDigest = crypto.createHash('sha256').update(bodyC14n, 'utf8').digest('base64');

  // Canonical Exclusive C14N form of <ds:SignedInfo>
  const signedInfoC14n =
    `<ds:SignedInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">` +
      `<ds:CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"></ds:CanonicalizationMethod>` +
      `<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"></ds:SignatureMethod>` +
      `<ds:Reference URI="#${bodyId}">` +
        `<ds:Transforms>` +
          `<ds:Transform Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"></ds:Transform>` +
        `</ds:Transforms>` +
        `<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"></ds:DigestMethod>` +
        `<ds:DigestValue>${bodyDigest}</ds:DigestValue>` +
      `</ds:Reference>` +
    `</ds:SignedInfo>`;

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signedInfoC14n, 'utf8');
  const signatureValue = signer.sign(certificate.privateKeyPem, 'base64');

  const soapEnvelopeXml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">` +
      `<soap:Header>` +
        `<wsse:Security xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd" xmlns:wsu="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd" soap:mustUnderstand="1">` +
          `<wsse:BinarySecurityToken EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary" ValueType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-x509-token-profile-1.0#X509v3" wsu:Id="${tokenId}">${certificate.certificateDerBase64}</wsse:BinarySecurityToken>` +
          `<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#" Id="${sigId}">` +
            signedInfoC14n +
            `<ds:SignatureValue>${signatureValue}</ds:SignatureValue>` +
            `<ds:KeyInfo Id="${kiId}">` +
              `<wsse:SecurityTokenReference wsu:Id="${strId}">` +
                `<wsse:Reference URI="#${tokenId}" ValueType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-x509-token-profile-1.0#X509v3"></wsse:Reference>` +
              `</wsse:SecurityTokenReference>` +
            `</ds:KeyInfo>` +
          `</ds:Signature>` +
        `</wsse:Security>` +
      `</soap:Header>` +
      bodyC14n +
    `</soap:Envelope>`;

  return { soapEnvelopeXml, bodyTrzbaXml };
}

function xmlUnescape(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function readAttr(tagAttrs: string, attrName: string): string | undefined {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*"([^"]*)"`);
  const m = tagAttrs.match(re);
  return m ? xmlUnescape(m[1]) : undefined;
}

/**
 * Safely parses EET v4.1 SOAP <Odpoved> XML without using an external-entity XML parser (prevents XXE).
 */
export function parseEetV4SoapResponse(xmlText: string): EetV4ParsedResponse {
  const warnings: Array<{ code: number; message: string }> = [];

  // Extract <Varovani kod_varov="...">...</Varovani>
  const warnRe = /<(?:[a-zA-Z0-9_-]+:)?Varovani\b([^>]*)>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?Varovani>/g;
  let warnMatch: RegExpExecArray | null;
  while ((warnMatch = warnRe.exec(xmlText)) !== null) {
    const codeStr = readAttr(warnMatch[1], 'kod_varov');
    const code = codeStr ? Number(codeStr) : 0;
    const message = xmlUnescape(warnMatch[2].trim());
    warnings.push({ code: Number.isFinite(code) ? code : 0, message });
  }

  // Extract <Hlavicka .../>
  const headMatch = xmlText.match(/<(?:[a-zA-Z0-9_-]+:)?Hlavicka\b([^>]*)\/?>/);
  const uuidZpravy = headMatch ? readAttr(headMatch[1], 'uuid_zpravy') : undefined;
  const datPrij = headMatch ? readAttr(headMatch[1], 'dat_prij') : undefined;
  const datOdmit = headMatch ? readAttr(headMatch[1], 'dat_odmit') : undefined;

  // Check for <Potvrzeni pok="..." test="..."/>
  const potvrzeniMatch = xmlText.match(/<(?:[a-zA-Z0-9_-]+:)?Potvrzeni\b([^>]*)\/?>/);
  if (potvrzeniMatch) {
    const pok = readAttr(potvrzeniMatch[1], 'pok');
    const testAttr = readAttr(potvrzeniMatch[1], 'test');
    if (pok) {
      return {
        ok: true,
        pok,
        test: testAttr === 'true',
        uuidZpravy,
        datPrij,
        warnings,
      };
    }
  }

  // Check for <Chyba kod="..." test="...">text</Chyba>
  const chybaMatch = xmlText.match(
    /<(?:[a-zA-Z0-9_-]+:)?Chyba\b([^>]*)>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?Chyba>/
  );
  if (chybaMatch) {
    const kodStr = readAttr(chybaMatch[1], 'kod');
    const testAttr = readAttr(chybaMatch[1], 'test');
    const errorCode = kodStr !== undefined ? Number(kodStr) : undefined;
    const errorMessage = xmlUnescape(chybaMatch[2].trim());
    return {
      ok: errorCode === 0,
      test: testAttr === 'true',
      uuidZpravy,
      datPrij,
      datOdmit,
      errorCode: Number.isFinite(errorCode) ? errorCode : undefined,
      errorMessage: errorMessage || `Chyba EET (kód ${kodStr ?? 'neznámý'}).`,
      warnings,
    };
  }

  // Check for SOAP Fault
  const faultMatch = xmlText.match(/<faultstring[^>]*>([\s\S]*?)<\/faultstring>/i);
  if (faultMatch) {
    const soapFault = xmlUnescape(faultMatch[1].trim());
    return {
      ok: false,
      soapFault,
      errorMessage: `SOAP chyba serveru EET: ${soapFault}`,
      warnings,
    };
  }

  return {
    ok: false,
    errorMessage: 'Server Finanční správy vrátil neočekávanou odpověď bez potvrzení POK.',
    warnings,
  };
}
