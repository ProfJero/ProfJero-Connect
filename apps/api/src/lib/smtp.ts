/**
 * A minimal SMTP client for sending one message over an already-open TLS
 * connection (implicit TLS, e.g. smtp.gmail.com:465). It works on plain
 * Web streams, so the Worker passes a cloudflare:sockets socket and the
 * tests pass a scripted fake server.
 *
 *   220 → EHLO → AUTH PLAIN → MAIL FROM → RCPT TO… → DATA → message → QUIT
 *
 * The message is multipart/alternative (plain text + HTML), quoted-printable
 * encoded so any characters and long lines are safe.
 */

export interface SmtpStreams {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}

export interface SmtpMessage {
  user: string;
  pass: string;
  fromName: string;
  to: string[];
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
}

export class SmtpError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = 'SmtpError';
    this.code = code;
  }
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64(s: string): string {
  const bytes = enc.encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const ADDRESS = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;

/**
 * Quoted-printable (RFC 2045): readable ASCII stays as is, everything else
 * is =XX, lines are soft-wrapped at 76. Spam filters score base64-encoded
 * text parts slightly worse, so text and HTML both use this.
 */
export function quotedPrintable(input: string): string {
  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  return lines
    .map((line) => {
      const bytes = enc.encode(line);
      let out = '';
      let col = 0;
      for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        const last = i === bytes.length - 1;
        let chunk: string;
        if ((b === 0x20 || b === 0x09) && last) chunk = `=${b.toString(16).toUpperCase().padStart(2, '0')}`;
        else if ((b >= 33 && b <= 126 && b !== 61) || b === 0x20 || b === 0x09) chunk = String.fromCharCode(b);
        else chunk = `=${b.toString(16).toUpperCase().padStart(2, '0')}`;
        // Keep a line at most 76 chars including the soft-break "=".
        if (col + chunk.length > 75) {
          out += '=\r\n';
          col = 0;
        }
        out += chunk;
        col += chunk.length;
      }
      return out;
    })
    .join('\r\n');
}

/** "Name" <addr> with the name quoted (or RFC 2047-encoded when not ASCII). */
function mailbox(name: string, address: string): string {
  const n = /^[\x20-\x7e]*$/.test(name) ? `"${name.replace(/["\\]/g, '\\$&')}"` : encodeHeader(name);
  return `${n} <${address}>`;
}

/** RFC 5322 date, e.g. "Mon, 21 Dec 2026 12:41:17 +0000". */
function rfcDate(d: Date): string {
  return d.toUTCString().replace(/GMT$/, '+0000');
}

/** Build the RFC 5322 message (exported for tests). */
export function buildMessage(m: SmtpMessage, now = new Date(), id = crypto.randomUUID()): string {
  const boundary = `pj-alt-${id.replace(/-/g, '')}`;
  const domain = m.user.split('@')[1] ?? 'localhost';
  const headers = [
    `Date: ${rfcDate(now)}`,
    `From: ${mailbox(m.fromName, m.user)}`,
    `To: ${m.to.join(', ')}`,
    ...(m.replyTo ? [`Reply-To: ${m.replyTo}`] : []),
    `Subject: ${encodeHeader(m.subject)}`,
    `Message-ID: <${id.replace(/-/g, '')}.${now.getTime()}@${domain}>`,
    'MIME-Version: 1.0',
    // Automated, one-to-one transactional mail: no auto-replies.
    'Auto-Submitted: auto-generated',
    'X-Auto-Response-Suppress: All',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  const part = (type: string, body: string) =>
    `--${boundary}\r\nContent-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n${quotedPrintable(body)}`;
  const parts = [part('text/plain', m.text)];
  if (m.html) parts.push(part('text/html', m.html));
  return `${headers.join('\r\n')}\r\n\r\n${parts.join('\r\n')}\r\n--${boundary}--\r\n`;
}

/** Send one message; throws SmtpError with the server's reply on refusal. */
export async function smtpSend(socket: SmtpStreams, m: SmtpMessage): Promise<void> {
  for (const a of [m.user, ...m.to]) {
    if (!ADDRESS.test(a)) throw new SmtpError(0, `Invalid email address: ${a}`);
  }
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  let buffer = '';

  const readReply = async (): Promise<{ code: number; text: string }> => {
    const lines: string[] = [];
    for (;;) {
      const nl = buffer.indexOf('\r\n');
      if (nl >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        lines.push(line);
        // "250-..." continues; "250 ..." ends the reply.
        if (/^\d{3}(?: |$)/.test(line)) return { code: Number(line.slice(0, 3)), text: lines.join('\n') };
        continue;
      }
      const { value, done } = await reader.read();
      if (done) throw new SmtpError(0, `Connection closed by the mail server${lines.length ? `: ${lines.join(' ')}` : ''}`);
      buffer += dec.decode(value, { stream: true });
    }
  };
  const expect = async (ok: number[], step: string) => {
    const r = await readReply();
    if (!ok.includes(r.code)) throw new SmtpError(r.code, `${step} refused: ${r.text.replace(/\s+/g, ' ').slice(0, 200)}`);
    return r;
  };
  const send = (line: string) => writer.write(enc.encode(`${line}\r\n`));

  try {
    await expect([220], 'Greeting');
    await send('EHLO profjeroconnect');
    await expect([250], 'EHLO');
    await send(`AUTH PLAIN ${b64(`\u0000${m.user}\u0000${m.pass}`)}`);
    await expect([235], 'Sign-in');
    await send(`MAIL FROM:<${m.user}>`);
    await expect([250], 'Sender');
    for (const to of m.to) {
      await send(`RCPT TO:<${to}>`);
      await expect([250, 251], `Recipient ${to}`);
    }
    await send('DATA');
    await expect([354], 'DATA');
    // Dot-stuffing: a line starting with "." gets a second one (base64 never does, headers might).
    const body = buildMessage(m).replace(/\r\n\./g, '\r\n..');
    await writer.write(enc.encode(`${body}\r\n.\r\n`));
    await expect([250], 'Message');
    await send('QUIT');
    await readReply().catch(() => undefined);
  } finally {
    reader.releaseLock();
    writer.releaseLock();
  }
}
