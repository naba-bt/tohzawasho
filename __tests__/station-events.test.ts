import { describe, expect, it } from "vitest";
import { parseStationEvent } from "@/lib/realtime/stationEvents";

describe("parseStationEvent", () => {
  it("reads the ids the outbox sends and nothing else", () => {
    const event = parseStationEvent(
      JSON.stringify({ id: "batch_ready:1", kind: "batch_ready", business_id: "b", station: "kitchen", batch_id: "x", dish: "Pork Momo" }),
    );
    expect(event).toEqual({ id: "batch_ready:1", kind: "batch_ready", businessId: "b", station: "kitchen", batchId: "x" });
  });

  it("allows an event for the whole restaurant (no station, no batch)", () => {
    expect(parseStationEvent(JSON.stringify({ id: "e", kind: "request", business_id: "b", station: null }))).toEqual({
      id: "e", kind: "request", businessId: "b", station: null, batchId: null,
    });
  });

  it("ignores a station that is neither the kitchen nor the bar", () => {
    expect(parseStationEvent(JSON.stringify({ id: "e", kind: "k", business_id: "b", station: "roof" }))?.station).toBeNull();
  });

  it("refuses what is not a well-formed announcement", () => {
    expect(parseStationEvent("not json")).toBeNull();
    expect(parseStationEvent("{}")).toBeNull();
    expect(parseStationEvent(JSON.stringify({ id: 1, kind: "k", business_id: "b" }))).toBeNull();
    expect(parseStationEvent(JSON.stringify({ id: "e", kind: "k" }))).toBeNull();
  });
});
