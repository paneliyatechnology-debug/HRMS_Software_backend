import { Injectable } from '@nestjs/common';
import nodemailer from 'nodemailer';
import type { UserRole } from '../user/user.model.js';

const EMAIL_ASSETS = {
  headerWave: 'https://res.cloudinary.com/oz4wptdr/image/upload/v1796106164/hrms-email-assets/header-wave.png',
  infoIcon: 'https://res.cloudinary.com/oz4wptdr/image/upload/v1796106165/hrms-email-assets/info-icon.png',
  resetPassword: 'https://res.cloudinary.com/oz4wptdr/image/upload/v1796106165/hrms-email-assets/reset-password.png',
  shieldIcon: 'https://res.cloudinary.com/oz4wptdr/image/upload/v1796106166/hrms-email-assets/shield-icon.png',
  userIcon: 'https://res.cloudinary.com/oz4wptdr/image/upload/v1796106167/hrms-email-assets/user-icon.png',
  welcomeUser: 'https://res.cloudinary.com/oz4wptdr/image/upload/v1796106167/hrms-email-assets/welcome-user.png',
};

const ROLE_MAIL: Record<UserRole, { label: string; color: string; text: string }> = {
  SUPER_ADMIN: {
    label: 'Super Admin',
    color: '#065D35',
    text: 'Your role is Super Admin. You can manage the platform, companies, and users. After you sign in, the admin workspace opens for you.',
  },
  ADMIN: {
    label: 'Company Admin',
    color: '#065D35',
    text: 'Your role is Company Admin. You can manage your company and its users. After you sign in, the admin workspace opens for you.',
  },
  HR: {
    label: 'HR',
    color: '#087C35',
    text: 'Your role is HR. You can open the HR workspace and view your own profile. After you sign in, the HR workspace opens for you.',
  },
  MANAGER: {
    label: 'Manager',
    color: '#087C35',
    text: 'Your role is Manager. You can open your workspace and view your own profile. After you sign in, the employee workspace opens for you.',
  },
  SUPERVISOR: {
    label: 'Supervisor',
    color: '#087C35',
    text: 'Your role is Supervisor. You can view your team, manage their attendance, and approve their leave. After you sign in, your workspace opens for you.',
  },
  EMPLOYEE: {
    label: 'Employee',
    color: '#087C35',
    text: 'Your role is Employee. You can open your workspace and view your own profile. After you sign in, the employee workspace opens for you.',
  },
};

function appLoginUrl() {
  const base = (process.env.FRONTEND_URL || process.env.APP_URL || process.env.CLIENT_URL || 'http://localhost:3000').trim();
  return base.replace(/\/+$/, '');
}

@Injectable()
export class MailService {
  async sendUserLogin(to: string, name: string, role: UserRole, companyName: string, password: string) {
    const theme = ROLE_MAIL[role];
    await this.send(
      to,
      `Your ${companyName} ${theme.label} login`,
      `Welcome to ${companyName}!`,
      `Hello ${name},`,
      `You can now log in to the HRMS portal using your email and password. ${theme.text}`,
      to,
      password,
      companyName,
      theme.label,
      name,
    );
  }

  async sendLoginPassword(to: string, name: string, companyName: string, password: string) {
    await this.send(
      to,
      `${companyName} HRMS admin login`,
      'Your company is registered!',
      `Hello ${name},`,
      `${companyName} is registered on HRMS. Use the login credentials below to sign in as the company admin.`,
      to,
      password,
      companyName,
      'Company Admin',
      name,
    );
  }

