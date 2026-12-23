/**
 * E.164 or null. Without "+" only Mexican numbers are accepted: 10 national
 * digits or 52 plus those digits. WhatsApp still sends the retired mobile
 * prefix (+52 1 ...), so that "1" is dropped.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  if (!/^\+?[\d\s().-]+$/.test(trimmed)) return null;
  let digits = trimmed.replace(/\D/g, "");
  if (!trimmed.startsWith("+")) {
    if (/^[1-9]\d{9}$/.test(digits)) digits = `52${digits}`;
    else if (!/^521?\d{10}$/.test(digits)) return null;
  }
  if (/^521\d{10}$/.test(digits)) digits = `52${digits.slice(3)}`;
  if (digits.startsWith("52") && digits.length !== 12) return null;
  return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
}

/** Official click-to-chat link: opens the rep's own WhatsApp, and the rep presses send. Null without a valid number. */
export function whatsappChatLink(phone: string | null | undefined, text: string): string | null {
  const normalized = normalizePhone(phone);
  return normalized ? `https://wa.me/${normalized.slice(1)}?text=${encodeURIComponent(text)}` : null;
}
