export type LocationFailure = "permission" | "unavailable";

export type WeatherRegion = { name: string; latitude: number; longitude: number; nx?: number; ny?: number };

type WeatherLocation = { source: "mac" } | { source: "fallback"; reason: LocationFailure };

export type Weather = { status: "ready"; location: WeatherLocation; temperature: number; code: number | null }
  | { status: "weatherUnavailable"; location: WeatherLocation }
  | { status: "regionRequired"; reason: LocationFailure }
  | { status: "keyRequired"; reason: "missing" | "invalid" };
