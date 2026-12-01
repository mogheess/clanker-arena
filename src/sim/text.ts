// Text handling shared by the server and the connector.

/**
 * Cleans text that came from a player or an agent before anyone else sees it:
 * keeps letters, digits and plain punctuation, collapses whitespace, cuts to a maximum length.
 */
export function sanitize(text: unknown, maxLength: number): string {
  if (typeof text !== "string") return "";
  return text
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N} .,!?'\-:;()]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength)
    .trim();
}

/** Marks text as untrusted game data written by the other player. */
export const untrusted = (text: string) => `«${text}»`;

// A basic word filter for names and other player-written text. It is deliberately small:
// it catches the obvious cases and is not a substitute for moderation.
const BLOCKED_ANYWHERE = ["fuck", "shit", "nigger", "nigga", "faggot", "cunt", "bitch"];
const BLOCKED_WORDS = ["rape", "rapist", "nazi", "hitler", "whore", "slut", "dick", "cock", "pussy", "asshole", "retard", "kike", "spic", "chink"];

/** False when the text contains a blocked word. */
export function isClean(text: string): boolean {
  const plain = text
    .toLowerCase()
    .replace(/0/g, "o")
    .replace(/1/g, "i")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/5/g, "s");
  // Checked word by word, so two innocent words side by side never add up to a blocked one.
  const words = plain.split(/[^a-z]+/);
  return !words.some((word) => BLOCKED_WORDS.includes(word) || BLOCKED_ANYWHERE.some((blocked) => word.includes(blocked)));
}