  async sendOfferLetter(to: string, name: string, companyName: string, designation: string, pdf: Buffer, fileName: string, verifyLink: string) {
    const safeName = escapeHtml(name);
    const safeCompany = escapeHtml(companyName);
    const safeRole = escapeHtml(designation);
    const safeLink = escapeHtml(verifyLink);
    const bodyHtml = `
      <div style="text-align:center;margin:0 0 18px;">
        <img src="${EMAIL_ASSETS.welcomeUser}" alt="Offer Letter" width="128" style="display:block;margin:0 auto 14px;border:0;max-width:128px;height:auto;" />
        <h1 style="margin:0 0 6px;font-size:22px;font-weight:800;color:#182820;">Your Offer Letter</h1>
        <p style="margin:0;font-size:14px;color:#68766F;">Congratulations ${safeName}!</p>
      </div>
      <div style="background:#F2F8F5;border:1px solid #D6ECE0;border-radius:14px;overflow:hidden;margin:0 0 18px;">
        <div style="background:#E8F5EC;padding:10px 16px;font-size:13px;font-weight:700;color:#065D35;border-bottom:1px solid #D6ECE0;">
          <img src="${EMAIL_ASSETS.userIcon}" alt="" width="15" height="15" style="vertical-align:middle;margin-right:8px;border:0;" />
          <span style="vertical-align:middle;">Offer Summary</span>
        </div>
        <div style="padding:14px 16px;font-size:13.5px;line-height:1.7;color:#182820;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
            <tr><td style="color:#68766F;width:120px;padding:3px 0;">Company</td><td style="font-weight:700;">: ${safeCompany}</td></tr>
            <tr><td style="color:#68766F;padding:3px 0;">Designation</td><td style="font-weight:700;">: ${safeRole}</td></tr>
            <tr><td style="color:#68766F;padding:3px 0;">Attachment</td><td style="font-weight:700;color:#065D35;">: Offer Letter (PDF)</td></tr>
          </table>
        </div>
      </div>
      <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#475569;text-align:center;">
        ${safeCompany} is offering you the position of <strong>${safeRole}</strong>. Verify your email so HR can complete your onboarding.
      </p>
      <div style="text-align:center;margin:0 0 18px;">
        <a href="${safeLink}" style="display:inline-block;background:linear-gradient(135deg,#087C35,#065D35);color:#ffffff;text-decoration:none;padding:12px 28px;border-radius:10px;font-size:14px;font-weight:700;">Verify Email &rarr;</a>
      </div>
      <div style="background:#F2F8F5;border:1px solid #D6ECE0;border-radius:10px;padding:10px 14px;font-size:12px;color:#52606d;">
        <img src="${EMAIL_ASSETS.infoIcon}" alt="" width="14" height="14" style="vertical-align:middle;margin-right:8px;border:0;" />
        <span style="vertical-align:middle;">If you did not expect this email, please contact your HR administrator.</span>
      </div>
    `;

    await this.deliverEmail({
      to,
      subject: `Offer letter from ${companyName}`,
      text: `Hello ${name},\n\n${companyName} is offering you the position of ${designation}. The offer letter is attached as a PDF.\n\nVerify your email:\n${verifyLink}\n`,
      html: wrapEmailLayout(companyName, bodyHtml),
      attachments: [{ filename: fileName, content: pdf, contentType: 'application/pdf' }],
    });
  }

  async sendPlanReminder(to: string, companyName: string, planName: string, endsOn: string) {
    const safeCompany = escapeHtml(companyName);
    const safePlan = escapeHtml(planName);
    const safeDate = escapeHtml(endsOn);
    const loginHref = escapeHtml(appLoginUrl());
    const bodyHtml = `
      <div style="text-align:center;margin:0 0 18px;">
        <img src="${EMAIL_ASSETS.infoIcon}" alt="" width="44" height="44" style="display:block;margin:0 auto 12px;border:0;" />
        <h1 style="margin:0 0 6px;font-size:22px;font-weight:800;color:#182820;">Plan Expiry Reminder</h1>
        <p style="margin:0;font-size:14px;color:#68766F;">Your ${safePlan} plan expires tomorrow.</p>
      </div>
      <div style="background:#F2F8F5;border:1px solid #D6ECE0;border-radius:14px;padding:16px;font-size:13.5px;line-height:1.7;color:#182820;margin:0 0 18px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
          <tr><td style="color:#68766F;width:120px;padding:3px 0;">Company</td><td style="font-weight:700;">: ${safeCompany}</td></tr>
          <tr><td style="color:#68766F;padding:3px 0;">Current Plan</td><td style="font-weight:700;">: ${safePlan}</td></tr>
          <tr><td style="color:#68766F;padding:3px 0;">Expires On</td><td style="font-weight:700;color:#b45309;">: ${safeDate}</td></tr>
        </table>
      </div>
      <div style="text-align:center;margin:0 0 16px;">
        <a href="${loginHref}" style="display:inline-block;background:linear-gradient(135deg,#087C35,#065D35);color:#ffffff;text-decoration:none;padding:12px 28px;border-radius:10px;font-size:14px;font-weight:700;">Recharge Plan &rarr;</a>
      </div>
    `;
    await this.deliverEmail({
      to,
      subject: `Your ${planName} plan expires tomorrow`,
      text: `Hello ${companyName},\n\nYour ${planName} plan expires on ${endsOn}. Please recharge the plan.\n`,
      html: wrapEmailLayout(companyName || 'HRMS', bodyHtml),
    });
  }

