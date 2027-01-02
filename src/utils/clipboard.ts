export async function copyLinesToClipboard(
  items: string[],
  options?: { dedupe?: boolean }
): Promise<{ ok: boolean; count: number }> {
  const cleaned = items.map((s) => s.trim()).filter(Boolean);
  const finalItems = options?.dedupe === false ? cleaned : Array.from(new Set(cleaned));
  if (finalItems.length === 0) {
    return { ok: false, count: 0 };
  }
  const text = finalItems.join('\n');

  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return { ok: true, count: finalItems.length };
    }
  } catch {
    // Fallback below for restricted iframe/non-HTTPS contexts
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return { ok: copied, count: finalItems.length };
  } catch {
    return { ok: false, count: finalItems.length };
  }
}
