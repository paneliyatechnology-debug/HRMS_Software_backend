import { Injectable } from '@nestjs/common';
import nodemailer from 'nodemailer';
import type { UserRole } from '../user/user.model.js';

const ROLE_MAIL: Record<UserRole, { label: string; color: string; text: string }> = {
  SUPER_ADMIN: {
    label: 'Super Admin',
    color: '#0f172a',
    text: 'Your role is Super Admin. You can manage the platform, companies, and users. After you sign in, the admin workspace opens for you.',
  },
  ADMIN: {
    label: 'Company Admin',
    color: '#1b4332',
    text: 'Your role is Company Admin. You can manage your company and its users. After you sign in, the admin workspace opens for you.',
  },
  HR: {
    label: 'HR',
    color: '#0f4c5c',
    text: 'Your role is HR. You can open the HR workspace and view your own profile. After you sign in, the HR workspace opens for you.',
  },
  MANAGER: {
    label: 'Manager',
    color: '#7c2d12',
    text: 'Your role is Manager. You can open your workspace and view your own profile. After you sign in, the employee workspace opens for you.',
  },
  SUPERVISOR: {
    label: 'Supervisor',
    color: '#9a3412',
    text: 'Your role is Supervisor. You can view your team, manage their attendance, and approve their leave. After you sign in, your workspace opens for you.',
  },
  EMPLOYEE: {
    label: 'Employee',
    color: '#312e81',
    text: 'Your role is Employee. You can open your workspace and view your own profile. After you sign in, the employee workspace opens for you.',
  },
};

@Injectable()
export class MailService {
  async sendUserLogin(to: string, name: string, role: UserRole, companyName: string, password: string) {
    const theme = ROLE_MAIL[role];
    await this.send(
      to,
      `Your ${companyName} ${theme.label} login`,
      `Welcome to ${companyName}`,
      `Hello ${name},`,
      `You are a user of ${companyName}. ${theme.text}`,
      to,
      password,
      theme.color,
      `${theme.label} · ${companyName}`,
    );
  }

  async sendLoginPassword(to: string, name: string, companyName: string, password: string) {
    await this.send(
      to,
      `${companyName} HRMS admin login`,
      'Your company is registered',
      `Hello ${name},`,
      `${companyName} is registered on HRMS. Use the login below to sign in as the company admin.`,
      to,
      password,
    );
  }

  async sendOfferLetter(to: string, name: string, companyName: string, designation: string, pdf: Buffer, fileName: string, verifyLink: string) {
    const safeName = escapeHtml(name);
    const safeCompany = escapeHtml(companyName);
    const safeRole = escapeHtml(designation);
    const safeLink = escapeHtml(verifyLink);
    await this.deliverEmail({
      to,
      subject: `Offer letter from ${companyName}`,
      text: `Hello ${name},\n\n${companyName} is offering you the position of ${designation}. The offer letter is attached as a PDF.\n\nVerify your email:\n${verifyLink}\n`,
      html: `<!DOCTYPE html>
<html>
  <body style="margin:0;background:#f4f7f5;font-family:Arial,sans-serif;color:#1f2933;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f7f5;padding:32px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background:#ffffff;border:1px solid #e6eee9;border-radius:16px;overflow:hidden;">
            <tr>
              <td style="background:#1b4332;padding:22px 28px;color:#ffffff;font-size:18px;font-weight:700;">${safeCompany}</td>
            </tr>
            <tr>
              <td style="padding:28px;">
                <h1 style="margin:0 0 12px;font-size:22px;color:#1b4332;">Your offer letter</h1>
                <p style="margin:0 0 8px;font-size:15px;line-height:1.5;">Hello ${safeName},</p>
                <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#52606d;">${safeCompany} is offering you the position of ${safeRole}. The offer letter is attached as a PDF. Verify your email so HR can add you as an employee.</p>
                <a href="${safeLink}" style="display:inline-block;background:#1b4332;color:#ffffff;text-decoration:none;padding:12px 18px;border-radius:10px;font-weight:700;">Verify email</a>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`,
      attachments: [{ filename: fileName, content: pdf, contentType: 'application/pdf' }],
    });
  }

