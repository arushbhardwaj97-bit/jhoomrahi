/**
 * Optional official Google Places API (New) provider.
 * Strictly honors Terms of Service — no scraping.
 * Uses timeout + exponential backoff retries for transient upstream failures.
 * When GOOGLE_MAPS_API_KEY is not configured, returns null so callers clearly
 * serve labeled curated seed/demo records (`isDemoData: true`, `dataSource: 'curated_seed'`).
 */

const { fetchWithRetry } = require('./httpClient');
const { googlePlacesBreaker } = require('./circuitBreaker');

const PLACES_SEARCH_URL = 'https://places.googleapis.com/v1/places:searchText';

function isGooglePlacesConfigured() {
  return Boolean(process.env.GOOGLE_MAPS_API_KEY && process.env.GOOGLE_MAPS_API_KEY.trim());
}

/**
 * Queries Google Places Text Search (New) API for legitimate place metadata.
 * @param {{ textQuery: string, maxResultCount?: number, locationBias?: { lat: number, lng: number, radiusMeters?: number } }} params
 * @param {typeof fetch} [fetchImpl=global.fetch]
 * @returns {Promise<Array|null>} Normalized place records with provenance, or null if unavailable.
 */
async function fetchPlacesFromGoogle(params, fetchImpl = global.fetch) {
  if (!isGooglePlacesConfigured() || typeof fetchImpl !== 'function') {
    return null;
  }

  const body = {
    textQuery: params.textQuery,
    maxResultCount: Math.min(20, Math.max(1, Number(params.maxResultCount) || 10)),
  };

  if (params.locationBias && Number.isFinite(params.locationBias.lat) && Number.isFinite(params.locationBias.lng)) {
    body.locationBias = {
      circle: {
        center: {
          latitude: params.locationBias.lat,
          longitude: params.locationBias.lng,
        },
        radius: Number(params.locationBias.radiusMeters) || 8000,
      },
    };
  }

  const response = await googlePlacesBreaker.execute(() =>
    fetchWithRetry(
      PLACES_SEARCH_URL,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': process.env.GOOGLE_MAPS_API_KEY.trim(),
          'X-Goog-FieldMask':
            'places.id,places.displayName,places.formattedAddress,places.location,places.rating,places.userRatingCount,places.regularOpeningHours,places.priceLevel',
        },
        body: JSON.stringify(body),
      },
      {
        timeoutMs: Number(process.env.GOOGLE_PLACES_TIMEOUT_MS) || 6000,
        retries: 2,
        baseDelayMs: 250,
        fetchImpl,
      }
    ),
    {
      fallback: () => null,
    }
  );

  if (!response) {
    return null;
  }

  if (!response.ok) {
    throw new Error(`Google Places API returned status ${response.status}`);
  }

  const payload = await response.json();
  const now = new Date();
  const rawPlaces = Array.isArray(payload?.places) ? payload.places : [];

  return rawPlaces.map((p) => ({
    externalPlaceId: p.id || null,
    name: p.displayName?.text || 'Unnamed Place',
    address: p.formattedAddress || null,
    latitude: p.location?.latitude ?? null,
    longitude: p.location?.longitude ?? null,
    ratingPct: p.rating ? Math.round((p.rating / 5) * 100) : null,
    reviewCount: Number(p.userRatingCount) || 0,
    timings: Array.isArray(p.regularOpeningHours?.weekdayDescriptions)
      ? p.regularOpeningHours.weekdayDescriptions[0] || null
      : null,
    dataSource: 'google_places',
    isDemoData: false,
    lastVerifiedAt: now,
  }));
}

module.exports = {
  isGooglePlacesConfigured,
  fetchPlacesFromGoogle,
};
