// End-to-end password recovery check: request, single use, expiry, the new
// password, and the sign-out of every other device. The stack has no mailbox, so
// the link is taken from the [reset:dev] line the service prints in mock mode.
// Run with: node tests/verify-password-reset.mjs
import mongoose from 'mongoose';
import memory from 'mongodb-memory-server';
import session from 'express-session';
import { useTestEnv } from './helpers/env.js';

const PORT = 5097;
const origin = `http://127.0.0.1:${PORT}`;
const results = [];

class Jar {
  constructor(label) {
    this.label = label;
    this.cookies = new Map();
    this.csrf = null;
  }

  async call(path, { method = 'GET', body, headers = {} } = {}) {
    const cookie = [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
        ...(this.csrf && method !== 'GET' ? { 'x-csrf-token': this.csrf } : {}),
        ...headers
      },
      body: body ? JSON.stringify(body) : undefined
    });
    for (const line of response.headers.getSetCookie?.() || []) {
      const [pair] = line.split(';');
      const index = pair.indexOf('=');
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = { raw: text };
    }
    return { status: response.status, body: payload, data: payload?.data, error: payload?.error };
  }

  async withCsrf() {
    const csrf = await this.call('/api/v1/auth/csrf');
    this.csrf = csrf.data?.csrfToken || null;
    return csrf;
  }
}

// Every reset link the API emits, in order, so a check can pair a request with
// the mail a person would have opened.
const emittedTokens = [];
const realLog = console.log;
console.log = (...args) => {
  const line = args.join(' ');
  const match = /\[reset:dev\] password link for \S+: \S*[?&]token=([^:\s]+)/.exec(line);
  if (match) emittedTokens.push(decodeURIComponent(match[1]));
  if (!line.startsWith('[email:mock]') && !line.startsWith('[reset:dev]')) realLog(...args);
};

