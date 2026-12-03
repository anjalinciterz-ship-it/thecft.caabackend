import { Resend } from 'resend';
import { env } from '../config/env.js';
import { EmailMessage } from '../models/index.js';

let client;
const resend = () => client || (client = new Resend(env.RESEND_API_KEY));

const shell = (title, body, eyebrow = 'The Centre for Transformation', { footer = true } = {}) => `<!doctype html><html><body style="margin:0;background:#120A24;padding:24px;font-family:Georgia,serif;color:#F8F5EF">
  <div style="max-width:560px;margin:0 auto;background:#1c1030;border:1px solid rgba(232,185,95,.35);border-radius:14px;padding:28px">
    <p style="margin:0 0 6px;font-size:11px;letter-spacing:.18em;text-transform:uppercase;color:#E8B95F">${eyebrow}</p>
    <h1 style="margin:0 0 16px;font-size:24px;font-weight:600;color:#F8F5EF">${title}</h1>
    <div style="font-size:15px;line-height:1.65;color:#EDE7F5">${body}</div>
    ${footer ? '<p style="margin:26px 0 0;font-size:12px;color:#b9aecb">vaibhavbuilds.space · help@vaibhavbuilds.space</p>' : ''}
  </div>
</body></html>`;

const strip = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

/* A contact message is whatever a stranger typed, and it is about to be opened
   in his inbox, so every value is escaped before it goes into the markup. */
const esc = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/* A mail header is plain text, so anything that looks like markup is dropped
   rather than encoded; an inbox should never show a stray angle bracket. */
