import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { randomStringGenerator } from '@nestjs/common/utils/random-string-generator.util';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { plainToClass } from 'class-transformer';
import * as crypto from 'crypto';
import { ForgotService } from 'src/forgot/forgot.service';
import { InviteStatusEnum } from 'src/mail-history-statuses/mail-history-status.enum';
import { MailHistory } from 'src/mail-history/entities/mail-history.entity';
import { MailHistoryService } from 'src/mail-history/mail-history.service';
import { MailData } from 'src/mail/interfaces/mail-data.interface';
import { MailService } from 'src/mail/mail.service';
import { Role } from 'src/roles/entities/role.entity';
import { RoleEnum } from 'src/roles/roles.enum';
import { SocialInterface } from 'src/social/interfaces/social.interface';
import { Status } from 'src/statuses/entities/status.entity';
import { StatusEnum } from 'src/statuses/statuses.enum';
import { UsersService } from 'src/users/users.service';
import { HttpStatusMessage } from 'src/utils/enums/http-error-message.enum';
import { logLog, logWarn } from 'src/utils/log-utils';
import { User } from '../users/entities/user.entity';
import { LoginResponseType } from '../utils/types/auth/login-response.type';
import { Nullable } from '../utils/types/nullable.type';
import { AuthProvidersEnum } from './auth-providers.enum';
import { AuthCpfLoginDto } from './dto/auth-cpf-login.dto';
import { AuthEmailLoginDto } from './dto/auth-email-login.dto';
import { AuthRegisterLoginDto } from './dto/auth-register-login.dto';
import { AuthResendEmailDto } from './dto/auth-resend-mail.dto';
import { AuthUpdateDto } from './dto/auth-update.dto';
import { CustomLogger } from 'src/utils/custom-logger';

@Injectable()
export class AuthService {
  private logger = new CustomLogger('AuthService', { timestamp: true });

  constructor(
    private jwtService: JwtService,
    private usersService: UsersService,
    private forgotService: ForgotService,
    private mailService: MailService,
    private mailHistoryService: MailHistoryService,
  ) { }

  private getResetPasswordRedirectTo(user: User): string {
    switch (user.role?.id) {
      case RoleEnum.agentes:
        return '/agentes/sign-in';
      case RoleEnum.master:
      case RoleEnum.master_ti:
      case RoleEnum.admin:
        return '/admin/sign-in';
      case RoleEnum.lancador_financeiro:
      case RoleEnum.aprovador_financeiro:
        return '/financeiro/sign-in';
      default:
        return '/sign-in';
    }
  }

  async validateLogin(
    loginDto: AuthEmailLoginDto,
    onlyAdmin: boolean,
  ): Promise<LoginResponseType> {
    const user = await this.usersService.findOne({
      email: loginDto.email,
    });
    const expectedRoles = onlyAdmin
      ? [
        RoleEnum.master,
        RoleEnum.master_ti,
        RoleEnum.admin,
        RoleEnum.aprovador_financeiro,
        RoleEnum.lancador_financeiro,
      ]
      : [RoleEnum.user];

    if (!user || (user?.role && !expectedRoles.includes(user.role.id))) {
      throw new HttpException(
        {
          error: HttpStatusMessage.UNAUTHORIZED,
          details: {
            email: 'notFound',
            onlyAdmin: onlyAdmin,
            expectedRoles: expectedRoles,
            role: user?.role,
          },
        },
        HttpStatus.UNAUTHORIZED,
      );
    }

    if (user.provider !== AuthProvidersEnum.email) {
      throw new HttpException(
        {
          error: HttpStatusMessage.UNAUTHORIZED,
          details: {
            email: `needLoginViaProvider:${user.provider}`,
          },
        },
        HttpStatus.UNAUTHORIZED,
      );
    }

    const isValidPassword = await bcrypt.compare(
      loginDto.password,
      user.password,
    );

    if (!isValidPassword) {
      throw new HttpException(
        {
          error: HttpStatusMessage.UNAUTHORIZED,
          details: {
            password: 'incorrectPassword',
          },
        },
        HttpStatus.UNAUTHORIZED,
      );
    }

    this.exigirUsuarioAtivo(user);

    const token = this.jwtService.sign({
      id: user.id,
      role: user.role,
    });

    return { token, user };
  }

