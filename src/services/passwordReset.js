import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { ApiError } from '../lib/http.js';
import { hashToken } from '../lib/security.js';
import { PasswordResetToken } from '../models/index.js';
import { sendEmail } from './email.js';

// The page promises 30 minutes, so the constant and the copy have to move together.
export const PASSWORD_RESET_TTL_SECONDS = 30 * 60;
export const PASSWORD_RESET_RESEND_SECONDS = 60;

const newToken = () => crypto.randomBytes(32).toString('base64url');

const hashFor = (token) => hashToken(`reset|${token}`);

export const passwordResetUrl = (token) =>
  `${String(env.FRONTEND_URL).replace(/\/+$/, '')}/reset-password?token=${encodeURIComponent(token)}`;

const invalid = () =>
  ApiError.badRequest('reset_link_invalid', 'That reset link no longer works. Request a new one.');

/**
 * Emails a choose-a-new-password link. Unlike a sign-in link this one is sent to
 * an address we already know, and the caller must answer the same way whether or
 * not the mail left the building, so a failure is returned rather than thrown.
 */
export async function issuePasswordReset({ user }) {
  const destination = String(user.email).toLowerCase();
  const open = await PasswordResetToken.findOne({ user: user.id, consumedAt: null, expiresAt: { $gt: new Date() } })
    .sort({ createdAt: -1 });
  if (open && open.resendAt > new Date()) return { delivered: false, cooling: true };

  // Last link wins: an earlier link stops working the moment a newer one is sent,
  // so a reset cannot be completed with a link the owner has already replaced.
  await PasswordResetToken.updateMany({ user: user.id, consumedAt: null }, { consumedAt: new Date() });

  const token = newToken();
  const now = new Date();
  const challenge = await PasswordResetToken.create({
    user: user.id,
    destination,
    tokenHash: hashFor(token),
    expiresAt: new Date(now.getTime() + PASSWORD_RESET_TTL_SECONDS * 1000),
    resendAt: new Date(now.getTime() + PASSWORD_RESET_RESEND_SECONDS * 1000)
  });

  const mail = await sendEmail({
    template: 'password_reset',
    to: destination,
    student: user,
    reset: { url: passwordResetUrl(token), minutes: Math.round(PASSWORD_RESET_TTL_SECONDS / 60) }
  });

  if (mail.status === 'skipped') console.log(`[reset:dev] password link for ${destination}: ${passwordResetUrl(token)}`);
  if (mail.status === 'failed') {
    await PasswordResetToken.deleteOne({ _id: challenge._id });
    console.error(`[reset:delivery] ${destination}: ${mail.error}`);
    return { delivered: false, failed: true };
  }
  return { delivered: true };
}

/** Returns the token row when the link is right; throws the client-facing failure otherwise. */
export async function redeemPasswordReset({ token, ip }) {
  const challenge = await PasswordResetToken.findOne({ tokenHash: hashFor(String(token)) });
  if (!challenge) throw invalid();
  if (challenge.expiresAt <= new Date()) throw invalid();
  if (challenge.consumedAt) throw invalid();

  challenge.consumedAt = new Date();
  challenge.consumedIp = ip || '';
  await challenge.save();
  return challenge;
}
