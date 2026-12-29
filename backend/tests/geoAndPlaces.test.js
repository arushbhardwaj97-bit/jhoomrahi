const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateDistanceKm, isValidLatLng } = require('../src/utils/geo');
const { isGooglePlacesConfigured, fetchPlacesFromGoogle } = require('../src/utils/placesProvider');

test('calculateDistanceKm computes accurate Haversine distances', () => {
  // Same point => 0 km
  assert.equal(calculateDistanceKm(12.9121, 77.6446, 12.9121, 77.6446), 0);

  // HSR Layout to Christ University Central Campus (Bengaluru) ~ 4.5 - 5.5 km
  const km = calculateDistanceKm(12.9121, 77.6446, 12.9344, 77.6062);
  assert.ok(km >= 4 && km <= 6, `Expected ~4.8 km, got ${km}`);

  // Missing/invalid coordinates return null (regression: null/empty must NOT coerce to 0)
  assert.equal(calculateDistanceKm(null, 77.6, 12.9, 77.6), null);
  assert.equal(calculateDistanceKm('', 77.6, 12.9, 77.6), null);
  assert.equal(calculateDistanceKm(NaN, 77.6, 12.9, 77.6), null);
});

test('isValidLatLng validates bounds properly', () => {
  assert.equal(isValidLatLng(28.6139, 77.209), true);
  assert.equal(isValidLatLng(-90, 180), true);
  assert.equal(isValidLatLng(91, 77), false);
  assert.equal(isValidLatLng(28, 181), false);
  assert.equal(isValidLatLng(null, null), false);
  assert.equal(isValidLatLng('', ''), false);
  assert.equal(isValidLatLng(undefined, undefined), false);
});

test('Google Places provider returns null cleanly when API key is missing', async () => {
  const prev = process.env.GOOGLE_MAPS_API_KEY;
  delete process.env.GOOGLE_MAPS_API_KEY;
  try {
    assert.equal(isGooglePlacesConfigured(), false);
    const result = await fetchPlacesFromGoogle({ textQuery: 'PG in Bengaluru' });
    assert.equal(result, null);
  } finally {
    if (prev !== undefined) process.env.GOOGLE_MAPS_API_KEY = prev;
  }
});

test('Google Places provider tags live responses with provenance metadata', async () => {
  const prev = process.env.GOOGLE_MAPS_API_KEY;
  process.env.GOOGLE_MAPS_API_KEY = 'test-key-mock';
  try {
    const fakeFetch = async () => ({
      ok: true,
      json: async () => ({
        places: [
          {
            id: 'gplace-1',
            displayName: { text: 'Test Cafe' },
            formattedAddress: 'HSR Layout, Bengaluru',
            location: { latitude: 12.91, longitude: 77.64 },
            rating: 4.5,
            userRatingCount: 120,
          },
        ],
      }),
    });

    const places = await fetchPlacesFromGoogle({ textQuery: 'cafe HSR' }, fakeFetch);
    assert.equal(places.length, 1);
    assert.equal(places[0].externalPlaceId, 'gplace-1');
    assert.equal(places[0].dataSource, 'google_places');
    assert.equal(places[0].isDemoData, false);
    assert.equal(places[0].ratingPct, 90);
    assert.ok(places[0].lastVerifiedAt instanceof Date);
  } finally {
    if (prev === undefined) delete process.env.GOOGLE_MAPS_API_KEY;
    else process.env.GOOGLE_MAPS_API_KEY = prev;
  }
});
