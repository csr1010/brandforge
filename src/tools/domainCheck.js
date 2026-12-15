import dns from 'node:dns/promises';

const RDAP_ENDPOINTS = {
  com: (domain) => `https://rdap.verisign.com/com/v1/domain/${domain}`,
  net: (domain) => `https://rdap.verisign.com/net/v1/domain/${domain}`,
  org: (domain) => `https://rdap.publicinterestregistry.org/rdap/domain/${domain}`,
  ai: (domain) => `https://rdap.nic.ai/domain/${domain}`,
  io: (domain) => `https://rdap.nic.io/domain/${domain}`,
  co: (domain) => `https://rdap.nic.co/domain/${domain}`,
  dev: (domain) => `https://rdap.nic.google/domain/${domain}`,
  app: (domain) => `https://rdap.nic.google/domain/${domain}`,
};

const DEFAULT_TLDS = ['com', 'ai', 'io', 'dev', 'co'];

/**
 * Sanitize a brand name into a valid DNS label.
 * @param {string} name
 */
export function toDomainLabel(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .replace(/^-+|-+$/g, '');
}

/**
 * Query RDAP for a single domain, falling back to rdap.org then DNS resolution.
 * @param {string} domain
 * @param {{ timeoutMs?: number }} [options]
 */
export async function checkSingleDomain(domain, options = {}) {
  const timeoutMs = options.timeoutMs ?? 4500;
  const parts = domain.toLowerCase().split('.');
  const tld = parts[parts.length - 1];
  const primaryUrl = RDAP_ENDPOINTS[tld]?.(domain) || `https://rdap.org/domain/${domain}`;

  try {
    const res = await fetch(primaryUrl, {
      headers: { Accept: 'application/rdap+json, application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status === 404) {
      // Cross-check DNS just in case a registry hides unregistered vs reserved domains
      const dnsHasRecords = await hasDnsRecords(domain);
      return {
        domain,
        tld,
        status: dnsHasRecords ? 'registered' : 'available',
        method: 'rdap',
        confidence: dnsHasRecords ? 'medium' : 'high',
      };
    }

    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      const events = Array.isArray(data.events) ? data.events : [];
      const expiry = events.find((e) => e.eventAction === 'expiration')?.eventDate || null;
      return {
        domain,
        tld,
        status: 'registered',
        method: 'rdap',
        confidence: 'high',
        expiresAt: expiry,
      };
    }
  } catch {
    // Fall through to DNS check
  }

  // DNS fallback when RDAP is unreachable or offline
  const dnsResult = await inspectDns(domain);
  return {
    domain,
    tld,
    status: dnsResult.status,
    method: 'dns-fallback',
    confidence: dnsResult.confidence,
    note: dnsResult.note,
  };
}

async function hasDnsRecords(domain) {
  try {
    await dns.resolveNs(domain);
    return true;
  } catch {
    try {
      await dns.resolve4(domain);
      return true;
    } catch {
      return false;
    }
  }
}

async function inspectDns(domain) {
  try {
    await dns.resolveNs(domain);
    return { status: 'registered', confidence: 'high', note: 'Active nameservers found' };
  } catch (err) {
    if (err?.code === 'ENOTFOUND' || err?.code === 'ENODATA') {
      try {
        await dns.resolve4(domain);
        return { status: 'registered', confidence: 'medium', note: 'A record found' };
      } catch (err2) {
        if (err2?.code === 'ENOTFOUND') {
          return {
            status: 'available',
            confidence: 'medium',
            note: 'No DNS records (RDAP unavailable; verify at registrar)',
          };
        }
      }
    }
    return {
      status: 'uncertain',
      confidence: 'low',
      note: `Network/DNS check inconclusive (${err?.code || 'offline'})`,
    };
  }
}

/**
 * Check availability across multiple TLDs for a candidate brand name.
 * @param {string} brandName
 * @param {{ tlds?: string[], timeoutMs?: number }} [options]
 */
export async function checkDomainAvailability(brandName, options = {}) {
  const label = toDomainLabel(brandName);
  const rawTlds = Array.isArray(options.tlds) ? options.tlds : DEFAULT_TLDS;
  const tlds = rawTlds.map((t) => t.replace(/^\./, '').toLowerCase()).filter(Boolean);

  if (!label || tlds.length === 0) {
    return { brandName, label, results: [], summary: { comAvailable: false, availableTlds: [] } };
  }

  const results = await Promise.all(
    tlds.map((tld) => checkSingleDomain(`${label}.${tld}`, { timeoutMs: options.timeoutMs }))
  );

  const availableTlds = results.filter((r) => r.status === 'available').map((r) => r.tld);
  const comEntry = results.find((r) => r.tld === 'com');

  return {
    brandName,
    label,
    results,
    summary: {
      comAvailable: comEntry?.status === 'available',
      comStatus: comEntry?.status || 'unchecked',
      availableTlds,
      takenTlds: results.filter((r) => r.status === 'registered').map((r) => r.tld),
    },
  };
}