let passCount = 0;
const assert = (name, condition, detail = '') => {
  const pass = Boolean(condition);
  if (pass) passCount += 1;
  results.push({ name, pass, detail });
  realLog(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};

const stamp = Date.now();
const studentEmail = `recovery.student+${stamp}@verify.test`;
const unknownEmail = `nobody+${stamp}@verify.test`;
const suspendedEmail = `suspended+${stamp}@verify.test`;
const OLD_PASSWORD = 'Steady-Old-Password-98!';
const NEW_PASSWORD = 'Recovered-Browser-Password-98!';

const mongo = await memory.MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
useTestEnv({
  MONGODB_URI: mongo.getUri('cft_recovery'),
  BACKEND_URL: origin,
  AUTH_PASSWORD_ENABLED: 'true'
});
await mongoose.connect(process.env.MONGODB_URI);
await Promise.all(Object.values(mongoose.models).map((model) => model.init()));

const { createApp } = await import('../src/app.js');
const sessionStore = new session.MemoryStore();
const app = createApp({ sessionStore });
const server = await new Promise((resolve) => {
  const listening = app.listen(PORT, '127.0.0.1', () => resolve(listening));
});

const nextToken = () => emittedTokens[emittedTokens.length - 1];

try {
  const { EmailMessage, PasswordResetToken, PlaybackSession, User } = await import('../src/models/index.js');
  const tokenCount = (userId) => PasswordResetToken.countDocuments({ user: userId });

  const main = new Jar('main');
  await main.withCsrf();
  const student = new User({ firstName: 'Recovery', lastName: 'Student', email: studentEmail, role: 'student' });
  await student.setPassword(OLD_PASSWORD);

  const status = await main.call('/api/v1/auth/status');
  assert('status advertises password sign-in', status.data?.password?.enabled === true);

  // The page has to answer identically for everyone, or it becomes an account probe.
  const unknown = await main.call('/api/v1/auth/password/forgot', { method: 'POST', body: { email: unknownEmail } });
  assert('an unknown address gets the same acceptance', unknown.status === 200 && unknown.data?.accepted === true, JSON.stringify(unknown.error || {}));
  assert('an unknown address stores no link', (await PasswordResetToken.countDocuments()) === 0);

  const malformed = await main.call('/api/v1/auth/password/forgot', { method: 'POST', body: { email: 'not-an-email' } });
  assert('a malformed address is refused as a form error', malformed.error?.code === 'invalid_email', malformed.error?.message);

  const known = await main.call('/api/v1/auth/password/forgot', { method: 'POST', body: { email: studentEmail } });
  assert('a known address gets the same acceptance', known.status === 200 && known.data?.accepted === true);
  assert('the acceptance never carries the token', !JSON.stringify(known.body).includes(nextToken()));
  assert('one link is stored for the account', (await tokenCount(student._id)) === 1);
  const storedRow = await PasswordResetToken.findOne({ user: student._id });
  assert('the stored row holds a digest, not the link', !storedRow.tokenHash.includes(emittedTokens[0].slice(0, 8)));

  const cooling = await main.call('/api/v1/auth/password/forgot', { method: 'POST', body: { email: studentEmail } });
  assert('a second request answers the same way', cooling.status === 200 && cooling.data?.accepted === true);
  assert('a second request sends no second link', (await tokenCount(student._id)) === 1 && emittedTokens.length === 1);

  const badToken = await main.call('/api/v1/auth/password/reset', {
    method: 'POST',
    body: { token: 'a'.repeat(48), password: NEW_PASSWORD }
  });
  assert('a forged token is refused', badToken.error?.code === 'reset_link_invalid', badToken.error?.message);

  const weak = await main.call('/api/v1/auth/password/reset', {
    method: 'POST',
    body: { token: nextToken(), password: 'short' }
  });
  assert('a password below the rule is refused', weak.status === 422 && /10 characters/.test(weak.error?.message || ''), weak.error?.message);
  assert('the refused write left the password alone', await (await User.findById(student._id)).verifyPassword(OLD_PASSWORD));
  assert('a refused password did not spend the link', (await PasswordResetToken.countDocuments({ user: student._id, consumedAt: null })) === 1);

  const noDigit = await main.call('/api/v1/auth/password/reset', {
    method: 'POST',
    body: { token: nextToken(), password: 'lettersonlylettersonly' }
  });
  assert('a password with no number is refused', noDigit.status === 422, noDigit.error?.message);

  const first = await main.call('/api/v1/auth/login', { method: 'POST', body: { identifier: studentEmail, password: OLD_PASSWORD } });
  assert('the old password still signs in before recovery', first.data?.user?.email === studentEmail);
  const other = new Jar('other-device');
  await other.withCsrf();
  const second = await other.call('/api/v1/auth/login', { method: 'POST', body: { identifier: studentEmail, password: OLD_PASSWORD } });
  assert('a second device is signed in too', second.data?.user?.email === studentEmail);
  assert('both sessions are live', (await main.call('/api/v1/auth/me')).data?.authenticated === true && (await other.call('/api/v1/auth/me')).data?.authenticated === true);

  // A session written before the version stamp existed carries none at all, and
  // that is exactly what every signed-in member has the moment this deploys. The
  // cookie stays untouched (express-session signs it, so it cannot be forged),
  // only the stored row loses the field, the way an old row reads.
  const otherSid = decodeURIComponent(other.cookies.get('cft.sid') || '').replace(/^s:/, '').split('.')[0];
  const legacyRow = await new Promise((resolve, reject) => {
    sessionStore.get(otherSid, (err, obj) => (err ? reject(err) : resolve(obj)));
  });
  assert('the second device has a session row', Boolean(legacyRow?.uid), otherSid);
  delete legacyRow.authVersion;
  await new Promise((resolve, reject) => {
    sessionStore.set(otherSid, legacyRow, (err) => (err ? reject(err) : resolve()));
  });
  const legacy = await other.call('/api/v1/auth/me');
  assert('a session predating the stamp is not signed out', legacy.data?.authenticated === true, JSON.stringify(legacy.data || legacy.error));

  // An open video slot belongs to a session recovery is about to retire.
  await PlaybackSession.create({
    student: student._id,
    course: new mongoose.Types.ObjectId(),
    lesson: new mongoose.Types.ObjectId(),
    token: `open-${stamp}`,
    videoGuid: 'guid-open',
    expiresAt: new Date(Date.now() + 600_000)
  });

  // Superseding needs a second link, so the resend window is opened by hand.
  await PasswordResetToken.updateMany({ user: student._id }, { resendAt: new Date(Date.now() - 1000) });
  const again = await main.call('/api/v1/auth/password/forgot', { method: 'POST', body: { email: studentEmail } });
  assert('a later request answers the same way', again.status === 200);
  assert('two links exist, newest wins', emittedTokens.length === 2 && (await tokenCount(student._id)) === 2);
  assert('the superseded link is already spent', (await PasswordResetToken.countDocuments({ user: student._id, consumedAt: null })) === 1);

  const stale = await main.call('/api/v1/auth/password/reset', {
    method: 'POST',
    body: { token: emittedTokens[0], password: NEW_PASSWORD }
  });
  assert('the superseded link no longer works', stale.error?.code === 'reset_link_invalid', stale.error?.message);

  const changed = await main.call('/api/v1/auth/password/reset', {
    method: 'POST',
    body: { token: nextToken(), password: NEW_PASSWORD }
  });
  assert('the newest link sets the new password', changed.status === 200 && changed.data?.changed === true, JSON.stringify(changed.error || {}));

  const after = await User.findById(student._id);
  assert('the new password verifies', await after.verifyPassword(NEW_PASSWORD));
  assert('the old password no longer verifies', !(await after.verifyPassword(OLD_PASSWORD)));
  assert('the account version moved up', after.authVersion === 1, `authVersion ${after.authVersion}`);
  assert('the password is the only thing the response carries', JSON.stringify(changed.data) === '{"changed":true}');

  assert('the device that recovered is signed out', (await main.call('/api/v1/auth/me')).data?.authenticated === false);
  assert('the other device is signed out', (await other.call('/api/v1/auth/me')).data?.authenticated === false);

  // Both sessions are gone, so the CSRF token they carried is gone with them.
  await main.withCsrf();

  const replay = await main.call('/api/v1/auth/password/reset', {
    method: 'POST',
    body: { token: emittedTokens[1], password: 'Another-Password-11!' }
  });
  assert('a link cannot be used twice', replay.error?.code === 'reset_link_invalid', replay.error?.message);

  const oldLogin = await main.call('/api/v1/auth/login', { method: 'POST', body: { identifier: studentEmail, password: OLD_PASSWORD } });
  assert('the old password is rejected at the door', oldLogin.error?.code === 'invalid_credentials', oldLogin.error?.message);

  const newLogin = await main.call('/api/v1/auth/login', { method: 'POST', body: { identifier: studentEmail, password: NEW_PASSWORD } });
  assert('the new password signs in', newLogin.data?.user?.email === studentEmail);
  assert('the fresh session is live again', (await main.call('/api/v1/auth/me')).data?.authenticated === true);

  const slot = await PlaybackSession.findOne({ token: `open-${stamp}` });
  assert('the abandoned video slot was released', slot?.endedReason === 'password_changed', slot?.endedReason);

  const resetMail = await EmailMessage.findOne({ template: 'password_reset', to: studentEmail }).sort({ createdAt: -1 });
  assert('the reset mail is redacted after delivery', resetMail?.html === '' && !resetMail.text.includes(emittedTokens[1]), resetMail?.text);
  const confirmMail = await EmailMessage.findOne({ template: 'password_changed', to: studentEmail });
  assert('the change is confirmed by mail', confirmMail?.subject === 'Your password was changed', confirmMail?.subject);

  await PasswordResetToken.updateMany({ user: student._id }, { consumedAt: null, expiresAt: new Date(Date.now() - 1000) });
  const revived = await main.call('/api/v1/auth/password/reset', {
    method: 'POST',
    body: { token: emittedTokens[1], password: 'Another-Password-11!' }
  });
  assert('an expired link no longer works', revived.error?.code === 'reset_link_invalid', revived.error?.message);

  await User.create({ firstName: 'Sleepy', email: suspendedEmail, status: 'suspended', role: 'student' });
  const suspended = await main.call('/api/v1/auth/password/forgot', { method: 'POST', body: { email: suspendedEmail } });
  assert('a suspended account gets the same acceptance', suspended.status === 200 && suspended.data?.accepted === true);
  assert('a suspended account stores no link', (await PasswordResetToken.countDocuments({ destination: suspendedEmail })) === 0);

  const failed = results.filter((r) => !r.pass).length;
  realLog(`\n${passCount}/${results.length} checks passed`);
  if (failed) process.exitCode = 1;
} finally {
  console.log = realLog;
  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await mongo.stop();
}