  async sendResetLink(to: string, name: string, link: string) {
    const safeName = escapeHtml(name);
    const safeLink = escapeHtml(link);
    const bodyHtml = `
      <div style="text-align:center;margin:0 0 18px;">
        <img src="${EMAIL_ASSETS.resetPassword}" alt="Reset Password" width="118" style="display:block;margin:0 auto 14px;border:0;max-width:118px;height:auto;" />
        <h1 style="margin:0;font-size:22px;font-weight:800;color:#182820;">Reset Your Password</h1>
      </div>
      <p style="margin:0 0 10px;font-size:14.5px;line-height:1.5;color:#182820;">Hello <strong>${safeName}</strong>,</p>
      <p style="margin:0 0 22px;font-size:14px;line-height:1.6;color:#52606d;">
        We received a request to reset your password for your HRMS account. Click the button below to set a new password.
      </p>
      <div style="text-align:center;margin:0 0 14px;">
        <a href="${safeLink}" style="display:inline-block;background:linear-gradient(135deg,#087C35,#065D35);color:#ffffff;text-decoration:none;padding:13px 30px;border-radius:10px;font-size:14px;font-weight:700;">Reset Password &rarr;</a>
      </div>
      <p style="margin:0 0 20px;font-size:13px;color:#68766F;text-align:center;">
        This link is valid for <strong style="color:#065D35;">30 minutes</strong> only.
      </p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#F2F8F5;border:1px solid #D6ECE0;border-radius:12px;">
        <tr>
          <td style="padding:12px 14px;vertical-align:top;width:28px;">
            <img src="${EMAIL_ASSETS.shieldIcon}" alt="" width="20" height="20" style="display:block;border:0;" />
          </td>
          <td style="padding:12px 14px 12px 0;font-size:12.5px;line-height:1.55;color:#475569;">
            <strong style="color:#182820;display:block;margin-bottom:2px;">Didn't request this?</strong>
            If you did not request a password reset, you can safely ignore this email. Your account is still secure.
          </td>
        </tr>
      </table>
    `;
    await this.deliverEmail({
      to,
      subject: 'Reset your HRMS password',
      text: `Hello ${name},\n\nOpen this form to choose a new password:\n${link}\n\nThis link expires in 30 minutes.`,
      html: wrapEmailLayout('HRMS Portal', bodyHtml),
    });
  }

  private async send(
    to: string,
    subject: string,
    heading: string,
    greeting: string,
    message: string,
    email: string,
    password: string,
    companyName = 'HRMS Portal',
    roleLabel = '',
    userName = '',
  ) {
    const safe = {
      heading: escapeHtml(heading),
      greeting: escapeHtml(greeting),
      message: escapeHtml(message),
      email: escapeHtml(email),
      password: escapeHtml(password),
      roleLabel: escapeHtml(roleLabel),
      userName: escapeHtml(userName),
      loginUrl: escapeHtml(appLoginUrl()),
    };

    const bodyHtml = `
      <div style="text-align:center;margin:0 0 18px;">
        <img src="${EMAIL_ASSETS.welcomeUser}" alt="Welcome" width="128" style="display:block;margin:0 auto 14px;border:0;max-width:128px;height:auto;" />
        <h1 style="margin:0 0 6px;font-size:22px;font-weight:800;color:#182820;">${safe.heading}</h1>
        <p style="margin:0;font-size:14px;color:#68766F;">A new user account has been created for you.</p>
      </div>

      <div style="background:#F2F8F5;border:1px solid #D6ECE0;border-radius:14px;overflow:hidden;margin:0 0 18px;">
        <div style="background:#E8F5EC;padding:10px 16px;font-size:13px;font-weight:700;color:#065D35;border-bottom:1px solid #D6ECE0;">
          <img src="${EMAIL_ASSETS.userIcon}" alt="" width="15" height="15" style="vertical-align:middle;margin-right:8px;border:0;" />
          <span style="vertical-align:middle;">Account Details</span>
        </div>
        <div style="padding:14px 16px;font-size:13.5px;line-height:1.75;color:#182820;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
            ${safe.userName ? `<tr><td style="color:#68766F;width:110px;padding:2px 0;">Name</td><td style="font-weight:700;">: ${safe.userName}</td></tr>` : ''}
            <tr><td style="color:#68766F;width:110px;padding:2px 0;">Email</td><td style="font-weight:700;">: ${safe.email}</td></tr>
            ${safe.roleLabel ? `<tr><td style="color:#68766F;width:110px;padding:2px 0;">Role</td><td style="font-weight:700;">: ${safe.roleLabel}</td></tr>` : ''}
            <tr><td style="color:#68766F;width:110px;padding:2px 0;">Password</td><td style="font-weight:800;color:#065D35;font-size:15px;">: ${safe.password}</td></tr>
          </table>
        </div>
      </div>

      <p style="margin:0 0 18px;font-size:13.5px;line-height:1.6;color:#52606d;text-align:center;">
        ${safe.message}
      </p>

      <div style="text-align:center;margin:0 0 18px;">
        <a href="${safe.loginUrl}" style="display:inline-block;background:linear-gradient(135deg,#087C35,#065D35);color:#ffffff;text-decoration:none;padding:12px 28px;border-radius:10px;font-size:14px;font-weight:700;">Login to HRMS &rarr;</a>
      </div>

      <div style="background:#F2F8F5;border:1px solid #D6ECE0;border-radius:10px;padding:10px 14px;font-size:12px;color:#52606d;">
        <img src="${EMAIL_ASSETS.infoIcon}" alt="" width="14" height="14" style="vertical-align:middle;margin-right:8px;border:0;" />
        <span style="vertical-align:middle;">If you did not expect this email, please contact your administrator.</span>
      </div>
    `;

    const text = `${heading}\n\n${greeting}\n${message}\n\nLogin email: ${email}\nPassword: ${password}\nLogin: ${appLoginUrl()}`;

    await this.deliverEmail({
      to,
      subject,
      text,
      html: wrapEmailLayout(companyName, bodyHtml),
    });
  }

