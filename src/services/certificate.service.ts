import mongoose, { ClientSession } from "mongoose";
import { IApplication, ApplicationStatus } from "../models/application.model";
import { ICertificate } from "../models/certificate.model";
import { IUser } from "../models/user.model";
import { IAdmin } from "../models/admin.model";
import { TransactionType } from "../models/transaction.model";
import { ICertificateRepository } from "../repositories/certificate.repository";
import { ICounterRepository } from "../repositories/counter.repository";
import { IApplicationRepository } from "../repositories/application.repository";
import { IUserRepository } from "../repositories/user.repository";
import { ConfirmedFlutterwavePayment, IPaymentService } from "./payment.service";
import { ICryptoService } from "./crypto.service";
import { IMailService } from "./mail.service";
import { IAuditService } from "./audit.service";
import { IAuditContext } from "../interfaces/audit.interface";
import { AuditAction, AuditTargetType } from "../models/auditLog.model";
import { CheckoutMethod } from "../interfaces/payment.interface";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from "../errors/error";
import { getLgaCode, getStateCode } from "../utils/lga-codes";
import { issuingLga, reviewerFieldsFor } from "../utils/admin-scope";
import { runInTransaction } from "../utils/transaction";
import { splitFullNames } from "../utils/format";

// A second lookup is allowed in case the first response is lost to a network error
const MAX_VERIFICATION_CODE_USES = 1;

export interface ICertificateServiceConfig {
  frontendUrl: string;
}

export interface IIssuedCertificate {
  certificateRef: string;
  certificateHash: string;
}

export interface ICertificateViewer {
  user?: IUser;
  admin?: IAdmin;
}

export type VerificationCheckoutResult =
  | { paymentMethod: CheckoutMethod.ONLINE; amount: number; txRef: string; paymentLink: string }
  | { paymentMethod: CheckoutMethod.TRANSFER; amount: number; certificateId: unknown; paymentData: unknown };

export interface ICertificateService {
  issueCertificate(application: IApplication, session?: ClientSession): Promise<IIssuedCertificate>;
  requestVerificationCode(
    user: IUser,
    applicationId: string,
    email: string,
    paymentMethod: CheckoutMethod
  ): Promise<VerificationCheckoutResult>;
  completeOnlinePayment(verification: ConfirmedFlutterwavePayment): Promise<void>;
  confirmVerificationCode(code: string): Promise<{ ref: string; certificate: ICertificate }>;
  getUserCertificates(user: IUser): Promise<unknown[]>;
  getCertificateByApplicationId(user: IUser, id: string): Promise<unknown>;
  verifyCertificateHash(hash: string): Promise<{ certificateValid: boolean; certificate?: unknown }>;
  revokeCertificate(admin: IAdmin, id: string, revocationReason: string | undefined, context: IAuditContext): Promise<void>;
  getCertificatesForAdmin(admin: IAdmin): Promise<unknown[]>;
  getCertificateById(id: string, viewer: ICertificateViewer): Promise<unknown>;
  applyVerificationPayment(certificate: ICertificate): void;
}

export class CertificateService implements ICertificateService {
  constructor(
    private readonly certificateRepository: ICertificateRepository,
    private readonly counterRepository: ICounterRepository,
    private readonly applicationRepository: IApplicationRepository,
    private readonly userRepository: IUserRepository,
    private readonly paymentService: IPaymentService,
    private readonly cryptoService: ICryptoService,
    private readonly mailService: IMailService,
    private readonly auditService: IAuditService,
    private readonly config: ICertificateServiceConfig
  ) {}

  // Numbers certificates per LGA, e.g. OG/OWL/CO/000000001
  public async issueCertificate(application: IApplication, session?: ClientSession): Promise<IIssuedCertificate> {
    const stateCode = getStateCode(application.stateOfOrigin);
    const lgaCode = getLgaCode(application.stateOfOrigin, application.lga);
    const sequence = await this.counterRepository.nextCertificateSequence(stateCode, lgaCode, session);
    const certificateRef = `${stateCode}/${lgaCode}/CO/${String(sequence).padStart(9, "0")}`;

    const certificateHash = this.cryptoService.generateCertificateHash({
      certificateRef,
      applicationId: String(application._id),
      userId: application.user.toString(),
    });

    await this.certificateRepository.create(
      { certificateRef, certificateHash, application: application._id as any, user: application.user },
      session
    );

    return { certificateRef, certificateHash };
  }

