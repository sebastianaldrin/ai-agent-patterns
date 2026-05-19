/**
 * Resend wrapper for license-key delivery emails. No-ops gracefully if
 * RESEND_API_KEY is unset (useful in dev).
 */
import { Resend } from 'resend';

const apiKey = process.env.RESEND_API_KEY;
const fromEmail = process.env.RESEND_FROM_EMAIL || 'noreply@example.com';
const appName = process.env.APP_NAME || 'Your App';

const resend = apiKey ? new Resend(apiKey) : null;

export async function sendLicenseKeyEmail(
  to: string,
  licenseKey: string,
  tier: string,
  productName: string,
): Promise<boolean> {
  if (!resend) {
    console.warn('RESEND_API_KEY unset; skipping email send. Key for', to, ':', licenseKey);
    return false;
  }

  const tierTitle = tier.charAt(0).toUpperCase() + tier.slice(1);
  try {
    const { error } = await resend.emails.send({
      from: fromEmail,
      to: [to],
      subject: `Your ${productName} license key`,
      html: `
        <h2>Welcome to ${appName}</h2>
        <p>Thank you for purchasing ${productName} (${tierTitle} tier).</p>
        <h3>Your license key</h3>
        <div style="background:#f4f4f4;padding:15px;border-radius:5px;font-family:monospace;font-size:16px;margin:20px 0">
          <strong>${licenseKey}</strong>
        </div>
        <p>Enter this key in the app to activate your subscription.</p>
      `,
    });
    if (error) throw error;
    return true;
  } catch (e) {
    console.error('Email delivery failed:', e);
    return false;
  }
}
