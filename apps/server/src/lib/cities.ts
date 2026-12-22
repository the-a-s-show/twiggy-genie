import { prisma } from "./prisma.js";

/** Default city-centre coordinates. Keys are lower-case. */
export const CITY_COORDS: Record<string, { lat: number; lng: number }> = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  bangalore: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  bombay: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6139, lng: 77.209 },
  "new delhi": { lat: 28.6139, lng: 77.209 },
  gurugram: { lat: 28.4595, lng: 77.0266 },
  gurgaon: { lat: 28.4595, lng: 77.0266 },
  noida: { lat: 28.5355, lng: 77.391 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  madras: { lat: 13.0827, lng: 80.2707 },
  kolkata: { lat: 22.5726, lng: 88.3639 },
  calcutta: { lat: 22.5726, lng: 88.3639 },
  pune: { lat: 18.5204, lng: 73.8567 },
  ahmedabad: { lat: 23.0225, lng: 72.5714 },
  jaipur: { lat: 26.9124, lng: 75.7873 },
  lucknow: { lat: 26.8467, lng: 80.9462 },
  chandigarh: { lat: 30.7333, lng: 76.7794 },
  kochi: { lat: 9.9312, lng: 76.2673 },
  indore: { lat: 22.7196, lng: 75.8577 },
  surat: { lat: 21.1702, lng: 72.8311 },
  goa: { lat: 15.4909, lng: 73.8278 },
};

/**
 * Resolve default coordinates for a city. Falls back to the centroid of
 * known restaurants in that city (so cities from the dataset work without
 * editing this table), and finally to null.
 */
export async function resolveCityCoords(city: string): Promise<{ lat: number | null; lng: number | null }> {
  const key = city.trim().toLowerCase();
  const known = CITY_COORDS[key];
  if (known) return known;

  const restaurants = await prisma.restaurant.findMany({
    select: { city: true, lat: true, lng: true },
  });
  const inCity = restaurants.filter((r) => r.city.trim().toLowerCase() === key);
  if (inCity.length > 0) {
    const lat = inCity.reduce((s, r) => s + r.lat, 0) / inCity.length;
    const lng = inCity.reduce((s, r) => s + r.lng, 0) / inCity.length;
    return { lat, lng };
  }
  return { lat: null, lng: null };
}
