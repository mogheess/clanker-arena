// Small colour helper for the interface.

/** Dark or light text, whichever reads better on the given background colour. */
export function inkOn(hex: string): string {
  const value = parseInt(hex.slice(1), 16);
  const light = (0.299 * ((value >> 16) & 255) + 0.587 * ((value >> 8) & 255) + 0.114 * (value & 255)) / 255;
  return light > 0.5 ? "#14101f" : "#ffffff";
}