  /** Usuário inativo não entra no sistema (só o status inativo bloqueia; cadastro sem status segue como era). */
  private exigirUsuarioAtivo(user: User): void {
    if (user.status?.id === StatusEnum.inactive) {
      throw new HttpException(
        {
          error: HttpStatusMessage.UNAUTHORIZED,
          details: { status: 'notActive' },
        },
        HttpStatus.UNAUTHORIZED,
      );
    }
  }

  async validateCpfLogin(loginDto: AuthCpfLoginDto): Promise<LoginResponseType> {
    const normalizedCpf = String(loginDto.cpf ?? '').replace(/\D/g, '');
    const users = await this.usersService.findManyByNormalizedCpf(normalizedCpf);
    const user = users.length === 1 ? users[0] : null;
    const expectedRoles = [RoleEnum.agentes];

    if (!user || (user?.role && !expectedRoles.includes(user.role.id))) {
      throw new HttpException(
        {
          error: HttpStatusMessage.UNAUTHORIZED,
          details: {
            cpf: users.length > 1 ? 'duplicated' : 'notFound',
            expectedRoles,
            role: user?.role,
          },
        },
        HttpStatus.UNAUTHORIZED,
      );
    }

    if (
      user.provider !== AuthProvidersEnum.email &&
      user.provider !== AuthProvidersEnum.local
    ) {
      throw new HttpException(
        {
          error: HttpStatusMessage.UNAUTHORIZED,
          details: {
            cpf: `needLoginViaProvider:${user.provider}`,
          },
        },
        HttpStatus.UNAUTHORIZED,
      );
    }


    const isValidPassword = await bcrypt.compare(
      loginDto.password,
      user.password,
    );

    if (!isValidPassword) {
      throw new HttpException(
        {
          error: HttpStatusMessage.UNAUTHORIZED,
          details: {
            password: 'incorrectPassword',
          },
        },
        HttpStatus.UNAUTHORIZED,
      );
    }

    this.exigirUsuarioAtivo(user);

    const token = this.jwtService.sign({
      id: user.id,
      role: user.role,
    });

    return { token, user };
  }

  async validateSocialLogin(
    authProvider: string,
    socialData: SocialInterface,
  ): Promise<LoginResponseType> {
    let user: Nullable<User>;
    const socialEmail = socialData.email?.toLowerCase();

    const userByEmail = await this.usersService.findOne({
      email: socialEmail,
    });

    user = await this.usersService.findOne({
      socialId: socialData.id,
      provider: authProvider,
    });

    if (user) {
      if (socialEmail && !userByEmail) {
        user.email = socialEmail;
      }
      await this.usersService.update(user.id, user);
    } else if (userByEmail) {
      user = userByEmail;
    } else {
      const role = plainToClass(Role, {
        id: RoleEnum.user,
      });
      const status = plainToClass(Status, {
        id: StatusEnum.active,
      });

      user = await this.usersService.create({
        email: socialEmail ?? null,
        firstName: socialData.firstName ?? null,
        lastName: socialData.lastName ?? null,
        socialId: socialData.id,
        provider: authProvider,
        role,
        status,
      });

      user = await this.usersService.findOne({
        id: user.id,
      });
    }

    if (!user) {
      throw new HttpException(
        {
          error: HttpStatusMessage.UNAUTHORIZED,
          details: {
            user: 'userNotFound',
          },
        },
        HttpStatus.UNAUTHORIZED,
      );
    }

    this.exigirUsuarioAtivo(user);

    const jwtToken = this.jwtService.sign({
      id: user.id,
      role: user.role,
    });

    return {
      token: jwtToken,
      user,
    };
  }

  async register(dto: AuthRegisterLoginDto): Promise<void | object> {
    let hash = crypto
      .createHash('sha256')
      .update(randomStringGenerator())
      .digest('hex');
    while (await this.mailHistoryService.findOne({ hash })) {
      hash = crypto
        .createHash('sha256')
        .update(randomStringGenerator())
        .digest('hex');
    }

    await this.usersService.create({
      ...dto,
      email: dto.email,
      fullName: dto.fullName,
      role: {
        id: RoleEnum.user,
      } as Role,
      status: {
        id: StatusEnum.inactive,
      } as Status,
      hash,
    });

    const { mailConfirmationLink } =
      await this.mailService.sendConcludeRegistration({
        to: dto.email,
        data: {
          hash,
          userName: dto.fullName,
          roleId: RoleEnum.user,
        },
      });

    return { link: mailConfirmationLink };
  }