  async sendPlanReminder(to: string, companyName: string, planName: string, endsOn: string) {
    const safeCompany = escapeHtml(companyName);
    const safePlan = escapeHtml(planName);
    const safeDate = escapeHtml(endsOn);
    await this.deliverEmail({
      to,
      subject: `Your ${planName} plan expires tomorrow`,
      text: `Hello ${companyName},\n\nYour ${planName} plan expires on ${endsOn}. Please recharge the plan.\n`,
      html: `<!DOCTYPE html>
<html>
  <body style="margin:0;background:#f4f7f5;font-family:Arial,sans-serif;color:#1f2933;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f7f5;padding:32px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background:#ffffff;border:1px solid #e6eee9;border-radius:16px;overflow:hidden;">
            <tr>
              <td style="background:#1b4332;padding:22px 28px;color:#ffffff;font-size:18px;font-weight:700;">HRMS</td>
            </tr>
            <tr>
              <td style="padding:28px;">
                <h1 style="margin:0 0 12px;font-size:22px;color:#1b4332;">Your plan expires tomorrow</h1>
                <p style="margin:0 0 8px;font-size:15px;line-height:1.5;">Hello ${safeCompany},</p>
                <p style="margin:0;font-size:15px;line-height:1.5;color:#52606d;">Your ${safePlan} plan expires on ${safeDate}. Please recharge the plan.</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`,
    });
  }

  async sendResetLink(to: string, name: string, link: string) {
    const safeName = escapeHtml(name);
    const safeLink = escapeHtml(link);
    const html = `<!DOCTYPE html>
<html>
  <body style="margin:0;background:#f4f7f5;font-family:Arial,sans-serif;color:#1f2933;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f7f5;padding:32px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background:#ffffff;border:1px solid #e6eee9;border-radius:16px;overflow:hidden;">
            <tr>
              <td style="background:#1b4332;padding:22px 28px;color:#ffffff;font-size:18px;font-weight:700;">HRMS</td>
            </tr>
            <tr>
              <td style="padding:28px;">
                <h1 style="margin:0 0 12px;font-size:22px;color:#1b4332;">Reset your password</h1>
                <p style="margin:0 0 8px;font-size:15px;line-height:1.5;">Hello ${safeName},</p>
                <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#52606d;">Choose a new password for your HRMS account. This link expires in 30 minutes.</p>
                <a href="${safeLink}" style="display:inline-block;background:#1b4332;color:#ffffff;text-decoration:none;padding:12px 18px;border-radius:10px;font-weight:700;">Open password form</a>
                <p style="margin:20px 0 0;font-size:13px;line-height:1.5;color:#7b8794;">If you did not ask for this, ignore this email.</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
    await this.deliverEmail({
      to,
      subject: 'Reset your HRMS password',
      text: `Hello ${name},\n\nOpen this form to choose a new password:\n${link}\n\nThis link expires in 30 minutes.`,
      html,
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
    color = '#1b4332',
    roleLabel = '',
  ) {
    const safe = {
      heading: escapeHtml(heading),
      greeting: escapeHtml(greeting),
      message: escapeHtml(message),
      email: escapeHtml(email),
      password: escapeHtml(password),
      color: escapeHtml(color),
      roleLabel: escapeHtml(roleLabel),
    };
    const roleBadge = safe.roleLabel
      ? `<div style="display:inline-block;margin:0 0 16px;background:${safe.color};color:#ffffff;border-radius:999px;padding:6px 12px;font-size:12px;font-weight:700;">${safe.roleLabel}</div>`
      : '';

    const html = `<!DOCTYPE html>
<html>
  <body style="margin:0;background:#f4f7f5;font-family:Arial,sans-serif;color:#1f2933;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f7f5;padding:32px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background:#ffffff;border:1px solid #e6eee9;border-radius:16px;overflow:hidden;">
            <tr>
              <td style="background:${safe.color};padding:22px 28px;color:#ffffff;font-size:18px;font-weight:700;">
                HRMS
              </td>
            </tr>
            <tr>
              <td style="padding:28px;">
                ${roleBadge}
                <h1 style="margin:0 0 12px;font-size:22px;color:${safe.color};">${safe.heading}</h1>
                <p style="margin:0 0 8px;font-size:15px;line-height:1.5;">${safe.greeting}</p>
                <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:#52606d;">${safe.message}</p>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f7f5;border-radius:12px;">
                  <tr>
                    <td style="padding:16px 18px;font-size:14px;line-height:1.7;">
                      <div style="color:#52606d;">Login email</div>
                      <div style="font-weight:700;color:#1f2933;">${safe.email}</div>
                      <div style="height:10px;"></div>
                      <div style="color:#52606d;">Password</div>
                      <div style="font-weight:700;color:${safe.color};font-size:16px;">${safe.password}</div>
                    </td>
                  </tr>
                </table>
                <p style="margin:20px 0 0;font-size:13px;line-height:1.5;color:#7b8794;">Sign in with this email and password. Do not share this email.</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

    const text = `${heading}\n\n${greeting}\n${message}\n\nLogin email: ${email}\nPassword: ${password}`;

    await this.deliverEmail({
      to,
      subject,
      text,
      html,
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
