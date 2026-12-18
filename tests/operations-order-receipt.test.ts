import { describe, expect, it } from "vitest";
import { orderReceiptIsCurrent } from "../shared/operations-order-receipt";
import type { OpRecord } from "../shared/operations-model";

const order = (): OpRecord => ({
  id: "op-1-1", kind: "production_order", reference: "PRODUCTION_ORDER-000001",
  ownerId: 1, assigneeId: 2, version: 3, status: "sent",
  createdAt: "2026-12-18T01:00:00.000Z", updatedAt: "2026-12-18T01:10:00.000Z",
  data: { sendCount: 1, receivedSendCount: 1, receivedAt: "2026-12-18T01:10:00.000Z", receivedBy: 2, receivedVersion: 3 },
});
describe("dispatch receipt validity", () => {
  it("requires an actual receipt for current dispatch", () => {
    const current = order(); expect(orderReceiptIsCurrent(current)).toBe(true);
    delete current.data.receivedAt; expect(orderReceiptIsCurrent(current)).toBe(false);
  });
  it("keeps receipt valid when only partial warehouse progress increments the version", () => {
    const current = order(); current.version = 4; current.data.storedPairs = 12;
    expect(orderReceiptIsCurrent(current)).toBe(true);
  });
  it("rejects old dispatch, missing actor, invalid timestamp and completed order", () => {
    for (const patch of [{ sendCount: 2 }, { receivedBy: 0 }, { receivedAt: "invalid" }, { receivedSendCount: undefined }]) {
      const current = order(); Object.assign(current.data, patch); expect(orderReceiptIsCurrent(current)).toBe(false);
    }
    const current = order(); current.status = "completed"; expect(orderReceiptIsCurrent(current)).toBe(false);
  });
});
