import { IAdminRepository } from "../repositories/admin.repository";
import { ICryptoService } from "../services/crypto.service";
import { IMailService } from "../services/mail.service";
import { AdminRole } from "../models/admin.model";
import { ISuperAdminSeedConfig } from "../config/env";

const SUPER_ADMIN_PASSWORD_LENGTH = 16;

// The password is generated and emailed rather than read from the env, and must be changed on first
// login. If the email never arrives, the super admin can use forgot password instead.
export async function seedSuperAdmin(
  adminRepository: IAdminRepository,
  cryptoService: ICryptoService,
  mailService: IMailService,
  config: ISuperAdminSeedConfig
): Promise<void> {
  if (!config.email) return;

  const existingAdmin = await adminRepository.findByEmail(config.email);
  if (existingAdmin) return;

  const name = config.name || "Super Admin";
  const password = cryptoService.generateRandomPassword(SUPER_ADMIN_PASSWORD_LENGTH);

  await adminRepository.create({
    firstName: name,
    lastName: name,
    email: config.email,
    password: await cryptoService.hash(password),
    role: AdminRole.SUPER_ADMIN,
    mustResetPassword: true,
  });

  mailService.sendAdminInviteEmail(config.email, name, password);
}
