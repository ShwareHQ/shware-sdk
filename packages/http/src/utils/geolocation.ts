import { ipNetwork } from './ip-network';

export type Geolocation = {
  ip_address?: string;
  /**
   * The network `ip_address` belongs to, in CIDR notation: IPv4 as itself (`/32`), IPv6 by its
   * `/64` (`ipNetwork`). Devices behind one home or office connection share it.
   */
  ip_net?: string;
  city?: string;
  country?: string; // ISO 3166-1 alpha-2
  continent?: string;
  longitude?: number;
  latitude?: number;
  region?: string; //  ISO 3166-2
  metro_code?: string;
  postal_code?: string;
  time_zone?: string;
};

function toNumber(value: string | null): number | undefined {
  return value ? Number(value) : undefined;
}

/** Fills `ip_net` from `ip_address`, so every reader derives it the same way. */
function withNetwork(geo: Geolocation): Geolocation {
  return { ...geo, ip_net: ipNetwork(geo.ip_address) };
}

/**
 * `cf-connecting-ip` is always set by the Cloudflare edge and overwrites whatever the client sent,
 * so it is the only client IP header read here. `true-client-ip` is deliberately not read: the edge
 * sets it only on Enterprise zones with that feature enabled, and everywhere else it passes through
 * from the client untouched, so trusting it would let a client spoof its IP.
 *
 * reference: https://developers.cloudflare.com/fundamentals/reference/http-headers/
 */
function getClientIpFromCloudflare(r: Request): string | undefined {
  return r.headers.get('cf-connecting-ip') ?? undefined;
}

/** reference: https://developers.cloudflare.com/rules/transform/managed-transforms/reference/#add-visitor-location-headers */
export function getGeolocationFromCloudflare(r: Request): Geolocation {
  return withNetwork({
    ip_address: getClientIpFromCloudflare(r),
    city: r.headers.get('cf-ipcity') ?? undefined,
    country: r.headers.get('cf-ipcountry') ?? undefined,
    continent: r.headers.get('cf-ipcontinent') ?? undefined,
    longitude: toNumber(r.headers.get('cf-iplongitude')),
    latitude: toNumber(r.headers.get('cf-iplatitude')),
    region: r.headers.get('cf-region-code') ?? undefined,
    metro_code: r.headers.get('cf-metro-code') ?? undefined,
    postal_code: r.headers.get('cf-postal-code') ?? undefined,
    time_zone: r.headers.get('cf-timezone') ?? undefined,
  });
}

/** reference: https://github.com/vercel/vercel/blob/main/packages/functions/src/headers.ts */
export function getGeolocationFromVercel(r: Request): Geolocation {
  return withNetwork({
    ip_address: r.headers.get('x-real-ip') ?? undefined,
    city: r.headers.get('x-vercel-ip-city') ?? undefined,
    country: r.headers.get('x-vercel-ip-country') ?? undefined,
    continent: r.headers.get('x-vercel-ip-continent') ?? undefined,
    longitude: toNumber(r.headers.get('x-vercel-ip-longitude')),
    latitude: toNumber(r.headers.get('x-vercel-ip-latitude')),
    region: r.headers.get('x-vercel-ip-country-region') ?? undefined,
    postal_code: r.headers.get('x-vercel-ip-postal-code') ?? undefined,
  });
}

function stripPort(value: string | null): string | null {
  if (!value) return null;
  const i = value.lastIndexOf(':');
  return i !== -1 && /^\d+$/.test(value.slice(i + 1)) ? value.slice(0, i) : value;
}

/** reference: https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/adding-cloudfront-headers.html#cloudfront-headers-viewer-location */
export function getGeolocationFromCloudfront(r: Request): Geolocation {
  return withNetwork({
    ip_address: stripPort(r.headers.get('CloudFront-Viewer-Address')) ?? undefined,
    city: r.headers.get('CloudFront-Viewer-City') ?? undefined,
    country: r.headers.get('CloudFront-Viewer-Country') ?? undefined,
    longitude: toNumber(r.headers.get('CloudFront-Viewer-Longitude')),
    latitude: toNumber(r.headers.get('CloudFront-Viewer-Latitude')),
    region: r.headers.get('CloudFront-Viewer-Country-Region') ?? undefined,
    metro_code: r.headers.get('CloudFront-Viewer-Metro-Code') ?? undefined,
    postal_code: r.headers.get('CloudFront-Viewer-Postal-Code') ?? undefined,
    time_zone: r.headers.get('CloudFront-Viewer-Time-Zone') ?? undefined,
  });
}

export function getGeolocation(r: Request): Geolocation {
  if (r.headers.get('x-vercel-id')) return getGeolocationFromVercel(r);
  if (r.headers.get('cf-ray')) return getGeolocationFromCloudflare(r);
  return getGeolocationFromCloudfront(r);
}
