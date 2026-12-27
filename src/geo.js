import { config } from './config.js';

export const CITY_CENTRES = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

const rad = (deg) => (deg * Math.PI) / 180;

export function distanceKm(a, b) {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

// Riders average 20 km/h in city traffic, i.e. 3 minutes per km.
export const travelMinutes = (a, b) => Math.ceil(distanceKm(a, b) * 3);

export function isOpen(restaurant, now = new Date()) {
  if (!restaurant.is_open) return false;
  if (!config.enforceHours) return true;
  const time = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  const [from, to] = restaurant.open_hours.split('-');
  return from <= to ? time >= from && time < to : time >= from || time < to; // second case spans midnight
}
