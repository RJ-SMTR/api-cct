import { Provider } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import { ForgotService } from 'src/forgot/forgot.service';
import { InviteStatus } from 'src/mail-history-statuses/entities/mail-history-status.entity';
import { InviteStatusEnum } from 'src/mail-history-statuses/mail-history-status.enum';
import { MailHistory } from 'src/mail-history/entities/mail-history.entity';
import { MailHistoryService } from 'src/mail-history/mail-history.service';
import { MailRegistrationInterface } from 'src/mail/interfaces/mail-registration.interface';
import { MailSentInfo } from 'src/mail/interfaces/mail-sent-info.interface';
import { MailService } from 'src/mail/mail.service';
import { Role } from 'src/roles/entities/role.entity';
import { RoleEnum } from 'src/roles/roles.enum';
import { Status } from 'src/statuses/entities/status.entity';
import { StatusEnum } from 'src/statuses/statuses.enum';
import { User } from 'src/users/entities/user.entity';
import { UsersService } from 'src/users/users.service';
import { DeepPartial } from 'typeorm';
import { AuthProvidersEnum } from './auth-providers.enum';
import { AuthService } from './auth.service';

process.env.TZ = 'UTC';

describe('AuthService', () => {
  let authService: AuthService;
  let usersService: UsersService;
  let mailService: MailService;
  let mailHistoryService: MailHistoryService;
  let forgotService: ForgotService;
  let jwtService: JwtService;

  beforeEach(async () => {
    global.__localTzOffset = 0;

    const usersServiceMock = {
      provide: UsersService,
      useValue: {
        create: jest.fn(),
        getOne: jest.fn(),
        findOne: jest.fn(),
        findManyByNormalizedCpf: jest.fn(),
        update: jest.fn(),
        softDelete: jest.fn(),
      },
    } as Provider;
    const forgotServiceMock = {
      provide: ForgotService,
      useValue: {
        findOne: jest.fn(),
        create: jest.fn(),
        generateHash: jest.fn(),
        softDelete: jest.fn(),
      },
    } as Provider;
    const mailServiceMock = {
      provide: MailService,
      useValue: {
        sendConcludeRegistration: jest.fn(),
        sendForgotPassword: jest.fn(),
        reSendEmailBank: jest.fn(),
      },
    } as Provider;
    const mailHistoryServiceMock = {
      provide: MailHistoryService,
      useValue: {
        findOne: jest.fn(),
        findRecentByUser: jest.fn(),
        getOne: jest.fn(),
        getRemainingQuota: jest.fn(),
        update: jest.fn(),
        generateHash: jest.fn(),
        create: jest.fn(),
        softDelete: jest.fn(),
      },
    } as Provider;
    const jwtServiceMock = {
      provide: JwtService,
      useValue: {
        sign: jest.fn(),
      },
    } as Provider;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        jwtServiceMock,
        usersServiceMock,
        forgotServiceMock,
        mailServiceMock,
        mailHistoryServiceMock,
      ],
    }).compile();

    authService = module.get<AuthService>(AuthService);
    mailHistoryService = module.get<MailHistoryService>(MailHistoryService);
    forgotService = module.get<ForgotService>(ForgotService);
    mailService = module.get<MailService>(MailService);
    usersService = module.get<UsersService>(UsersService);
    jwtService = module.get<JwtService>(JwtService);
  });

  it('should be defined', () => {
    expect(authService).toBeDefined();
  });

  describe('validateCpfLogin', () => {
    it('should authenticate an agent by normalized cpf', async () => {
      const user = new User({
        id: 1,
        cpfCnpj: '16322676313',
        provider: AuthProvidersEnum.email,
        password: 'hashed-password',
      });
      user.role = new Role(RoleEnum.agentes);

      jest
        .spyOn(usersService, 'findManyByNormalizedCpf')
        .mockResolvedValue([user]);
      jest.spyOn(bcrypt, 'compare').mockImplementation(async () => true);
      jest.spyOn(jwtService, 'sign').mockReturnValue('token');

      const response = await authService.validateCpfLogin({
        cpf: '163.226.763-13',
        password: 'secret',
      });

      expect(usersService.findManyByNormalizedCpf).toHaveBeenCalledWith(
        '16322676313',
      );
      expect(response).toEqual({
        token: 'token',
        user,
      });
    });

    it('should authenticate an agent whose provider is local', async () => {
      const user = new User({
        id: 2,
        cpfCnpj: '16322676313',
        provider: AuthProvidersEnum.local,
        password: 'hashed-password',
      });
      user.role = new Role(RoleEnum.agentes);

      jest
        .spyOn(usersService, 'findManyByNormalizedCpf')
        .mockResolvedValue([user]);
      jest.spyOn(bcrypt, 'compare').mockImplementation(async () => true);
      jest.spyOn(jwtService, 'sign').mockReturnValue('token');

      const response = await authService.validateCpfLogin({
        cpf: '163.226.763-13',
        password: 'secret',
      });

      expect(response).toEqual({
        token: 'token',
        user,
      });
    });

    it('should reject an agent whose provider is neither email nor local', async () => {
      const user = new User({
        id: 3,
        cpfCnpj: '16322676313',
        provider: AuthProvidersEnum.google,
        password: 'hashed-password',
      });
      user.role = new Role(RoleEnum.agentes);

      jest
        .spyOn(usersService, 'findManyByNormalizedCpf')
        .mockResolvedValue([user]);

      await expect(
        authService.validateCpfLogin({
          cpf: '163.226.763-13',
          password: 'secret',
        }),
      ).rejects.toThrowError();
    });

    it('should not authenticate an inactive agent, even with the right password', async () => {
      const user = new User({
        id: 1,
        cpfCnpj: '16322676313',
        provider: AuthProvidersEnum.email,
        password: 'hashed-password',
      });
      user.role = new Role(RoleEnum.agentes);
      user.status = { id: StatusEnum.inactive } as any;

      jest.spyOn(usersService, 'findManyByNormalizedCpf').mockResolvedValue([user]);
      jest.spyOn(bcrypt, 'compare').mockImplementation(() => Promise.resolve(true));
      const sign = jest.spyOn(jwtService, 'sign').mockReturnValue('token');

      await expect(
        authService.validateCpfLogin({ cpf: '163.226.763-13', password: 'secret' }),
      ).rejects.toMatchObject({ status: 401, response: { details: { status: 'notActive' } } });
      expect(sign).not.toHaveBeenCalled();
    });
  });

  xdescribe('resendRegisterMail', () => {
    it('should throw exception when no mail quota available', async () => {
      // Arrange
      const user = new User({
        id: 1,
        email: 'user1@example.com',
        hash: 'hash_1',
      });
      const mailHistory = { id: 1, user: user, hash: 'hash_1' } as MailHistory;
      jest.spyOn(usersService, 'getOne').mockResolvedValue(user);
      jest
        .spyOn(mailHistoryService, 'findRecentByUser')
        .mockResolvedValue(mailHistory);
      jest.spyOn(mailHistoryService, 'getRemainingQuota').mockResolvedValue(0);

      // Act
      const response = authService.resendRegisterMail({ id: 1 });

      // Assert
      await expect(response).rejects.toThrowError();
    });

    it('should return success regardless of quota status', /**
     * Requirement: 2023/12/28 {@link https://github.com/RJ-SMTR/api-cct/issues/164#issuecomment-1871504885 #164 - GitHub}
     */ async () => {
      // Arrange
      const users = [
        new User({ id: 1, email: 'user1@mail.com', hash: 'hash_1' }),
        new User({ id: 2, email: 'user2@mail.com', hash: 'hash_2' }),
        new User({ id: 3, email: 'user3@mail.com', hash: 'hash_3' }),
      ];
      const mailResponse = {
        mailConfirmationLink: 'link',
        mailSentInfo: {
          success: true,
        },
      } as MailRegistrationInterface;
      const mailHistories = [
        new MailHistory({ id: 1, user: users[0], hash: 'hash_1' }),
        new MailHistory({ id: 2, user: users[1], hash: 'hash_2' }),
        new MailHistory({ id: 3, user: users[2], hash: 'hash_3' }),
      ];
      mailHistories[0].setInviteStatus(InviteStatusEnum.queued);
      mailHistories[1].setInviteStatus(InviteStatusEnum.sent);
      mailHistories[2].setInviteStatus(InviteStatusEnum.used);
      const dateNow = new Date('2023-01-01T10:00:00');
      const updatedMailHistory = {
        sentAt: dateNow,
        inviteStatus: new InviteStatus(InviteStatusEnum.sent),
      } as DeepPartial<MailHistory>;

      for (let i = 0; i < 3; i++) {
        jest.spyOn(usersService, 'getOne').mockResolvedValue(users[i]);
        jest
          .spyOn(mailHistoryService, 'findRecentByUser')
          .mockResolvedValue(mailHistories[i]);
        jest
          .spyOn(mailHistoryService, 'getRemainingQuota')
          .mockResolvedValue(1);
        jest
          .spyOn(mailService, 'sendConcludeRegistration')
          .mockResolvedValue(mailResponse);
        jest
          .spyOn(global.Date, 'now')
          .mockImplementation(() => dateNow.valueOf());

        // Act
        const responsePromise = authService.resendRegisterMail(users[i]);

        // Assert
        await expect(responsePromise).resolves.not.toThrowError();
        expect(mailHistoryService.update).toBeCalledWith(
          i + 1,
          updatedMailHistory,
          expect.any(String),
        );
      }
    });
  });

  describe('resendRegisterMail (latest invite)', () => {
    it('should use the latest invite returned by findRecentByUser', async () => {
      // Arrange
      const user = new User({
        id: 1,
        email: 'user1@mail.com',
        hash: 'hash_1',
      });
      const mailHistory = new MailHistory({
        id: 99,
        user: user,
        hash: 'latest_hash',
      });
      mailHistory.setInviteStatus(InviteStatusEnum.queued);
      const mailResponse = {
        mailConfirmationLink: 'link',
        mailSentInfo: {
          success: true,
        },
      } as MailRegistrationInterface;
      const dateNow = new Date('2023-01-01T10:00:00');

      jest.spyOn(usersService, 'getOne').mockResolvedValue(user);
      jest
        .spyOn(mailHistoryService, 'findRecentByUser')
        .mockResolvedValue(mailHistory);
      jest.spyOn(mailHistoryService, 'getRemainingQuota').mockResolvedValue(1);
      jest
        .spyOn(mailService, 'sendConcludeRegistration')
        .mockResolvedValue(mailResponse);
      jest
        .spyOn(global.Date, 'now')
        .mockImplementation(() => dateNow.valueOf());

      // Act
      await authService.resendRegisterMail({ id: 1 });

      // Assert
      expect(mailHistoryService.findRecentByUser).toBeCalledWith(user);
      expect(mailHistoryService.findOne).toBeCalledTimes(0);
      expect(mailHistoryService.update).toBeCalledWith(
        mailHistory.id,
        {
          inviteStatus: mailHistory.inviteStatus,
          sentAt: dateNow,
        },
        expect.any(String),
      );
    });

    it('preserves used when resending an invite that was already accessed', async () => {
      const user = new User({
        id: 2,
        email: 'user2@mail.com',
        hash: 'hash_2',
        status: new Status(StatusEnum.register),
      });
      const mailHistory = new MailHistory({
        id: 100,
        user,
        hash: 'accessed_hash',
      });
      mailHistory.setInviteStatus(InviteStatusEnum.used);
      const mailResponse = {
        mailConfirmationLink: 'link',
        mailSentInfo: {
          success: true,
        },
      } as MailRegistrationInterface;
      const dateNow = new Date('2023-01-01T11:00:00');

      jest.spyOn(usersService, 'getOne').mockResolvedValue(user);
      jest
        .spyOn(mailHistoryService, 'findRecentByUser')
        .mockResolvedValue(mailHistory);
      jest.spyOn(mailHistoryService, 'getRemainingQuota').mockResolvedValue(1);
      jest
        .spyOn(mailService, 'sendConcludeRegistration')
        .mockResolvedValue(mailResponse);
      jest
        .spyOn(global.Date, 'now')
        .mockImplementation(() => dateNow.valueOf());

      await authService.resendRegisterMail({ id: 2 });

      expect(mailHistoryService.update).toBeCalledWith(
        mailHistory.id,
        {
          inviteStatus: mailHistory.inviteStatus,
          sentAt: dateNow,
        },
        expect.any(String),
      );
    });

    it('sends the registration email, not the bank-data reminder, for an already active user', async () => {
      const user = new User({
        id: 2538,
        email: 'guardador@mail.com',
        hash: 'hash_2538',
        status: new Status(StatusEnum.active),
      });
      const mailHistory = new MailHistory({
        id: 200,
        user,
        hash: 'active_hash',
      });
      mailHistory.setInviteStatus(InviteStatusEnum.sent);
      const mailResponse = {
        mailConfirmationLink: 'link',
        mailSentInfo: {
          success: true,
        },
      } as MailRegistrationInterface;
      const dateNow = new Date('2023-01-01T12:00:00');

      jest.spyOn(usersService, 'getOne').mockResolvedValue(user);
      jest
        .spyOn(mailHistoryService, 'findRecentByUser')
        .mockResolvedValue(mailHistory);
      jest.spyOn(mailHistoryService, 'getRemainingQuota').mockResolvedValue(1);
      jest
        .spyOn(mailHistoryService, 'generateHash')
        .mockResolvedValue('new_hash_for_2538');
      jest.spyOn(mailHistoryService, 'create').mockResolvedValue(mailHistory);
      jest
        .spyOn(mailService, 'sendConcludeRegistration')
        .mockResolvedValue(mailResponse);
      jest
        .spyOn(global.Date, 'now')
        .mockImplementation(() => dateNow.valueOf());

      await authService.resendRegisterMail({ id: 2538 });

      expect(mailService.sendConcludeRegistration).toBeCalled();
      expect(mailService.reSendEmailBank).not.toBeCalled();
    });

    it('mints a fresh single-use hash for an already active user instead of reusing the stale one', async () => {
      const user = new User({
        id: 2538,
        email: 'guardador@mail.com',
        hash: 'hash_2538',
        status: new Status(StatusEnum.active),
      });
      const staleInvite = new MailHistory({
        id: 200,
        user,
        hash: 'stale_hash',
      });
      staleInvite.setInviteStatus(InviteStatusEnum.used);
      const freshInvite = new MailHistory({
        id: 201,
        user,
        hash: 'fresh_hash',
      });
      freshInvite.setInviteStatus(InviteStatusEnum.sent);
      const mailResponse = {
        mailConfirmationLink: 'link',
        mailSentInfo: {
          success: true,
        },
      } as MailRegistrationInterface;
      const dateNow = new Date('2023-01-01T12:00:00');

      jest.spyOn(usersService, 'getOne').mockResolvedValue(user);
      jest
        .spyOn(mailHistoryService, 'findRecentByUser')
        .mockResolvedValue(staleInvite);
      jest.spyOn(mailHistoryService, 'getRemainingQuota').mockResolvedValue(1);
      jest
        .spyOn(mailHistoryService, 'generateHash')
        .mockResolvedValue('fresh_hash');
      jest
        .spyOn(mailHistoryService, 'create')
        .mockResolvedValue(freshInvite);
      jest
        .spyOn(mailService, 'sendConcludeRegistration')
        .mockResolvedValue(mailResponse);
      jest
        .spyOn(global.Date, 'now')
        .mockImplementation(() => dateNow.valueOf());

      await authService.resendRegisterMail({ id: 2538 });

      expect(mailService.sendConcludeRegistration).toBeCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ hash: 'fresh_hash' }),
        }),
      );
      expect(mailHistoryService.create).toBeCalledWith(
        expect.objectContaining({
          user: { id: 2538 },
          hash: 'fresh_hash',
          email: 'guardador@mail.com',
          inviteStatus: { id: InviteStatusEnum.sent },
        }),
        expect.any(String),
      );
      expect(mailHistoryService.softDelete).toBeCalledWith(200);
      expect(mailHistoryService.update).not.toBeCalledWith(
        200,
        expect.objectContaining({
          inviteStatus: expect.objectContaining({ id: InviteStatusEnum.used }),
        }),
        expect.any(String),
      );
    });
  });

  describe('forgotPassword', () => {
    it('should throw exception when no mail quota available', /**
     * Requirement: 2023/11/16 {@link https://github.com/RJ-SMTR/api-cct/issues/94#issuecomment-1815016208 #94, item 16 - GitHub}
     */ async () => {
      // Arrange
      jest.spyOn(mailHistoryService, 'getRemainingQuota').mockResolvedValue(0);

      // Act
      const responsePromise = authService.forgotPassword('user@mail.com');

      // Assert
      await expect(responsePromise).rejects.toThrowError();
    });

    it('should not consume the quota when available', /**
     * Requirement: 2023/11/16 {@link https://github.com/RJ-SMTR/api-cct/issues/94#issuecomment-1815016208 #94, item 17 - GitHub}
     */ async () => {
      // Arrange
      const user = new User({ id: 1, email: 'user1@mail.com', hash: 'hash_1' });
      const mailSentInfo = {
        success: true,
      } as MailSentInfo;
      const mailHistory = new MailHistory({
        id: 1,
        user: user,
        hash: 'hash_1',
      });
      mailHistory.setInviteStatus(InviteStatusEnum.queued);
      const dateNow = new Date('2023-01-01T10:00:00');
      const updatedMailHistory = new MailHistory({
        ...mailHistory,
        sentAt: dateNow,
      });
      updatedMailHistory.setInviteStatus(InviteStatusEnum.sent);

      jest.spyOn(usersService, 'findOne').mockResolvedValue(user);
      jest
        .spyOn(forgotService, 'generateHash')
        .mockResolvedValue('unique_hash');
      jest.spyOn(mailHistoryService, 'getRemainingQuota').mockResolvedValue(1);
      jest.spyOn(mailHistoryService, 'getOne').mockResolvedValue(mailHistory);
      jest
        .spyOn(mailService, 'sendForgotPassword')
        .mockResolvedValue(mailSentInfo);
      jest
        .spyOn(global.Date, 'now')
        .mockImplementation(() => dateNow.valueOf());

      // Act
      await authService.forgotPassword(user.email as string);

      // Assert
      expect(mailHistoryService.update).toBeCalledTimes(0);
    });
  });

  describe('resetPassword', () => {
    it('returns the agent sign-in route after a successful agent password reset', async () => {
      const user = new User({
        id: 1,
        password: 'old-password',
      });
      user.role = new Role(RoleEnum.agentes);
      const forgot = {
        id: 10,
        hash: 'hash_1',
        user,
      };

      jest.spyOn(forgotService, 'findOne').mockResolvedValue(forgot as any);
      jest.spyOn(user, 'save').mockResolvedValue(user);

      const response = await authService.resetPassword('hash_1', 'new-password');

      expect(response).toEqual({
        redirectTo: '/agentes/sign-in',
      });
      expect(user.password).toBe('new-password');
      expect(user.save).toHaveBeenCalled();
      expect(forgotService.softDelete).toHaveBeenCalledWith(forgot.id);
    });

    it('returns the default sign-in route after a successful non-agent password reset', async () => {
      const user = new User({
        id: 2,
        password: 'old-password',
      });
      user.role = new Role(RoleEnum.user);
      const forgot = {
        id: 20,
        hash: 'hash_2',
        user,
      };

      jest.spyOn(forgotService, 'findOne').mockResolvedValue(forgot as any);
      jest.spyOn(user, 'save').mockResolvedValue(user);

      const response = await authService.resetPassword('hash_2', 'new-password');

      expect(response).toEqual({
        redirectTo: '/sign-in',
      });
      expect(user.password).toBe('new-password');
      expect(user.save).toHaveBeenCalled();
      expect(forgotService.softDelete).toHaveBeenCalledWith(forgot.id);
    });

    it.each([
      [RoleEnum.master, '/admin/sign-in'],
      [RoleEnum.admin, '/admin/sign-in'],
      [RoleEnum.lancador_financeiro, '/financeiro/sign-in'],
      [RoleEnum.aprovador_financeiro, '/financeiro/sign-in'],
    ])(
      'redirects role %i to %s after a successful password reset',
      async (roleId, expectedRedirectTo) => {
        const user = new User({
          id: 3,
          password: 'old-password',
        });
        user.role = new Role(roleId);
        const forgot = {
          id: 30,
          hash: `hash_${roleId}`,
          user,
        };

        jest.spyOn(forgotService, 'findOne').mockResolvedValue(forgot as any);
        jest.spyOn(user, 'save').mockResolvedValue(user);

        const response = await authService.resetPassword(
          `hash_${roleId}`,
          'new-password',
        );

        expect(response).toEqual({
          redirectTo: expectedRedirectTo,
        });
        expect(user.password).toBe('new-password');
        expect(user.save).toHaveBeenCalled();
        expect(forgotService.softDelete).toHaveBeenCalledWith(forgot.id);
      },
    );
  });

  describe('getResetPasswordRole', () => {
    it('resolves the guardador roleId for a valid hash', async () => {
      const user = new User({ id: 1 });
      user.role = new Role(RoleEnum.agentes);
      const forgot = {
        id: 10,
        hash: 'hash_1',
        user,
      };

      jest.spyOn(forgotService, 'findOne').mockResolvedValue(forgot as any);

      const response = await authService.getResetPasswordRole('hash_1');

      expect(response).toEqual({ roleId: RoleEnum.agentes });
      expect(forgotService.softDelete).not.toHaveBeenCalled();
    });

    it('resolves the permissionário roleId for a valid hash', async () => {
      const user = new User({ id: 2 });
      user.role = new Role(RoleEnum.user);
      const forgot = {
        id: 20,
        hash: 'hash_2',
        user,
      };

      jest.spyOn(forgotService, 'findOne').mockResolvedValue(forgot as any);

      const response = await authService.getResetPasswordRole('hash_2');

      expect(response).toEqual({ roleId: RoleEnum.user });
      expect(forgotService.softDelete).not.toHaveBeenCalled();
    });

    it('rejects with the same "hash not found" shape as resetPassword for an unresolvable hash', async () => {
      jest.spyOn(forgotService, 'findOne').mockResolvedValue(undefined as any);

      const responsePromise = authService.getResetPasswordRole('unknown_hash');

      await expect(responsePromise).rejects.toMatchObject({
        status: 401,
        response: {
          error: 'Unauthorized',
          details: {
            error: 'hash not found',
            hash: 'unknown_hash',
          },
        },
      });
      expect(forgotService.softDelete).not.toHaveBeenCalled();
    });

    it('is safe to call twice in a row for the same hash, with no mutation between calls', async () => {
      const user = new User({ id: 1 });
      user.role = new Role(RoleEnum.agentes);
      const forgot = {
        id: 10,
        hash: 'hash_1',
        user,
      };

      jest.spyOn(forgotService, 'findOne').mockResolvedValue(forgot as any);

      const firstResponse = await authService.getResetPasswordRole('hash_1');
      const secondResponse = await authService.getResetPasswordRole('hash_1');

      expect(firstResponse).toEqual({ roleId: RoleEnum.agentes });
      expect(secondResponse).toEqual({ roleId: RoleEnum.agentes });
      expect(forgotService.softDelete).not.toHaveBeenCalled();
    });
  });
});
