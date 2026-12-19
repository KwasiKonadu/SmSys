import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module.js';
import { AuditModule } from '../audit/audit.module.js';
import { ProvidersModule } from '../mail/providers.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { AccountController } from './account.controller.js';
import { AccountMail } from './account-mail.js';
import { AccountService } from './account.service.js';
import { AuthController } from './auth.controller.js';
import { AuthMaintenance } from './auth-maintenance.service.js';
import { AuthService } from './auth.service.js';
import { LoginProtection } from './login-protection.service.js';
import { PasswordService } from './password.service.js';
import { SessionCookie } from './session-cookie.js';
import { SessionService } from './session.service.js';

@Module({
  imports: [
    PrismaModule,
    AuditModule,
    AccessModule,
    ProvidersModule,
  ],
  controllers: [AuthController, AccountController],
  providers: [AuthService, PasswordService, SessionService, SessionCookie, LoginProtection, AuthMaintenance, AccountMail, AccountService],
  exports: [AccountMail, AccountService, AuthService, PasswordService, SessionService, SessionCookie, LoginProtection, AuthMaintenance],
})
export class AuthModule {}
