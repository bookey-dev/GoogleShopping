import crypto from "node:crypto";

export function nowIso() {
  return new Date().toISOString();
}

export function normalizeSpace(value: unknown) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

export function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function nullableString(value: unknown): string | null {
  const normalized = normalizeSpace(value);
  return normalized ? normalized : null;
}

export function stableHash(input: string) {
  return crypto.createHash("sha256").update(input).digest("hex").slice(0, 24);
}

export function parseJsonArray(value: unknown): string[] {
  if (!value) return [];
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      return value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    }
  }
  return [];
}

export function toJsonArray(value: unknown) {
  if (Array.isArray(value)) {
    return JSON.stringify(value.map((item) => normalizeSpace(item)).filter(Boolean));
  }
  if (typeof value === "string") {
    return JSON.stringify(
      value
        .split(",")
        .map((item) => normalizeSpace(item))
        .filter(Boolean)
    );
  }
  return "[]";
}

export function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

export function parsePositiveInt(value: unknown, fallback: number, max = 500) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.floor(parsed), max);
}

export function parseNullableFilterNumber(value: unknown) {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
