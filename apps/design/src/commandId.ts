/** Fresh UUID for one station command or clearance. Reuse it for retries.
 * On the meet's HTTP network Web Crypto provides getRandomValues, but
 * randomUUID is only available in a secure context (including localhost). */
export function commandId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();

  const bytes = crypto.getRandomValues(new Uint8Array(16));
  // RFC 9562 §5.4, UUIDv4. Set the version and variant, keeping 122 random bits.
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}
