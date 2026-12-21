/**
 * One layout for every email, built as a matching plain-text and HTML
 * pair. Kept deliberately simple for inbox placement: real text (no
 * images, no web fonts, no tracking), the full link written out next to
 * the button so link text and target match, and a footer saying why the
 * person got the email.
 */

export interface EmailContent {
  /** "Hi Ama," — omitted when there is no name. */
  name?: string | null;
  heading: string;
  paragraphs: string[];
  action?: { label: string; href: string } | null;
  /** Why the reader got this email (shown small at the bottom). */
  footer: string;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function composeEmail(c: EmailContent, brand = 'ProfJero Connect'): { text: string; html: string } {
  const greeting = c.name ? `Hi ${c.name},` : 'Hello,';
  const text = [
    greeting,
    '',
    c.heading,
    '',
    ...c.paragraphs.flatMap((p) => [p, '']),
    ...(c.action ? [`${c.action.label}: ${c.action.href}`, ''] : []),
    `— ${brand}`,
    '',
    c.footer,
  ].join('\n');

  const p = (s: string) => `<p style="margin:0 0 14px;line-height:1.6;color:#334155">${escapeHtml(s).replace(/\n/g, '<br>')}</p>`;
  const action = c.action
    ? `<p style="margin:20px 0 8px"><a href="${escapeHtml(c.action.href)}" style="background:#1a6cf0;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600;display:inline-block">${escapeHtml(c.action.label)}</a></p>
<p style="margin:0 0 14px;font-size:12px;color:#64748b">Or open: <a href="${escapeHtml(c.action.href)}" style="color:#1a6cf0">${escapeHtml(c.action.href)}</a></p>`
    : '';
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(c.heading)}</title></head>
<body style="margin:0;padding:0;background:#f5f7fb;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:#1e293b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px"><tr><td style="padding:28px">
<p style="margin:0 0 18px;font-weight:700;color:#0c192c">${escapeHtml(brand)}</p>
<p style="margin:0 0 8px;color:#334155">${escapeHtml(greeting)}</p>
<h1 style="margin:0 0 14px;font-size:18px;line-height:1.4;color:#0f172a">${escapeHtml(c.heading)}</h1>
${c.paragraphs.map(p).join('\n')}
${action}
<p style="margin:18px 0 0;color:#334155">— ${escapeHtml(brand)}</p>
</td></tr></table>
<p style="max-width:520px;font-size:12px;line-height:1.5;color:#64748b;margin:14px auto 0">${escapeHtml(c.footer)}</p>
</td></tr></table>
</body></html>`;
  return { text, html };
}

/**
 * Subjects: short and plain. Removes emoji and shouting punctuation,
 * collapses spaces and keeps it under ~78 characters.
 */
export function cleanSubject(s: string): string {
  let out = s
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/[!?]{2,}/g, (m) => m[0])
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*!+$/, '');
  if (out.length > 78) out = `${out.slice(0, 75).trimEnd()}…`;
  return out || 'ProfJero Connect';
}
