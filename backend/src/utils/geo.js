/**
 * Geospatial utilities for distance computation (Haversine formula).
 */

const EARTH_RADIUS_KM = 6371;

const toRadians = (deg) => (deg * Math.PI) / 180;

function parseStrictCoord(value) {
  if (value === null || value === undefined || value === '') return NaN;
  return Number(value);
}

/**
 * Computes great-circle distance in kilometers between two lat/lng coordinates.
 * Returns null if any coordinate is missing or non-numeric.
 */
function calculateDistanceKm(lat1, lng1, lat2, lng2) {
  const nums = [lat1, lng1, lat2, lng2].map(parseStrictCoord);
  if (nums.some((n) => !Number.isFinite(n))) return null;

  const [aLat, aLng, bLat, bLng] = nums;
  const dLat = toRadians(bLat - aLat);
  const dLng = toRadians(bLng - aLng);

  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLng = Math.sin(dLng / 2);

  const h =
    sinHalfLat * sinHalfLat +
    Math.cos(toRadians(aLat)) * Math.cos(toRadians(bLat)) * sinHalfLng * sinHalfLng;

  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return Math.round(EARTH_RADIUS_KM * c * 10) / 10;
}

/**
 * Validates lat/lng bounds.
 */
function isValidLatLng(lat, lng) {
  const nLat = parseStrictCoord(lat);
  const nLng = parseStrictCoord(lng);
  return (
    Number.isFinite(nLat) &&
    Number.isFinite(nLng) &&
    nLat >= -90 &&
    nLat <= 90 &&
    nLng >= -180 &&
    nLng <= 180
  );
}

module.exports = {
  calculateDistanceKm,
  isValidLatLng,
};