  // Also used to pay again when an earlier checkout was abandoned or its transfer account expired
  public async requestVerificationCode(
    user: IUser,
    applicationId: string,
    email: string,
    paymentMethod: CheckoutMethod
  ): Promise<VerificationCheckoutResult> {
    const certificate = await this.findCertificateAwaitingCode(user, applicationId);

    if (paymentMethod === CheckoutMethod.ONLINE) {
      const { transactionRef, amount, paymentLink } = await this.paymentService.startFlutterwaveCheckout({
        item: TransactionType.CERTIFICATE,
        redirectUrl: `${this.config.frontendUrl}/successful`,
        title: "LGA Certificate Verification Payment",
        customer: { email: user.email, name: `${user.firstName} ${user.lastName}`, phone: user.phone },
      });

      await runInTransaction(async (session) => {
        certificate.isVerificationPaymentPending = true;
        certificate.pendingPaymentLink = paymentLink;
        certificate.emailOfVerification = email;
        await this.certificateRepository.save(certificate, session);

        await this.paymentService.recordTransaction(
          {
            transactionRef,
            amount: amount.toString(),
            transactionType: TransactionType.CERTIFICATE,
            user: user._id as any,
            certificate: certificate._id as any,
          },
          session
        );
      });

      return { paymentMethod, amount, txRef: transactionRef, paymentLink };
    }

    const application = await this.applicationRepository.findById(applicationId);
    if (!application) throw new NotFoundError("No application found for user");

    const payer = splitFullNames(application.fullNames);
    if (!payer.firstName || !payer.lastName) throw new BadRequestError("Invalid full names on application");

    const { accountNumber, accountName, amount, paymentData } = await this.paymentService.startPartnerCheckout(
      payer,
      TransactionType.CERTIFICATE
    );

    await runInTransaction(async (session) => {
      certificate.isVerificationPaymentPending = true;
      certificate.pendingPaymentLink = null;
      certificate.emailOfVerification = email;
      await this.certificateRepository.save(certificate, session);

      await this.paymentService.recordPartnerTransaction(
        {
          payerId: user._id as any,
          paymentRef: accountNumber,
          accountName,
          amount: amount.toString(),
          transactionType: TransactionType.CERTIFICATE,
          certificateId: certificate._id as any,
        },
        session
      );
    });

    return { paymentMethod, amount, certificateId: certificate._id, paymentData };
  }

  // Called by the Flutterwave webhook once the charge is confirmed
  public async completeOnlinePayment(verification: ConfirmedFlutterwavePayment): Promise<void> {
    const certificate = await runInTransaction(async (session) => {
      await this.paymentService.markTransactionSuccessful(verification, session);

      const certificate = await this.certificateRepository.findById(verification.transaction.certificate);
      if (!certificate) throw new NotFoundError("certificate not found");

      this.applyVerificationPayment(certificate);
      return await this.certificateRepository.save(certificate, session);
    });

    const [user, application] = await Promise.all([
      this.userRepository.findById(certificate.user),
      this.applicationRepository.findById(certificate.application),
    ]);
    if (!user) throw new NotFoundError("User not found");

    this.mailService.sendCertificateVerificationEmail(
      certificate.emailOfVerification as string,
      `${user.firstName} ${user.lastName}`,
      certificate.verificationCode as string,
      application ? issuingLga(application) : undefined
    );
  }

  // Codes look like OG/OWL/CO/000000001-AB12CD3, so split on the last hyphen
  public async confirmVerificationCode(code: string) {
    const fullRef = code.trim();
    if (!fullRef) throw new BadRequestError("Invalid Request");

    const separatorIndex = fullRef.lastIndexOf("-");
    if (separatorIndex === -1) throw new BadRequestError("Invalid Reference Format");

    const certificateRef = fullRef.slice(0, separatorIndex);
    const verificationCode = fullRef.slice(separatorIndex + 1);
    if (!certificateRef || !verificationCode) throw new BadRequestError("Invalid Reference Format");

    const certificate = await this.certificateRepository.findByRefWithDetails(certificateRef);
    if (!certificate) throw new BadRequestError("Certificate not found");

    const stored = certificate.verificationCode;
    if (!stored) throw new BadRequestError("Certificate not verified");

    if (verificationCode !== stored.slice(stored.lastIndexOf("-") + 1)) {
      throw new BadRequestError("Certificate not verified");
    }

    const uses = await this.certificateRepository.recordVerificationCodeUse(
      certificate._id,
      stored,
      MAX_VERIFICATION_CODE_USES
    );
    if (uses === null) throw new BadRequestError("Certificate not verified");
    if (uses >= MAX_VERIFICATION_CODE_USES) {
      await this.certificateRepository.clearVerificationCode(certificate._id, stored);
    }

    return { ref: certificateRef, certificate };
  }