  private async deliverEmail(input: {
    to: string;
    subject: string;
    text: string;
    html: string;
    attachments?: Array<{ filename: string; content: Buffer; contentType: string }>;
  }) {
    const brevoKey = (process.env.BREVO_API_KEY || '').trim();
    const fromRaw = (process.env.MAIL_FROM || process.env.SMTP_USER || '').trim();
    const parsedFrom = parseSender(fromRaw);

    if (brevoKey) {
      const payload: Record<string, unknown> = {
        sender: parsedFrom,
        to: [{ email: input.to }],
        subject: input.subject,
        htmlContent: input.html,
        textContent: input.text,
      };
      if (input.attachments?.length) {
        payload.attachment = input.attachments.map((att) => ({
          name: att.filename,
          content: att.content.toString('base64'),
        }));
      }
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'api-key': brevoKey,
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(`Brevo email failed (${res.status}): ${errBody || res.statusText}`);
      }
      return;
    }

    const port = Number(process.env.SMTP_PORT) || 465;
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
    });
    await transporter.sendMail({
      from: fromRaw,
      to: input.to,
      subject: input.subject,
      text: input.text,
      html: input.html,
      attachments: input.attachments,
    });
  }
}

function wrapEmailLayout(companyName: string, bodyHtml: string) {
  const safeBrand = escapeHtml(companyName || 'HRMS Portal');
  const initial = escapeHtml((companyName?.trim()[0] || 'H').toUpperCase());
  return `<!DOCTYPE html>
<html>
  <body style="margin:0;background:#F2F8F5;font-family:Arial,Helvetica,sans-serif;color:#182820;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#F2F8F5;padding:32px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border:1px solid #E1E8E4;border-radius:18px;overflow:hidden;box-shadow:0 8px 24px rgba(6,93,53,0.06);">
            <tr>
              <td style="padding:0;border-bottom:1px solid #EEF4F0;background:#ffffff;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                  <tr>
                    <td style="padding:16px 24px;vertical-align:middle;">
                      <span style="display:inline-block;width:30px;height:30px;line-height:30px;text-align:center;border-radius:8px;background:#065D35;color:#ffffff;font-size:15px;font-weight:800;vertical-align:middle;margin-right:10px;">${initial}</span>
                      <span style="font-size:16px;font-weight:800;color:#182820;vertical-align:middle;">${safeBrand}</span>
                    </td>
                    <td align="right" style="padding:0;vertical-align:top;width:150px;">
                      <img src="${EMAIL_ASSETS.headerWave}" alt="" width="150" style="display:block;border:0;max-width:150px;height:auto;" />
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:26px 26px 22px;">
                ${bodyHtml}
                <div style="margin-top:22px;padding-top:14px;border-top:1px solid #EEF4F0;font-size:13px;line-height:1.5;color:#68766F;">
                  <div>Regards,</div>
                  <div style="font-weight:800;color:#182820;margin-top:2px;">${safeBrand}</div>
                </div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function parseSender(raw: string): { name?: string; email: string } {
  const match = raw.match(/^(.*?)\s*<([^>]+)>$/);
  if (match) {
    const name = match[1].trim().replace(/^["']|["']$/g, '');
    const email = match[2].trim();
    return name ? { name, email } : { email };
  }
  return { email: raw || 'noreply@hrms.local' };
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
