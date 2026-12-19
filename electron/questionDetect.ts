/**
 * Does an Ottobot's message ask the lead something? Small models often put the question
 * mid-message and end with options or "tell me and I'll …" (one Quill asked
 * "**Which port number should I set?**", listed ports, then ended with a plain sentence).
 */
export function looksLikeQuestion(text: string): boolean {
  const tail = text.trim().slice(-800);
  return /\?\s*(\*\*)?\s*($|\n)|\b(please (tell|confirm|specify|let me know)|tell me (which|what|whether)|let me know (which|what|whether)|which (one|port|file|option|\w+ should)|should I)\b/i.test(
    tail
  );
}