  public async getUserCertificates(user: IUser): Promise<unknown[]> {
    return await this.certificateRepository.findByUser(user._id, reviewerFieldsFor());
  }

  public async getCertificateByApplicationId(user: IUser, applicationId: string): Promise<unknown> {
    if (!mongoose.Types.ObjectId.isValid(applicationId)) throw new BadRequestError("Invalid application id");

    const certificate = await this.certificateRepository.findByApplicationForUser(
      applicationId,
      user._id,
      reviewerFieldsFor()
    );
    if (certificate) return certificate;

    // GET /certificate/:id shares this path, so the id may also be a certificate id
    return await this.getCertificateById(applicationId, { user });
  }

  // Recomputes the hash so a certificate whose details were tampered with fails verification
  public async verifyCertificateHash(hash: string): Promise<{ certificateValid: boolean; certificate?: unknown }> {
    const certificate = await this.certificateRepository.findByHashForVerification(hash, reviewerFieldsFor());
    if (!certificate?.application) throw new NotFoundError("Certificate not found or invalid");

    const expected = this.cryptoService.generateCertificateHash({
      certificateRef: certificate.certificateRef,
      applicationId: certificate.application._id.toString(),
      userId: certificate.user.toString(),
    });
    if (expected !== hash) return { certificateValid: false };

    return { certificateValid: true, certificate };
  }

  public async revokeCertificate(
    admin: IAdmin,
    id: string,
    revocationReason: string | undefined,
    context: IAuditContext
  ): Promise<void> {
    if (!mongoose.isValidObjectId(id)) throw new BadRequestError("Invalid certificate id");

    const certificate = await this.certificateRepository.findByIdWithApplication(id);
    if (!certificate) throw new NotFoundError("Certificate not found or invalid");
    if (!certificate.application) throw new NotFoundError("Certificate has no associated application");
    if (certificate.isRevoked) throw new ConflictError("Certificate already revoked");

    certificate.isRevoked = true;
    certificate.revocationReason = revocationReason;
    certificate.revokedBy = admin._id as any;
    certificate.revokedAt = new Date();
    certificate.verificationCode = null;
    await this.certificateRepository.save(certificate as unknown as ICertificate);

    await this.auditService.record(
      {
        admin: admin._id as any,
        action: AuditAction.CERTIFICATE_REVOKED,
        target: { type: AuditTargetType.CERTIFICATE, id: certificate._id },
        details: { certificateRef: certificate.certificateRef, revocationReason },
      },
      context
    );
  }

  public async getCertificatesForAdmin(admin: IAdmin): Promise<unknown[]> {
    const applicationIds = await this.applicationRepository.findIds({ status: ApplicationStatus.APPROVED });
    return await this.certificateRepository.findByApplications(applicationIds, reviewerFieldsFor(admin));
  }

  // Owners and any admin can view a certificate
  public async getCertificateById(id: string, viewer: ICertificateViewer): Promise<unknown> {
    const viewerAccount = viewer.admin ?? viewer.user;
    if (!viewerAccount) throw new UnauthorizedError();

    if (!mongoose.isValidObjectId(id)) throw new BadRequestError("Invalid certificate id");

    const certificate = await this.certificateRepository.findByIdForView(id, reviewerFieldsFor(viewer.admin));
    if (!certificate) throw new NotFoundError("Certificate not found");

    const isOwner = certificate.user.toString() === String(viewerAccount._id);
    if (!viewer.admin && !isOwner) throw new ForbiddenError();

    return certificate;
  }

  private async findCertificateAwaitingCode(user: IUser, applicationId: string): Promise<ICertificate> {
    const certificate = await this.certificateRepository.findByUserAndApplication(user._id, applicationId);
    if (!certificate) throw new NotFoundError("No certificate found for user");
    if (certificate.isVerificationCodeGenerated) throw new BadRequestError("Verification code already generated");
    return certificate;
  }

  // A paid verification request gets a code of the form <certificateRef>-<7 random chars>
  public applyVerificationPayment(certificate: ICertificate): void {
    certificate.isVerificationPaymentPending = false;
    certificate.isVerificationCodeGenerated = true;
    certificate.verificationCode = `${certificate.certificateRef}-${this.cryptoService.generateRandomString(7)}`;
    certificate.verificationCodeUses = 0;
    certificate.pendingPaymentLink = null;
  }
}
