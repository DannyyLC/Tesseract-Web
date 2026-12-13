import { Inject, Injectable } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import * as handlebars from 'handlebars';
import * as fs from 'fs';
import * as path from 'path';
import { randomInt } from 'crypto';
import { StartVerificationFlowDto } from '@/identity/auth/dto/start-verification-flow.dto';
import { PrismaService } from '@/platform/database/prisma.service';
import { WINSTON_MODULE_PROVIDER } from 'nest-winston';
import { Logger } from 'winston';
import { DEFAULT_LOCALE, SupportedLocale } from '@/platform/common/types/locale.type';

/** Compila las dos variantes de un template (`_es`/default y `_en`) y elige por locale. */
class BilingualTemplate {
  private readonly es: handlebars.TemplateDelegate;
  private readonly en: handlebars.TemplateDelegate;

  constructor(esFile: handlebars.TemplateDelegate, enFile: handlebars.TemplateDelegate) {
    this.es = esFile;
    this.en = enFile;
  }

  render(locale: SupportedLocale, context: Record<string, unknown>): string {
    return (locale === 'en' ? this.en : this.es)(context);
  }
}

@Injectable()
export class EmailService {
  private transporter: nodemailer.Transporter;
  private emailVerificationTemplate: BilingualTemplate;
  private emailInvitationTemplate: BilingualTemplate;
  private emailPasswordResetTemplate: BilingualTemplate;
  private emailOrganizationExistsTemplate: BilingualTemplate;
  private emailAccountExistsTemplate: BilingualTemplate;
  private superAdminInvitationTemplate: BilingualTemplate;
  private emailServiceRequestTemplate: handlebars.TemplateDelegate;
  // Alerta interna de un cron, sin request-context de locale, específica del régimen
  // fiscal mexicano (CFDI/SAT) — se deja en español a propósito, no es contenido bilingüe.
  private cfdiFailuresAlertTemplate: handlebars.TemplateDelegate;
  private whatsappTemplateStatusAlertTemplate: handlebars.TemplateDelegate;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
  ) {
    this.transporter = nodemailer.createTransport(
      {
        host: process.env.SMTP_HOST ?? 'smtp-relay.brevo.com',
        port: Number(process.env.SMTP_PORT),
        secure: process.env.MAILER_SECURE === 'true',
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS,
        },
      } as nodemailer.TransportOptions,
      {
        from: {
          name: 'No-reply',
          address: process.env.SMTP_EMAIL_FROM ?? '',
        },
      },
    );

    this.emailVerificationTemplate = new BilingualTemplate(
      this.loadTemplate('email_verification_view.hbs'),
      this.loadTemplate('email_verification_view_en.hbs'),
    );
    this.superAdminInvitationTemplate = new BilingualTemplate(
      this.loadTemplate('super_admin_invitation.hbs'),
      this.loadTemplate('super_admin_invitation_en.hbs'),
    );
    this.emailInvitationTemplate = new BilingualTemplate(
      this.loadTemplate('email_invitation_view.hbs'),
      this.loadTemplate('email_invitation_view_en.hbs'),
    );
    this.emailPasswordResetTemplate = new BilingualTemplate(
      this.loadTemplate('restore_password_es.hbs'),
      this.loadTemplate('restore_password_en.hbs'),
    );
    this.emailOrganizationExistsTemplate = new BilingualTemplate(
      this.loadTemplate('email_organization_exists.hbs'),
      this.loadTemplate('email_organization_exists_en.hbs'),
    );
    this.emailAccountExistsTemplate = new BilingualTemplate(
      this.loadTemplate('email_account_exists.hbs'),
      this.loadTemplate('email_account_exists_en.hbs'),
    );
    this.emailServiceRequestTemplate = this.loadTemplate('request_services_info.hbs');
    this.cfdiFailuresAlertTemplate = this.loadTemplate('cfdi_failures_alert.hbs');
    this.whatsappTemplateStatusAlertTemplate = this.loadTemplate('whatsapp_template_status_alert.hbs');
  }

  private loadTemplate(templateName: string): handlebars.TemplateDelegate {
    const templatesFolderPath = path.join(__dirname, './html_templates');
    const templatePath = path.join(templatesFolderPath, templateName);

    const templateSource = fs.readFileSync(templatePath, 'utf8');
    return handlebars.compile(templateSource);
  }

  async sendVerificationCodeByEmail(
    payload: StartVerificationFlowDto,
    locale: SupportedLocale = DEFAULT_LOCALE,
  ): Promise<
    | { sentMessageInfo: nodemailer.SentMessageInfo; verificationCode: string }
    | { sentMessageInfo: null; verificationCode: string }
  > {
    const verificationCode = await this.generateVerificationCode();
    let sentMessageInfo: nodemailer.SentMessageInfo;
    try {
      sentMessageInfo = await this.transporter.sendMail({
        to: payload.email,
        subject: locale === 'en' ? 'Email Verification' : 'Verificación de Email',
        html: this.emailVerificationTemplate.render(locale, {
          verificationCode,
          name: payload.userName,
        }),
      });
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `startVerificationEmailFlow >> Error enviando email a ${payload.email}: ${errorMessage}`,
      );
      return { sentMessageInfo: null, verificationCode };
    }

    return {
      sentMessageInfo,
      verificationCode,
    };
  }

  async sendOrganizationInvitationToEmail(
    email: string,
    organizationName: string,
    locale: SupportedLocale = DEFAULT_LOCALE,
  ): Promise<{ sentMessageInfo: nodemailer.SentMessageInfo; verificationCode: string } | null> {
    let sentMessageInfo: nodemailer.SentMessageInfo;
    const verificationCode = await this.generateVerificationCode();

    try {
      sentMessageInfo = await this.transporter.sendMail({
        to: email,
        subject:
          locale === 'en'
            ? `Invitation to join ${organizationName}`
            : `Invitación para unirte a ${organizationName}`,
        html: this.emailInvitationTemplate.render(locale, {
          inviteUrl: `${process.env.FRONTEND_URL ?? 'http://localhost:3001'}/accept-invitation?code=${verificationCode}&email=${encodeURIComponent(email)}`,
          organizationName,
        }),
      });
      return { sentMessageInfo, verificationCode };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `sendOrganizationInvitationToEmail >> Error enviando email a ${email}: ${errorMessage}`,
      );
      return null;
    }
  }

  /**
   * Invitación al equipo de soporte (super admin). El enlace lleva el token en claro: es la única
   * vez que existe fuera del correo, porque en la base solo queda su hash.
   *
   * @returns si se pudo entregar al SMTP.
   */
  async sendSuperAdminInvitation(
    email: string,
    params: { name: string; inviterName: string; inviteUrl: string; expiresInHours: number },
    locale: SupportedLocale = DEFAULT_LOCALE,
  ): Promise<boolean> {
    try {
      await this.transporter.sendMail({
        to: email,
        subject:
          locale === 'en'
            ? 'Invitation to the Tesseract support team'
            : 'Invitación al equipo de soporte de Tesseract',
        html: this.superAdminInvitationTemplate.render(locale, params),
      });
      return true;
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`sendSuperAdminInvitation >> Error enviando la invitación: ${errorMessage}`);
      return false;
    }
  }

  private async generateVerificationCode(): Promise<string> {
    let verificationCode;
    let isVerificationCodeDuplicate;
    do {
      // `randomInt` y no `Math.random`: el código es una credencial y necesita un generador
      // criptográfico, no uno cuya secuencia se puede reconstruir a partir de salidas previas.
      verificationCode = randomInt(100000, 1000000).toString();
      isVerificationCodeDuplicate = await this.prisma.userVerification.findFirst({
        where: { verificationCode },
      });
    } while (isVerificationCodeDuplicate);
    return verificationCode;
  }

  async sendPasswordResetCodeByEmail(
    email: string,
    locale: SupportedLocale = DEFAULT_LOCALE,
  ): Promise<{
    sentMessageInfo: unknown;
    verificationCode: string;
  } | null> {
    const verificationCode = await this.generateVerificationCode();
    let sentMessageInfo: unknown;
    try {
      sentMessageInfo = await this.transporter.sendMail({
        to: email,
        subject:
          locale === 'en' ? 'Password reset code' : 'Código de restablecimiento de contraseña',
        html: this.emailPasswordResetTemplate.render(locale, {
          verificationCode,
        }),
      });
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `sendPasswordResetCodeByEmail >> Error enviando email a ${email}: ${errorMessage}`,
      );
      return null;
    }
    return { sentMessageInfo, verificationCode };
  }

  async sendOrganizationExistsEmail(
    email: string,
    organizationName: string,
    locale: SupportedLocale = DEFAULT_LOCALE,
  ): Promise<unknown> {
    try {
      return await this.transporter.sendMail({
        to: email,
        subject:
          locale === 'en'
            ? `Invitation to join ${organizationName}`
            : `Invitación para unirte a ${organizationName}`,
        html: this.emailOrganizationExistsTemplate.render(locale, {
          organizationName,
        }),
      });
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `sendOrganizationExistsEmail >> Error enviando email a ${email}: ${errorMessage}`,
      );
      return null;
    }
  }

  /**
   * Aviso para quien intenta registrarse con un correo que ya tiene cuenta. Sustituye al
   * código de verificación: la pantalla del signup responde igual exista o no la cuenta,
   * y solo el dueño del correo se entera de que ya está registrado.
   */
  async sendAccountExistsEmail(
    email: string,
    locale: SupportedLocale = DEFAULT_LOCALE,
  ): Promise<unknown> {
    const frontendUrl = process.env.FRONTEND_URL ?? 'http://localhost:3001';
    try {
      return await this.transporter.sendMail({
        to: email,
        subject: locale === 'en' ? 'You already have an account' : 'Ya tienes una cuenta',
        html: this.emailAccountExistsTemplate.render(locale, {
          loginUrl: `${frontendUrl}/${locale}/login`,
          forgotPasswordUrl: `${frontendUrl}/${locale}/forgot-password`,
        }),
      });
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `sendAccountExistsEmail >> Error enviando email a ${email}: ${errorMessage}`,
      );
      return null;
    }
  }

  async sendServiceRequestEmail(
    fromEmail: string,
    targetEmail: string,
    userEmail: string,
    userName: string,
    subject: string,
    userMessage: string,
    organizationName: string,
    organizationId: string,
    date: string,
  ): Promise<unknown> {
    try {
      return await this.transporter.sendMail({
        from: fromEmail,
        to: targetEmail,
        subject: `Solicitud de Info: ${subject}`,
        html: this.emailServiceRequestTemplate({
          user_email: userEmail,
          user_name: userName,
          subject,
          user_message: userMessage,
          organization_name: organizationName,
          organization_id: organizationId,
          date,
        }),
      });
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `sendServiceRequestEmail >> Error enviando email a ${targetEmail}: ${errorMessage}`,
      );
      return null;
    }
  }

  /**
   * Aviso interno de facturas que no se pudieron timbrar.
   *
   * **Un correo por barrido, no uno por factura.** Los fallos de este tipo son de configuración
   * —CSD vencido, timbres agotados, PAC caído— y cuando ocurren fallan todas las facturas a la
   * vez. Cuarenta correos idénticos diciendo lo mismo se convierten en ruido que se filtra a
   * spam en la segunda semana, justo antes de que haga falta leerlos.
   *
   * Por eso recibe las causas ya agrupadas: cuántas facturas por cada mensaje de error.
   */
  async sendCfdiFailuresAlert(
    targetEmail: string,
    failedCount: number,
    causes: { message: string; count: number }[],
  ): Promise<unknown> {
    try {
      return await this.transporter.sendMail({
        to: targetEmail,
        subject: `[Tesseract] ${failedCount} factura(s) sin timbrar`,
        html: this.cfdiFailuresAlertTemplate({
          failed_count: failedCount,
          date: new Date().toLocaleDateString('es-MX'),
          causes: causes.map((cause) => ({ ...cause, isSingle: cause.count === 1 })),
        }),
      });
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `sendCfdiFailuresAlert >> Error enviando email a ${targetEmail}: ${errorMessage}`,
      );
      return null;
    }
  }

  /**
   * Aviso interno de que una plantilla de WhatsApp pasó a rechazada, pausada o deshabilitada: los
   * seguimientos que la usan van a fallar. Uno por evento; nunca lanza.
   */
  async sendWhatsappTemplateStatusAlert(
    targetEmail: string,
    alert: {
      templateName: string;
      language: string;
      status: string;
      previousStatus: string | null;
      reason: string | null;
      provider: string;
      wabaId: string;
      numbers: { organization: string; number: string }[];
    },
  ): Promise<unknown> {
    try {
      return await this.transporter.sendMail({
        to: targetEmail,
        subject: `[Tesseract] Plantilla de WhatsApp ${alert.status}: ${alert.templateName}`,
        html: this.whatsappTemplateStatusAlertTemplate({
          template_name: alert.templateName,
          language: alert.language,
          status: alert.status,
          previous_status: alert.previousStatus,
          reason: alert.reason,
          provider: alert.provider,
          waba_id: alert.wabaId,
          numbers: alert.numbers,
        }),
      });
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `sendWhatsappTemplateStatusAlert >> Error enviando email a ${targetEmail}: ${errorMessage}`,
      );
      return null;
    }
  }
}
