import { Injectable, Logger } from '@nestjs/common';
import nodemailer, { type Transporter, type TestAccount } from 'nodemailer';

export interface SendInvitationParams {
  toEmail: string;
  employeeName: string;
  companyName: string;
  rawToken: string;
  temporaryPassword?: string;
}

export interface MailSendResult {
  sent: boolean;
  messageId?: string;
  previewUrl?: string;
  error?: string;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter: Transporter | null = null;
  private testAccountPromise: Promise<TestAccount | null> | null = null;

  constructor() {
    this.initTransporter();
  }

  private initTransporter() {
    const host = (process.env.SMTP_HOST || '').trim();
    const port = Number((process.env.SMTP_PORT || '').trim()) || 465;
    const user = (process.env.SMTP_USER || '').trim();
    const pass = (process.env.SMTP_PASS || process.env.SMTP_PASSWORD || '').replace(/\s+/g, '');
    const secureEnv = (process.env.SMTP_SECURE || '').trim().toLowerCase();
    const secure = secureEnv ? secureEnv === 'true' : port === 465;

    this.logger.log(
      `SMTP config: host ${host ? 'YES' : 'NO'}, port ${process.env.SMTP_PORT ? 'YES' : 'NO (default 465)'}, ` +
        `user ${user ? 'YES' : 'NO'}, password ${pass ? 'YES' : 'NO'}, secure ${secure}`,
    );

    if (!host || !user || !pass) {
      this.logger.warn('SMTP is not configured. Set SMTP_HOST, SMTP_USER and SMTP_PASS on the backend to send emails.');
      return;
    }
    if (port === 465 && !secure) {
      this.logger.warn('SMTP_PORT 465 needs SMTP_SECURE=true. Using secure connection.');
    }
    if (port === 587 && secureEnv === 'true') {
      this.logger.warn('SMTP_PORT 587 uses STARTTLS and needs SMTP_SECURE=false. Using STARTTLS.');
    }

    const useSecure = port === 465 ? true : port === 587 ? false : secure;
    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure: useSecure,
      requireTLS: !useSecure,
      auth: { user, pass },
    });

    this.transporter
      .verify()
      .then(() => this.logger.log(`SMTP login OK for ${host}:${port}.`))
      .catch((err: any) => this.logger.error(`SMTP login check failed: ${this.describeSmtpError(err)}`));
  }

  private describeSmtpError(err: any): string {
    if (err?.code === 'EAUTH' || err?.responseCode === 535) {
      return 'SMTP authentication failed. Check Gmail App Password and SMTP configuration.';
    }
    if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS'].includes(err?.code)) {
      return `Could not connect to the SMTP server (${err.code}). Check SMTP_HOST, SMTP_PORT and network.`;
    }
    return `SMTP send failed (${err?.code || 'unknown'}).`;
  }

  private fromAddress(): string {
    const user = (process.env.SMTP_USER || '').trim();
    return process.env.MAIL_FROM?.trim() || (user ? `"Enterprise HRMS" <${user}>` : `"Enterprise HRMS" <noreply@hrms.com>`);
  }

  public isConfigured(): boolean {
    return !!this.transporter || process.env.ENABLE_TEST_SMTP === 'true';
  }

  private async getTestTransporter(): Promise<Transporter | null> {
    try {
      if (!this.testAccountPromise) {
        this.testAccountPromise = nodemailer.createTestAccount();
      }
      const testAccount = await this.testAccountPromise;
      if (testAccount) {
        return nodemailer.createTransport({
          host: 'smtp.ethereal.email',
          port: 587,
          secure: false,
          auth: {
            user: testAccount.user,
            pass: testAccount.pass,
          },
        });
      }
    } catch (e: any) {
      this.logger.error('Failed to create Ethereal test account:', e.message);
    }
    return null;
  }

  public async sendEmployeeInvitation(params: SendInvitationParams): Promise<MailSendResult> {
    const { toEmail, employeeName, companyName, rawToken, temporaryPassword } = params;

    let activeTransporter = this.transporter;

    if (!activeTransporter) {
      if (process.env.ENABLE_TEST_SMTP === 'true') {
        activeTransporter = await this.getTestTransporter();
      }
    }

    if (!activeTransporter) {
      const errorMsg =
        'SMTP credentials are not configured in environment (SMTP_HOST / SMTP_USER missing).';
      this.logger.warn(`Cannot send invitation email to "${toEmail}": ${errorMsg}`);
      return { sent: false, error: errorMsg };
    }

    const frontendUrl = (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/+$/, '');
    const setupLink = `${frontendUrl}/set-password?token=${encodeURIComponent(rawToken)}`;
    const fromAddress = this.fromAddress();
    const subject = 'Welcome to HRMS – Your login password';
    const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const safePassword = temporaryPassword ? escapeHtml(temporaryPassword) : '';
    const safeEmail = escapeHtml(toEmail);
    const passwordBlock = safePassword
      ? `<div class="notice"><strong>Login email:</strong> ${safeEmail}<br><strong>Login password:</strong> ${safePassword}<br>Sign in with this email and password. You can change the password from the button below.</div>`
      : '';
    const passwordText = temporaryPassword
      ? `Login email: ${toEmail}\nLogin password: ${temporaryPassword}\nSign in with this email and password.\n\n`
      : '';

    const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>${subject}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; margin: 0; padding: 24px; color: #1e293b; }
    .card { max-width: 580px; margin: 0 auto; background: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0; padding: 36px 32px; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05); }
    .header { text-align: center; margin-bottom: 24px; }
    .brand { font-size: 20px; font-weight: 700; color: #0f172a; }
    .company { font-size: 15px; color: #64748b; margin-top: 4px; }
    .greeting { font-size: 18px; font-weight: 600; color: #0f172a; margin-bottom: 12px; }
    .message { font-size: 15px; line-height: 1.6; color: #334155; margin-bottom: 24px; }
    .button-container { text-align: center; margin: 32px 0; }
    .btn { background-color: #059669; color: #ffffff !important; padding: 14px 28px; font-size: 15px; font-weight: 600; text-decoration: none; border-radius: 8px; display: inline-block; }
    .notice { font-size: 13px; color: #64748b; line-height: 1.5; padding: 16px; background-color: #f1f5f9; border-radius: 8px; margin-top: 24px; }
    .footer { text-align: center; font-size: 12px; color: #94a3b8; margin-top: 28px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <div class="brand">Enterprise HRMS</div>
      <div class="company">${companyName}</div>
    </div>
    <div class="greeting">Hello ${employeeName},</div>
    <div class="message">
      Welcome to HRMS!<br><br>
      Your employee account has been created successfully.
      Use the password below to sign in, then change it from the button.
    </div>
    ${passwordBlock}
    <div class="button-container">
      <a href="${setupLink}" class="btn" target="_blank">Change Your Password</a>
    </div>
    <div class="notice">
      <strong>Important Security Notice:</strong><br>
      • This secure link expires in <strong>30 minutes</strong> and can only be used once.<br>
      • If this link expires before completing setup, please contact your company administrator to issue a new invitation.
    </div>
    <div class="footer">
      If the button does not work, copy and paste this URL into your browser:<br>
      <a href="${setupLink}" style="color: #059669; word-break: break-all;">${setupLink}</a>
    </div>
  </div>
</body>
</html>
`;

    const textContent = `
Welcome to HRMS!

Hello ${employeeName},

Your employee account for ${companyName} has been created successfully.
${passwordText}Change your password here:

${setupLink}

This secure link expires in 30 minutes and can only be used once.
If this link expires before completing setup, please contact your company administrator.
`;

    try {
      const info = await activeTransporter.sendMail({
        from: fromAddress,
        to: toEmail,
        subject,
        text: textContent,
        html: htmlContent,
      });

      this.logger.log(`Invitation email successfully dispatched to ${toEmail}. MessageId: ${info.messageId}`);
      return {
        sent: true,
        messageId: info.messageId,
        previewUrl: nodemailer.getTestMessageUrl(info) || undefined,
      };
    } catch (err: any) {
      const reason = this.describeSmtpError(err);
      this.logger.error(`Error sending invitation email to ${toEmail}: ${reason}`);
      return { sent: false, error: reason };
    }
  }

  public async sendPasswordOtp(toEmail: string, employeeName: string, otp: string): Promise<MailSendResult> {
    let activeTransporter = this.transporter;
    if (!activeTransporter && process.env.ENABLE_TEST_SMTP === 'true') {
      activeTransporter = await this.getTestTransporter();
    }
    if (!activeTransporter) {
      const errorMsg = 'SMTP credentials are not configured in environment (SMTP_HOST / SMTP_USER missing).';
      this.logger.warn(`Cannot send password OTP to "${toEmail}": ${errorMsg}`);
      return { sent: false, error: errorMsg };
    }

    const fromAddress = this.fromAddress();
    const safeName = employeeName.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const subject = 'HRMS password reset OTP';
    const htmlContent = `
<!DOCTYPE html>
<html>
<body style="font-family: Arial, sans-serif; background:#f8fafc; padding:24px; color:#1e293b;">
  <div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:32px;">
    <p style="font-size:18px;font-weight:700;margin:0 0 12px;">Hello ${safeName},</p>
    <p style="font-size:15px;line-height:1.6;">Use this one-time code to reset your HRMS password. It expires in 10 minutes.</p>
    <p style="font-size:32px;font-weight:800;letter-spacing:8px;text-align:center;margin:24px 0;">${otp}</p>
    <p style="font-size:13px;color:#64748b;">If you did not ask for a password reset, ignore this email.</p>
  </div>
</body>
</html>`;
    const textContent = `Hello ${employeeName},\n\nYour HRMS password reset OTP is ${otp}.\nIt expires in 10 minutes.\nIf you did not ask for this, ignore this email.`;

    try {
      const info = await activeTransporter.sendMail({
        from: fromAddress,
        to: toEmail,
        subject,
        text: textContent,
        html: htmlContent,
      });
      this.logger.log(`Password OTP email dispatched to ${toEmail}. MessageId: ${info.messageId}`);
      return { sent: true, messageId: info.messageId };
    } catch (err: any) {
      const reason = this.describeSmtpError(err);
      this.logger.error(`Error sending password OTP to ${toEmail}: ${reason}`);
      return { sent: false, error: reason };
    }
  }
}

