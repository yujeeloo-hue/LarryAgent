export const SHORT_ID_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const SHORT_ID_LENGTH = 5;
export const SHORT_ID_MAX_LENGTH = 7;

function isShortId(value: string): boolean {
  const dash = value.indexOf("-");
  if (dash !== -1) {
    if (dash !== SHORT_ID_LENGTH) return false;
    const base = value.slice(0, dash);
    const suffix = value.slice(dash + 1);
    if (!/^[1-9]\d*$/.test(suffix)) return false;
    for (const ch of base) if (!SHORT_ID_ALPHABET.includes(ch)) return false;
    return true;
  }
  if (value.length < SHORT_ID_LENGTH || value.length > SHORT_ID_MAX_LENGTH) return false;
  for (const ch of value) if (!SHORT_ID_ALPHABET.includes(ch)) return false;
  return true;
}

export function normalizeShortIdInput(value: string): string {
  const upper = value.trim().toUpperCase().replace(/[IL]/g, "1").replace(/O/g, "0").replace(/U/g, "V");
  return isShortId(upper) ? upper : "";
}
