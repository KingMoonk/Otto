/**
 * Escapes text for a PowerShell single-quoted string. PowerShell treats the typographic quotes
 * U+2018, U+2019, U+201A and U+201B as string delimiters too, so doubling only `'` lets text
 * containing a curly apostrophe end the string and run whatever follows it.
 */
export function psSingleQuoteEscape(text: string): string {
  return text.replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&');
}
