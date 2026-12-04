// lib/utils/uuid.ts
// A UUID as Postgres writes it. An id taken from an address, a header or a public request is checked with this before
// it is looked up, so nothing else reaches the database.
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID_PATTERN.test(value);
