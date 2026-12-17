import { describe, expect, it } from "vitest";
import { formatPhone, normalizePhone, phoneLoginEmail } from "./phone";

describe("normalizePhone", () => {
  it.each([
    ["0712345678", "254712345678"],
    ["0712 345 678", "254712345678"],
    ["+254 712 345 678", "254712345678"],
    ["254712345678", "254712345678"],
    ["712345678", "254712345678"],
    ["0112345678", "254112345678"],
    ["+256 772 123456", "256772123456"],
  ])("%s -> %s", (input, out) => expect(normalizePhone(input)).toBe(out));

  it.each(["", "12345", "0812345678", "abc", "2548123456789"])("rejects %s", (input) =>
    expect(normalizePhone(input)).toBeNull(),
  );

  it("formats for display and builds the internal login email", () => {
    expect(formatPhone("254712345678")).toBe("0712 345 678");
    expect(phoneLoginEmail("254712345678")).toBe("254712345678@phone.ops.autotrucks.co.ke");
  });
});