  /**
   * @throws `HttpException`
   */
  private async getUser(id: number): Promise<User> {
    const user = await this.usersService.getOne({ id });
    if (!user || !user?.email || !user?.hash) {
      throw new HttpException(
        {
          error: {
            expectedUserId: id,
            user: {
              ...(!user ? { id: 'not found' } : {}),
              ...(user && !user.email ? { email: 'field is empty' } : {}),
              ...(user && !user.hash ? { hash: 'field is empty' } : {}),
            },
          },
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    return user;
  }

  /**
   * @throws `HttpException`
   */
  private async getMailHistory(user: User): Promise<MailHistory> {
    const invite = await this.mailHistoryService.findRecentByUser(user);
    if (!invite) {
      throw new HttpException(
        {
          error: 'invite not found',
          details: {
            userId: user.id,
          },
        },
        HttpStatus.NOT_FOUND,
      );
    }
    return invite;
  }

  /**
   * @throws `HttpException`
   */
  async performSendRegisterEmail(
    user: User,
    userMailHistory: MailHistory,
    logContext: string,
  ) {
    const isActiveUser = user.status?.id === StatusEnum.active;
    const hash = isActiveUser
      ? await this.mailHistoryService.generateHash()
      : (userMailHistory.hash as string);

    const mailData: MailData<{ hash: string; to: string; userName: string; roleId?: number }> = {
      to: user.email as string,
      data: {
        hash,
        to: user.email as string,
        userName: user.fullName as string,
        roleId: user.role?.id,
      },
    };
    const mailResponse = await this.mailService.sendConcludeRegistration(
      mailData,
    );
    const mailSentInfo = mailResponse.mailSentInfo;
    if (mailSentInfo.success === true) {
      let sentMailHistory = userMailHistory;
      if (isActiveUser) {
        // The user already concluded registration once; a stale/reused hash
        // would be dead on arrival (see AuthLicenseeService), so a resend
        // mints a fresh single-use invite and retires the old one.
        sentMailHistory = await this.mailHistoryService.create(
          {
            user: { id: user.id },
            hash,
            email: user.email as string,
            inviteStatus: { id: InviteStatusEnum.sent },
            sentAt: new Date(Date.now()),
          },
          `AuthService.${logContext}`,
        );
        await this.mailHistoryService.softDelete(userMailHistory.id);
      } else {
        if (userMailHistory.inviteStatus.id === InviteStatusEnum.queued) {
          userMailHistory.setInviteStatus(InviteStatusEnum.sent);
        }
        userMailHistory.sentAt = new Date(Date.now());
        await this.mailHistoryService.update(
          userMailHistory.id,
          {
            inviteStatus: userMailHistory.inviteStatus,
            sentAt: userMailHistory.sentAt,
          },
          `AuthService.${logContext}`,
        );
      }
      logLog(this.logger,
        `Email de cadastro enviado com sucesso (${sentMailHistory.getLogInfoStr()})`,
        logContext);
    } else {
      throw new HttpException(
        {
          error: HttpStatus.INTERNAL_SERVER_ERROR,
          details: {
            mailSentInfo,
          },
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * @throws `HttpException`
   */
  async sendRegisterEmail(user: User, userMailHistory: MailHistory) {
    const THIS_METHOD = this.sendRegisterEmail.name;
    await this.performSendRegisterEmail(user, userMailHistory, THIS_METHOD);
  }

  async validateQuota(): Promise<number> {
    const quota = await this.mailHistoryService.getRemainingQuota();
    if (quota <= 0) {
      throw new HttpException(
        {
          error: 'no daily quota available to resend email',
          details: {
            remainingQuota: quota,
          },
        },
        HttpStatus.NOT_FOUND,
      );
    } else {
      return quota;
    }
  }

  /**
   * @throws `HttpException`
   */
  async resendRegisterMail(args: AuthResendEmailDto): Promise<void> {
    const THIS_METHOD = this.resendRegisterMail.name;
    const user = await this.getUser(args.id);
    const userMailHsitory = await this.getMailHistory(user);
    await this.validateQuota();
    await this.performSendRegisterEmail(user, userMailHsitory, THIS_METHOD);
  }

  async confirmEmail(hash: string): Promise<void> {
    const user = await this.usersService.findOne({
      hash,
    });

    if (!user) {
      throw new HttpException(
        {
          error: `notFound`,
        },
        HttpStatus.NOT_FOUND,
      );
    }

    user.hash = null;
    user.status = plainToClass(Status, {
      id: StatusEnum.active,
    });
    await user.save();
  }

  async forgotPassword(email: string): Promise<void | object> {
    await this.validateQuota();
    const user = await this.usersService.findOne({
      email,
    });

    const returnMessage = {
      info: 'if email exists, an email should be sent.',
    };

    if (!user) {
      logWarn(this.logger, `forgotPassword(): email '${email}' does not exists`);
      return returnMessage;
    }

    const hash = await this.forgotService.generateHash();

    await this.forgotService.create({
      hash,
      user,
    });

    try {
      const mailSentInfo = await this.mailService.sendForgotPassword({
        to: email,
        data: {
          hash,
        },
      });

      // Success
      if (mailSentInfo.success === true) {
        logLog(this.logger, 'Email redefinir senha enviado com sucesso.' +
          `\n    - Detalhes: ${JSON.stringify({ mailSentInfo })}`,
          'forgotPassword()');
        return returnMessage;
      }

      // SMTP error
      else {
        throw new HttpException(
          {
            error: HttpStatusMessage.INTERNAL_SERVER_ERROR,
            details: {
              mailSentInfo: mailSentInfo,
            },
          },
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }
    } catch (httpException) {
      // API error
      throw httpException;
    }
  }

  async resetPassword(hash: string, password: string): Promise<{ redirectTo: string }> {
    const forgot = await this.forgotService.findOne({
      where: {
        hash,
      },
    });

    if (!forgot) {
      throw new HttpException(
        {
          error: HttpStatusMessage.UNAUTHORIZED,
          details: {
            error: 'hash not found',
            hash,
          },
        },
        HttpStatus.UNAUTHORIZED,
      );
    }

    const user = forgot.user;
    user.password = password;

    await user.save();
    await this.forgotService.softDelete(forgot.id);

    return {
      redirectTo: this.getResetPasswordRedirectTo(user),
    };
  }

  async getResetPasswordRole(hash: string): Promise<{ roleId: number | null }> {
    const forgot = await this.forgotService.findOne({
      where: {
        hash,
      },
    });

    if (!forgot) {
      throw new HttpException(
        {
          error: HttpStatusMessage.UNAUTHORIZED,
          details: {
            error: 'hash not found',
            hash,
          },
        },
        HttpStatus.UNAUTHORIZED,
      );
    }

    return {
      roleId: forgot.user.role?.id ?? null,
    };
  }

  async me(user: User): Promise<Nullable<User>> {
    return this.usersService.findOne({
      id: user.id,
    });
  }

  async changePassword(
    user: User,
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    const userProfile = await this.usersService.findOne({ id: user.id });

    if (!userProfile) {
      throw new HttpException(
        { error: HttpStatusMessage.UNAUTHORIZED },
        HttpStatus.UNAUTHORIZED,
      );
    }

    const isCurrentPasswordValid = await bcrypt.compare(
      currentPassword,
      userProfile.password,
    );

    if (!isCurrentPasswordValid) {
      throw new HttpException(
        { error: 'Senha atual incorreta.' },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    // Usa usersService.update (UPDATE direto via query builder) em vez de
    // userProfile.save(), que tenta salvar relações não carregadas em cascata
    // e quebra com "Cannot read properties of undefined (reading 'joinColumns')".
    await this.usersService.update(user.id, { password: newPassword });
  }

  async update(user: User, userDto: AuthUpdateDto): Promise<Nullable<User>> {
    const userProfile = await this.usersService.findOne({ id: user.id });

    if (!userProfile || !(userProfile && userProfile?.cpfCnpj)) {
      throw new HttpException(
        {
          details: {
            token: 'valid token but decoded user data is invalid',
            user: {
              ...(!userProfile?.id
                ? { id: user?.id }
                : { id: 'userNotExists' }),
              ...(!(userProfile && userProfile?.cpfCnpj) && {
                cpfCnpj: 'invalidCpfCnpj',
              }),
            },
          },
        },
        HttpStatus.UNAUTHORIZED,
      );
    }

    userProfile.update(userDto);
    await this.usersService.update(user.id, userProfile);

    return userProfile;
  }
}