const plain = (value) =>
  String(value ?? '')
    .replace(/[<>&"]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/* A notify variable may hold several addresses. Resend wants a list, not one
   string with a comma inside it, or only the first recipient is ever reached. */
const recipients = (value) => {
  const parts = String(value).split(',').map((s) => s.trim()).filter(Boolean);
  return parts.length > 1 ? parts : parts[0] || value;
};

/** A one-time code must not linger in the mail log once the message has gone out. */
async function redact(record, template) {
  // A magic link and a reset link are credentials in URL form, so they are
  // treated exactly like a code.
  if (!['otp_code', 'magic_link', 'password_reset'].includes(template)) return;
  record.html = '';
  record.text = template === 'otp_code'
    ? 'Verification code redacted after delivery.'
    : template === 'password_reset'
      ? 'Reset link redacted after delivery.'
      : 'Sign-in link redacted after delivery.';
}

const templates = {
  order_paid: ({ student, order, courses }) => ({
    subject: `Your ${courses[0]?.title || 'course'} access is open`,
    html: shell(
      'Payment confirmed',
      `<p>Hello ${student.firstName || 'friend'},</p>
       <p>Your payment of <strong>${(order.totalMinor / 100).toFixed(2)} ${order.currency}</strong> is confirmed
       and your access is live on the same account you just paid with.</p>
       <p><strong>You can start now:</strong></p><ul>${courses.map((c) => `<li>${c.title}</li>`).join('')}</ul>
       <p>Sign in and open <em>My learning</em>. Keep the lessons to yourself, every frame you watch carries your own
       email, so a copy floating around the internet is traceable back to one account.</p>
       <p style="font-size:13px;color:#b9aecb">Order ${order.orderNumber} · ${(student.email || '').toUpperCase()}</p>`,
      undefined,
      { footer: false }
    )
  }),
  purchase_admin_notice: ({ student, order, courses }) => ({
    subject: `Paid: ${courses[0]?.title || 'order'}, ${student.email}`,
    html: shell(
      'New purchase',
      `<p><strong>${(order.totalMinor / 100).toFixed(2)} ${order.currency}</strong> · order ${order.orderNumber}</p>
       <table style="font-size:14px;border-collapse:collapse">
         <tr><td style="padding:2px 10px 2px 0;color:#b9aecb">Name</td><td>${student.name || ''}</td></tr>
         <tr><td style="padding:2px 10px 2px 0;color:#b9aecb">Email</td><td>${student.email}</td></tr>
         <tr><td style="padding:2px 10px 2px 0;color:#b9aecb">Courses</td><td>${courses.map((c) => c.title).join(', ')}</td></tr>
         <tr><td style="padding:2px 10px 2px 0;color:#b9aecb">Provider</td><td>${order.provider} · ${order.providerSessionId || ''}</td></tr>
       </table>`
    )
  }),
  entitlement_granted: ({ student, course }) => ({
    subject: `You have access to ${course.title}`,
    html: shell(
      'Access opened',
      `<p>Hello ${student.firstName || 'friend'}, your place in <strong>${course.title}</strong> is ready.</p>
       <p>Sign in to begin. Access is lifetime and stays on this email address.</p>`,
      undefined,
      { footer: false }
    )
  }),
  otp_code: ({ otp }) => ({
    subject: otp?.purpose === 'signup' ? 'Finish creating your account' : 'Your verification code',
    html: shell(
      'Verification code',
      `<p style="font-size:34px;letter-spacing:.26em;color:#E8B95F;font-family:monospace">${otp?.code || ''}</p>
       <p>It expires in ${otp?.minutes || 10} minutes and works once. If you did not ask for this code, no further action is needed.</p>`
    )
  }),
  magic_link: ({ magic }) => ({
    subject: 'Your sign-in link',
    html: shell(
      'Sign in with one click',
      `<p>Press the button below and you are in, no password, no code to copy.</p>
       <p style="margin:26px 0"><a href="${magic?.url || '#'}"
          style="display:inline-block;padding:14px 26px;border-radius:999px;background:#E8B95F;color:#120A24;
                 font-family:Georgia,serif;font-size:16px;font-weight:700;text-decoration:none">Sign in to the Centre</a></p>
       <p>The link works once and expires in ${magic?.minutes || 10} minutes. Open it on this device; if the button
       does not appear, paste the address into your browser.</p>
       <p style="font-size:13px;word-break:break-all;color:#b9aecb">${magic?.url || ''}</p>
       <p style="font-size:13px;color:#b9aecb">If you did not ask for this, nothing else is needed, the link cannot
       open your account without your mail inbox.</p>`
    )
  }),
  password_reset: ({ student, reset }) => ({
    subject: 'Choose a new password',
    html: shell(
      'Password reset',
      `<p>Hello ${student?.firstName || 'friend'},</p>
       <p>Someone asked to reset the password on your account. Press the button below and choose a new one.</p>
       <p style="margin:26px 0"><a href="${reset?.url || '#'}"
          style="display:inline-block;padding:14px 26px;border-radius:999px;background:#E8B95F;color:#120A24;
                 font-family:Georgia,serif;font-size:16px;font-weight:700;text-decoration:none">Choose a new password</a></p>
       <p>The link works once and expires in ${reset?.minutes || 30} minutes. Nothing changes until you save a new
       password, so if you did not ask for this, ignore the message and your current password keeps working.</p>
       <p style="font-size:13px;word-break:break-all;color:#b9aecb">${reset?.url || ''}</p>
       <p style="font-size:13px;color:#b9aecb">If the button does not appear, paste the address into your browser.</p>`
    )
  }),
  password_changed: ({ student }) => ({
    subject: 'Your password was changed',
    html: shell(
      'Password changed',
      `<p>Hello ${student?.firstName || 'friend'},</p>
       <p>Your password was changed just now, and every other device signed in to your account has been signed out.
       Sign in again with the new password wherever you use it.</p>
       <p>If that was not you, open a reset link straight away, choose a new password again, and reply to this email
       so we can look at the account with you.</p>`
    )
  }),
  contact_message: ({ contact }) => ({
    subject: `Website message: ${plain(contact.topic) || plain(contact.name) || 'new enquiry'}`.slice(0, 120),
    replyTo: contact.email,
    html: shell(
      'A new message from the website',
      `<table style="font-size:14px;border-collapse:collapse">
         <tr><td style="padding:2px 10px 2px 0;color:#b9aecb">Name</td><td>${esc(contact.name)}</td></tr>
         <tr><td style="padding:2px 10px 2px 0;color:#b9aecb">Email</td><td>${esc(contact.email)}</td></tr>
         ${contact.phone ? `<tr><td style="padding:2px 10px 2px 0;color:#b9aecb">Phone</td><td>${esc(contact.phone)}</td></tr>` : ''}
         ${contact.topic ? `<tr><td style="padding:2px 10px 2px 0;color:#b9aecb">Subject</td><td>${esc(contact.topic)}</td></tr>` : ''}
       </table>
       <p style="margin:18px 0 6px;color:#b9aecb;font-size:13px">Message</p>
       <p style="margin:0;white-space:pre-wrap">${esc(contact.message)}</p>
       <p style="font-size:13px;color:#b9aecb">Replied to from this email reaches the sender. Source: ${esc(contact.source || 'site')}.</p>`,
      'The Centre for Transformation'
    )
  })
};

export async function sendEmail({ template, to, student, order, courses, course, otp, magic, reset, contact, orderRef, studentRef }) {
  const built = templates[template];
  if (!built) throw new Error(`Unknown email template: ${template}`);
  const { subject, html, replyTo } = built({ student, order, courses, course, otp, magic, reset, contact });
  const record = await EmailMessage.create({
    template,
    to: String(to).toLowerCase(),
    from: env.EMAIL_FROM,
    subject,
    html,
    text: strip(html),
    provider: env.EMAIL_PROVIDER,
    order: orderRef,
    student: studentRef,
    status: 'queued'
  });

  if (env.EMAIL_PROVIDER !== 'resend' || !env.RESEND_API_KEY) {
    record.status = 'skipped';
    record.error = 'Email provider is mock; nothing was sent.';
    await redact(record, template);
    await record.save();
    console.log(`[email:mock] ${template} -> ${record.to} (${subject})`);
    return record;
  }

  try {
    // The SDK answers with { data, error } instead of throwing, so a rejected
    // send looks like a resolved promise unless the error field is read.
    const sent = await resend().emails.send({ from: env.EMAIL_FROM, to: recipients(record.to), subject, html, ...(replyTo ? { replyTo } : {}) });
    if (sent?.error) throw new Error(sent.error.message || 'The email provider rejected the message.');
    record.providerId = sent?.data?.id;
    record.status = 'sent';
    record.sentAt = new Date();
    console.log(`[email:sent] ${template} -> ${record.to} (${subject}) id=${record.providerId}`);
  } catch (err) {
    record.status = 'failed';
    record.error = err.message;
    console.error(`[email:failed] ${template} -> ${record.to}: ${err.message}`);
  }
  // A failed send keeps its body so an admin can retry it; a delivered code does not.
  if (record.status === 'sent') await redact(record, template);
  await record.save();
  return record;
}

export const emailStatus = () => ({
  provider: env.EMAIL_PROVIDER,
  configured: env.resendConfigured,
  from: env.EMAIL_FROM,
  adminNotify: env.ADMIN_NOTIFY_EMAIL || null,
  contactNotify: env.CONTACT_NOTIFY_EMAIL || env.ADMIN_NOTIFY_EMAIL || null
});
