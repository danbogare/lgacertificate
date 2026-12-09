import mongoose, { ClientSession, FilterQuery } from "mongoose";
import { ApplicationStatus, IApplication } from "../models/application.model";
import { IUser } from "../models/user.model";
import { IAdmin } from "../models/admin.model";
import { TransactionType } from "../models/transaction.model";
import { IApplicationRepository } from "../repositories/application.repository";
import { IUserRepository } from "../repositories/user.repository";
import { ICertificateService } from "./certificate.service";
import {
  ConfirmedFlutterwavePayment,
  IFlutterwaveCheckoutResult,
  IPartnerCheckoutResult,
  IPartnerPayer,
  IPaymentService,
} from "./payment.service";
import { ICloudinaryService, StorageResourceType } from "./storage.service";
import { IMailService } from "./mail.service";
import { IAuditService } from "./audit.service";
import { IAuditContext } from "../interfaces/audit.interface";
import { AuditAction, AuditTargetType } from "../models/auditLog.model";
import {
  IApplicationFilters,
  IApplicationListQuery,
  IApplicationSummary,
  IApplicationUploads,
  ICreateApplicationPayload,
} from "../interfaces/application.interface";
import { CheckoutMethod, IPaymentRedirectQuery, PaymentVerificationResult } from "../interfaces/payment.interface";
import { BadRequestError, ForbiddenError, NotFoundError, UnauthorizedError } from "../errors/error";
import { APPLICATION_LGA, HOME_STATE, getLgas, isValidLga } from "../utils/states";
import { getLgaCode } from "../utils/lga-codes";
import {
  issuingLga,
  isIssuingOfficial,
  isSuperAdmin,
  lgaApplicationsFilter,
  officialLgaFilter,
  reviewerFieldsFor,
} from "../utils/admin-scope";
import { formatDateTimeForFilename, isValidDateFormat, isValidEmail, splitFullNames } from "../utils/format";
import { runInTransaction } from "../utils/transaction";

export interface IApplicationServiceConfig {
  apiUrl: string;
  frontendUrl: string;
}

export interface IPaginatedApplications {
  total: number;
  page: number;
  limit: number;
  data: IApplication[];
}

export type ApplicationCheckoutResult =
  | { paymentMethod: CheckoutMethod.ONLINE; amount: number; txRef: string; paymentLink: string }
  | { paymentMethod: CheckoutMethod.TRANSFER; amount: number; applicationId: unknown; paymentData: unknown };

export type ApplicationReviewResult =
  | { approved: true; certificateHash: string; application: IApplication }
  | { approved: false; application: IApplication };

export interface IApplicationService {
  createApplication(user: IUser, payload: ICreateApplicationPayload, uploads: IApplicationUploads): Promise<IApplication>;
  updateApplication(
    user: IUser,
    applicationId: string,
    payload: Partial<ICreateApplicationPayload>,
    uploads: IApplicationUploads
  ): Promise<IApplication>;
  payForApplication(
    user: IUser,
    applicationId: string,
    paymentMethod: CheckoutMethod
  ): Promise<ApplicationCheckoutResult>;
  verifyPayment(query: IPaymentRedirectQuery): Promise<PaymentVerificationResult>;
  completeOnlinePayment(verification: ConfirmedFlutterwavePayment): Promise<void>;
  getUserApplications(user: IUser): Promise<IApplication[]>;
  getUserApplication(user: IUser, applicationId: string): Promise<IApplication>;
  getApplicationForAdmin(admin: IAdmin, applicationId: string): Promise<IApplication>;
  getApplicationsByStatus(admin: IAdmin, status: ApplicationStatus): Promise<IApplication[]>;
  reviewApplication(
    admin: IAdmin,
    applicationId: string,
    approve: boolean,
    rejectionReason: string | undefined,
    context: IAuditContext
  ): Promise<ApplicationReviewResult>;
  getApplicationSummary(admin: IAdmin, lga?: string, state?: string): Promise<IApplicationSummary>;
  getFilteredApplications(
    admin: IAdmin,
    query: IApplicationListQuery,
    context: IAuditContext
  ): Promise<IApplication[] | IPaginatedApplications>;
  sendApplicationReport(
    admin: IAdmin,
    filters: IApplicationFilters & { email?: unknown },
    context: IAuditContext
  ): Promise<void>;
  markAsPaid(application: IApplication): boolean;
  sendAwaitingApprovalEmail(application: IApplication): Promise<void>;
}

const IMAGE_MIME_TYPES = ["image/jpeg", "image/png", "image/jpg"];

interface IValidatedApplication {
  passportFile: Express.Multer.File;
  docFile?: Express.Multer.File;
  dateOfBirth: Date;
}

export class ApplicationService implements IApplicationService {
  constructor(
    private readonly applicationRepository: IApplicationRepository,
    private readonly userRepository: IUserRepository,
    private readonly certificateService: ICertificateService,
    private readonly paymentService: IPaymentService,
    private readonly storageService: ICloudinaryService,
    private readonly mailService: IMailService,
    private readonly auditService: IAuditService,
    private readonly config: IApplicationServiceConfig
  ) {}

  // Saved unpaid first, so the applicant can leave and pay later without filling the form again
  public async createApplication(user: IUser, payload: ICreateApplicationPayload, uploads: IApplicationUploads) {
    const validated = await this.validateNewApplication(payload, uploads);
    const files = await this.uploadApplicationFiles(validated);

    return await this.applicationRepository.create({
      ...this.buildApplication(user, payload, validated, files),
      pendingPaymentLink: null,
    });
  }

  // Anything short of approved can change. A rejected application goes back to the review queue
  // without a new payment, so the applicant can fix what it was rejected for. Fields left out keep
  // their saved values, and a new upload replaces the old file.
  public async updateApplication(
    user: IUser,
    applicationId: string,
    payload: Partial<ICreateApplicationPayload>,
    uploads: IApplicationUploads
  ): Promise<IApplication> {
    const application = await this.findOwnApplication(user, applicationId);
    if (application.status === ApplicationStatus.APPROVED) {
      throw new BadRequestError("an approved application can no longer be updated");
    }
    const isResubmission = application.status === ApplicationStatus.REJECTED;

    this.assertUploadTypes(uploads);
    const dateOfBirth = payload.dateOfBirth ? this.parseDateOfBirth(payload.dateOfBirth) : application.dateOfBirth;

    // Only one application per NIN can await review, and a resubmission rejoins the queue
    const nin = payload.nin ?? application.nin;
    if (nin && (isResubmission || nin !== application.nin)) {
      const awaitingReview = await this.applicationRepository.findAwaitingReviewByNin(nin);
      if (awaitingReview && String(awaitingReview._id) !== String(application._id)) {
        throw new BadRequestError("Existing application pending");
      }
    }

    const [passport, doc] = await Promise.all([
      uploads.passport ? this.storageService.upload(uploads.passport.buffer, "applications", "image") : null,
      uploads.docFromCommunityHead
        ? this.storageService.upload(uploads.docFromCommunityHead.buffer, "applications", "raw")
        : null,
    ]);
    const replacedFiles: { publicId: string; resourceType: StorageResourceType }[] = [];

    if (passport) {
      if (application.passportPublicId) {
        replacedFiles.push({ publicId: application.passportPublicId, resourceType: "image" });
      }
      application.passport = passport.secureUrl;
      application.passportPublicId = passport.publicId;
    }
    if (doc) {
      if (application.docFromCommunityHeadPublicId) {
        replacedFiles.push({ publicId: application.docFromCommunityHeadPublicId, resourceType: "raw" });
      }
      application.docFromCommunityHead = doc.secureUrl;
      application.docFromCommunityHeadPublicId = doc.publicId;
    }

    // The validator only lets the create form's fields through
    application.set({ ...payload, dateOfBirth });

    if (isResubmission) {
      application.status = ApplicationStatus.PENDING;
      application.pendingApprovalRejectionDate = new Date();
      application.rejectedBy = null;
      application.rejectionReason = null;
    }

    const saved = await this.applicationRepository.save(application);
    await this.removeReplacedFiles(replacedFiles);
    if (isResubmission) await this.sendAwaitingApprovalEmail(saved);
    return saved;
  }

  // Also used to pay again when an earlier checkout was abandoned or its transfer account expired
  public async payForApplication(
    user: IUser,
    applicationId: string,
    paymentMethod: CheckoutMethod
  ): Promise<ApplicationCheckoutResult> {
    const application = await this.findUnpaidApplication(user, applicationId);

    if (paymentMethod === CheckoutMethod.ONLINE) {
      const checkout = await this.startFlutterwaveCheckout(user, application.fullNames);

      await runInTransaction(async (session) => {
        application.pendingPaymentLink = checkout.paymentLink;
        await this.applicationRepository.save(application, session);
        await this.recordFlutterwaveTransaction(user, application, checkout, session);
      });

      return {
        paymentMethod,
        amount: checkout.amount,
        txRef: checkout.transactionRef,
        paymentLink: checkout.paymentLink,
      };
    }

    const payer = this.getPartnerPayer(application.fullNames);
    const checkout = await this.paymentService.startPartnerCheckout(payer, TransactionType.APPLICATION);

    await runInTransaction(async (session) => {
      application.pendingPaymentLink = null;
      await this.applicationRepository.save(application, session);
      await this.recordPartnerTransaction(user, application, checkout, session);
    });

    return { paymentMethod, amount: checkout.amount, applicationId: application._id, paymentData: checkout.paymentData };
  }

  public async verifyPayment(query: IPaymentRedirectQuery): Promise<PaymentVerificationResult> {
    const verification = await this.paymentService.verifyFlutterwavePayment(query);
    if (verification.alreadyVerified) {
      return { alreadyVerified: true, transaction: verification.transaction };
    }

    await this.completeOnlinePayment(verification);

    return {
      alreadyVerified: false,
      redirectUrl: `${this.config.frontendUrl}/successful?ref=${verification.transaction.transactionRef}`,
    };
  }

  // Shared by the checkout redirect and the Flutterwave webhook, whichever confirms the payment first
  public async completeOnlinePayment(verification: ConfirmedFlutterwavePayment): Promise<void> {
    const application = await runInTransaction(async (session) => {
      await this.paymentService.markTransactionSuccessful(verification, session);

      const application = await this.applicationRepository.findById(verification.transaction.application);
      if (!application) throw new NotFoundError("application not found");

      this.markAsPaid(application);
      return await this.applicationRepository.save(application, session);
    });

    const user = await this.userRepository.findById(application.user);
    if (!user) throw new BadRequestError("user not found");

    this.mailService.sendApplicationAwaitingApprovalEmail(
      user.email,
      `${user.firstName} ${user.lastName}`,
      String(application._id),
      issuingLga(application)
    );
  }

  public async getUserApplications(user: IUser): Promise<IApplication[]> {
    return await this.applicationRepository.findByUser(user._id, reviewerFieldsFor());
  }

  public async getUserApplication(user: IUser, applicationId: string): Promise<IApplication> {
    if (!mongoose.isValidObjectId(applicationId)) throw new BadRequestError("Invalid application id");

    const application = await this.applicationRepository.findByIdWithReviewers(applicationId, reviewerFieldsFor());
    // Other people's applications look the same as missing ones
    if (!application || application.user.toString() !== String(user._id)) {
      throw new NotFoundError("application not found");
    }
    return application;
  }

  // Officials can only open applications for their own LGA
  public async getApplicationForAdmin(admin: IAdmin, applicationId: string): Promise<IApplication> {
    if (!mongoose.isValidObjectId(applicationId)) throw new BadRequestError("Invalid application id");

    const application = await this.applicationRepository.findByIdWithReviewers(
      applicationId,
      reviewerFieldsFor(admin),
      true
    );
    if (!application) throw new NotFoundError("application not found");
    if (!isSuperAdmin(admin) && !isIssuingOfficial(admin, application)) throw new ForbiddenError();
    return application;
  }

  public async getApplicationsByStatus(admin: IAdmin, status: ApplicationStatus): Promise<IApplication[]> {
    const filter: FilterQuery<IApplication> = isSuperAdmin(admin)
      ? { status }
      : { status, ...officialLgaFilter(admin) };

    return await this.applicationRepository.find(filter, {
      populateUser: status === ApplicationStatus.APPROVED,
      reviewerFields: reviewerFieldsFor(admin),
    });
  }

  public async reviewApplication(
    admin: IAdmin,
    applicationId: string,
    approve: boolean,
    rejectionReason: string | undefined,
    context: IAuditContext
  ): Promise<ApplicationReviewResult> {
    const reason = rejectionReason?.trim();
    if (!approve && !reason) throw new BadRequestError("rejectionReason is required when rejecting an application");

    if (!mongoose.isValidObjectId(applicationId)) throw new BadRequestError("Invalid application id");
    const application = await this.applicationRepository.findById(applicationId);
    if (!application) throw new NotFoundError("application not found");

    if (!isIssuingOfficial(admin, application)) {
      throw new BadRequestError(
        "request revoked: officials can only approve applications relating to their respective LGA"
      );
    }

    if (application.status === ApplicationStatus.APPROVED) throw new BadRequestError("application already approved");
    if (application.status === ApplicationStatus.REJECTED) throw new BadRequestError("application already rejected");
    if (application.status === ApplicationStatus.PENDING_PAYMENT) {
      throw new BadRequestError("application payment not yet completed");
    }

    const user = await this.userRepository.findById(application.user);
    if (!user) throw new BadRequestError("user not found");

    const applicantName = `${user.firstName} ${user.lastName}`;

    if (approve) {
      try {
        getLgaCode(application.stateOfOrigin, application.lga);
      } catch {
        throw new BadRequestError("Certificate numbering is not configured for this LGA");
      }

      // Counter, certificate and application update commit together or not at all
      const { certificateRef, certificateHash } = await runInTransaction(async (session) => {
        application.status = ApplicationStatus.APPROVED;
        application.pendingApprovalRejectionDate = new Date();
        application.approvedBy = admin._id as any;

        const certificate = await this.certificateService.issueCertificate(application, session);
        await this.applicationRepository.save(application, session);
        return certificate;
      });

      this.mailService.sendApplicationApprovedEmail(
        user.email,
        applicantName,
        String(application._id),
        issuingLga(application)
      );

      await this.auditService.record(
        {
          admin: admin._id as any,
          action: AuditAction.APPLICATION_APPROVED,
          target: { type: AuditTargetType.APPLICATION, id: application._id },
          details: { certificateRef, applicantName },
        },
        context
      );

      return { approved: true, certificateHash, application };
    }

    application.status = ApplicationStatus.REJECTED;
    application.pendingApprovalRejectionDate = new Date();
    application.rejectedBy = admin._id as any;
    application.rejectionReason = reason;
    await this.applicationRepository.save(application);

    this.mailService.sendApplicationRejectedEmail(
      user.email,
      applicantName,
      String(application._id),
      reason as string,
      issuingLga(application)
    );

    await this.auditService.record(
      {
        admin: admin._id as any,
        action: AuditAction.APPLICATION_REJECTED,
        target: { type: AuditTargetType.APPLICATION, id: application._id },
        details: { rejectionReason: reason, applicantName },
      },
      context
    );

    return { approved: false, application };
  }

  // Officials always see their own LGA; the super admin can narrow down to any state/LGA
  public async getApplicationSummary(admin: IAdmin, lga?: string, state?: string): Promise<IApplicationSummary> {
    const selectedState = state || admin.stateOfOrigin;
    const match: FilterQuery<IApplication> = {};

    if (lga) {
      if (!isSuperAdmin(admin)) throw new UnauthorizedError();
      if (!getLgas(selectedState)) throw new BadRequestError("Invalid state");
      if (!isValidLga(selectedState, lga)) throw new BadRequestError(`Invalid LGA for ${selectedState} State`);

      match.stateOfOrigin = selectedState;
      match.lga = lga;
    }

    if (!isSuperAdmin(admin)) {
      match.stateOfOrigin = admin.stateOfOrigin;
      match.lga = admin.lga;
    }

    return await this.applicationRepository.getSummary(match);
  }

  // A name search returns every match unpaginated; otherwise results are paginated
  // and, when an email is given, also sent there as a CSV report
  public async getFilteredApplications(
    admin: IAdmin,
    query: IApplicationListQuery,
    context: IAuditContext
  ): Promise<IApplication[] | IPaginatedApplications> {
    const { name, email, page = 1, limit = 10 } = query;

    if (name) {
      const filter: FilterQuery<IApplication> = {
        ...this.scopeFilter(admin, query),
        status: { $ne: ApplicationStatus.PENDING_PAYMENT },
        fullNames: { $regex: name, $options: "i" },
      };
      const applications = await this.applicationRepository.find(filter, {
        populateUser: true,
        reviewerFields: reviewerFieldsFor(admin),
      });
      if (!applications.length) throw new NotFoundError("Not Found");
      return applications;
    }

    const filter = this.buildReportFilter(admin, query);
    const skip = (Number(page) - 1) * Number(limit);

    const [applications, total] = await Promise.all([
      this.applicationRepository.find(filter, {
        populateUser: true,
        reviewerFields: reviewerFieldsFor(admin),
        skip,
        limit: Number(limit),
      }),
      this.applicationRepository.count(filter),
    ]);

    if (email) {
      this.mailService.sendApplicationReportEmail(
        email,
        applications,
        `application_${formatDateTimeForFilename(new Date())}.csv`
      );
      await this.recordReportExport(admin, email, query, applications.length, context);
    }

    return { total, page: Number(page), limit: Number(limit), data: applications };
  }

  public async sendApplicationReport(
    admin: IAdmin,
    filters: IApplicationFilters & { email?: unknown },
    context: IAuditContext
  ): Promise<void> {
    const { email } = filters;
    if (!email) throw new BadRequestError("Email is required");
    if (typeof email !== "string" || !isValidEmail(email)) throw new BadRequestError("Invalid email address");

    const filter = this.buildReportFilter(admin, filters);
    const applications = await this.applicationRepository.find(filter, {
      populateUser: true,
      reviewerFields: reviewerFieldsFor(admin),
    });

    this.mailService.sendApplicationReportEmail(
      email,
      applications,
      `report_${formatDateTimeForFilename(new Date())}.csv`
    );
    await this.recordReportExport(admin, email, filters, applications.length, context);
  }

  // Reports carry applicants' personal data out of the system, so record who sent what where
  private async recordReportExport(
    admin: IAdmin,
    recipient: string,
    filters: IApplicationFilters,
    applicationCount: number,
    context: IAuditContext
  ): Promise<void> {
    const { status, startDate, endDate, lga, state } = filters;
    await this.auditService.record(
      {
        admin: admin._id as any,
        action: AuditAction.REPORT_EXPORTED,
        details: { recipient, status, startDate, endDate, lga: lga ?? admin.lga, state, applicationCount },
      },
      context
    );
  }

  // Payment received: the application moves to the officials' review queue. Returns false when it was
  // already paid, so a second payment (e.g. an old account paid late) never reopens a reviewed application.
  public markAsPaid(application: IApplication): boolean {
    if (application.status !== ApplicationStatus.PENDING_PAYMENT) return false;

    application.status = ApplicationStatus.PENDING;
    application.pendingApprovalRejectionDate = new Date();
    application.pendingPaymentLink = null;
    return true;
  }

  // Used after a transfer settles; the payment is already saved, so a missing user is logged rather than thrown
  public async sendAwaitingApprovalEmail(application: IApplication): Promise<void> {
    const user = await this.userRepository.findById(application.user);
    if (!user) {
      console.error(`User ${application.user} not found for paid application ${application._id}`);
      return;
    }

    this.mailService.sendApplicationAwaitingApprovalEmail(
      user.email,
      `${user.firstName} ${user.lastName}`,
      String(application._id),
      issuingLga(application)
    );
  }

  private async findOwnApplication(user: IUser, applicationId: string): Promise<IApplication> {
    if (!mongoose.isValidObjectId(applicationId)) throw new BadRequestError("Invalid application id");

    const application = await this.applicationRepository.findById(applicationId);
    if (!application || application.user.toString() !== String(user._id)) {
      throw new NotFoundError("application not found");
    }
    return application;
  }

  private async findUnpaidApplication(user: IUser, applicationId: string): Promise<IApplication> {
    const application = await this.findOwnApplication(user, applicationId);
    if (application.status !== ApplicationStatus.PENDING_PAYMENT) {
      throw new BadRequestError("application has already been paid for");
    }
    return application;
  }

  // The partner names the dynamic account after the payer, so both names are required
  private getPartnerPayer(fullNames?: string | null): IPartnerPayer {
    const payer = splitFullNames(fullNames);
    if (!payer.firstName || !payer.lastName) throw new BadRequestError("Invalid full names");
    return payer;
  }

  private async startFlutterwaveCheckout(user: IUser, fullNames: string): Promise<IFlutterwaveCheckoutResult> {
    return await this.paymentService.startFlutterwaveCheckout({
      item: TransactionType.APPLICATION,
      redirectUrl: `${this.config.apiUrl}/api/v1/application/payment/verify`,
      title: "LGA Certificate Application Payment",
      customer: { email: user.email, name: fullNames, phone: user.phone },
    });
  }

  private async recordFlutterwaveTransaction(
    user: IUser,
    application: IApplication,
    checkout: IFlutterwaveCheckoutResult,
    session: ClientSession
  ): Promise<void> {
    await this.paymentService.recordTransaction(
      {
        transactionRef: checkout.transactionRef,
        amount: checkout.amount.toString(),
        transactionType: TransactionType.APPLICATION,
        user: user._id as any,
        application: application._id as any,
      },
      session
    );
  }

  private async recordPartnerTransaction(
    user: IUser,
    application: IApplication,
    checkout: IPartnerCheckoutResult,
    session: ClientSession
  ): Promise<void> {
    await this.paymentService.recordPartnerTransaction(
      {
        payerId: user._id as any,
        paymentRef: checkout.accountNumber,
        accountName: checkout.accountName,
        amount: checkout.amount.toString(),
        transactionType: TransactionType.APPLICATION,
        applicationId: application._id as any,
      },
      session
    );
  }

  // Checks run in the same order applicants have always seen the errors
  private async validateNewApplication(
    payload: ICreateApplicationPayload,
    uploads: IApplicationUploads
  ): Promise<IValidatedApplication> {
    const { passport: passportFile, docFromCommunityHead: docFile } = uploads;

    if (!passportFile) throw new BadRequestError("Passport is required");
    this.assertUploadTypes(uploads);

    if (!payload.dateOfBirth) throw new BadRequestError("Date of birth is required");
    const dateOfBirth = this.parseDateOfBirth(payload.dateOfBirth);

    // One paid application per NIN can await review at a time; unpaid ones don't block a retry
    if (payload.nin && (await this.applicationRepository.findAwaitingReviewByNin(payload.nin))) {
      throw new BadRequestError("Existing application pending");
    }

    return { passportFile, docFile, dateOfBirth };
  }

  private assertUploadTypes({ passport, docFromCommunityHead }: IApplicationUploads): void {
    if (passport && !IMAGE_MIME_TYPES.includes(passport.mimetype)) {
      throw new BadRequestError("Passport must be a JPG or PNG image");
    }
    if (docFromCommunityHead && docFromCommunityHead.mimetype !== "application/pdf") {
      throw new BadRequestError("Community head document must be a PDF file");
    }
  }

  private parseDateOfBirth(value: string): Date {
    const dateOfBirth = new Date(value);
    if (isNaN(dateOfBirth.getTime())) throw new BadRequestError("Invalid date of birth");
    if (dateOfBirth > new Date()) throw new BadRequestError("Date of birth cannot be in the future");
    return dateOfBirth;
  }

  private async uploadApplicationFiles({ passportFile, docFile }: IValidatedApplication) {
    const [passport, doc] = await Promise.all([
      this.storageService.upload(passportFile.buffer, "applications", "image"),
      docFile ? this.storageService.upload(docFile.buffer, "applications", "raw") : Promise.resolve(null),
    ]);
    return { passport, doc };
  }

  // The application already points at the new files, so a leftover old file is only logged
  private async removeReplacedFiles(files: { publicId: string; resourceType: StorageResourceType }[]): Promise<void> {
    for (const { publicId, resourceType } of files) {
      try {
        await this.storageService.delete(publicId, resourceType);
      } catch (error) {
        console.error(`Failed to delete replaced application file ${publicId} from storage:`, error);
      }
    }
  }

  private buildApplication(
    user: IUser,
    payload: ICreateApplicationPayload,
    validated: IValidatedApplication,
    files: Awaited<ReturnType<ApplicationService["uploadApplicationFiles"]>>
  ): Partial<IApplication> {
    return {
      fullNames: payload.fullNames,
      dateOfBirth: validated.dateOfBirth,
      fatherNames: payload.fatherNames,
      motherNames: payload.motherNames,
      nativeTown: payload.nativeTown,
      nativePollingUnit: payload.nativePollingUnit,
      nativePoliticalWard: payload.nativePoliticalWard,
      village: payload.village,
      communityHead: payload.communityHead,
      communityHeadContact: payload.communityHeadContact,
      currentAddress: payload.currentAddress,
      lga: APPLICATION_LGA,
      stateOfOrigin: HOME_STATE,
      nin: payload.nin,
      passport: files.passport.secureUrl,
      passportPublicId: files.passport.publicId,
      docFromCommunityHead: files.doc?.secureUrl || null,
      docFromCommunityHeadPublicId: files.doc?.publicId || null,
      status: ApplicationStatus.PENDING_PAYMENT,
      user: user._id as any,
      isResidentOfOgun: null,
      lgaOfResident: null,
    };
  }

  // Officials only ever see their own LGA; the super admin sees every LGA or narrows down to one
  private scopeFilter(admin: IAdmin, { lga, state }: IApplicationFilters): FilterQuery<IApplication> {
    if (!isSuperAdmin(admin)) {
      if (lga && lga !== admin.lga) {
        throw new ForbiddenError("Officials can only view applications relating to their LGA");
      }
      return officialLgaFilter(admin);
    }

    if (!lga) return {};

    const selectedState = state || HOME_STATE;
    if (!getLgas(selectedState)) throw new BadRequestError("Invalid state");
    if (!isValidLga(selectedState, lga)) throw new BadRequestError(`Invalid LGA for ${selectedState} State`);

    return lgaApplicationsFilter(selectedState, lga);
  }

  private buildReportFilter(admin: IAdmin, filters: IApplicationFilters): FilterQuery<IApplication> {
    const { status, startDate, endDate } = filters;
    const filter: FilterQuery<IApplication> = this.scopeFilter(admin, filters);

    if (status) {
      if (!Object.values(ApplicationStatus).includes(status as ApplicationStatus)) {
        throw new BadRequestError("Invalid application status");
      }
      filter.status = status as ApplicationStatus;
    } else {
      // Unpaid applications are left out unless asked for explicitly
      filter.status = { $ne: ApplicationStatus.PENDING_PAYMENT };
    }

    if (startDate || endDate) {
      const dateRange: { $gte?: Date; $lte?: Date } = {};

      if (startDate) {
        if (!isValidDateFormat(startDate)) {
          throw new BadRequestError("Invalid startDate format. Expected YYYY-MM-DD.");
        }
        dateRange.$gte = new Date(`${startDate}T00:00:00.000Z`);
      }

      if (endDate) {
        if (!isValidDateFormat(endDate)) {
          throw new BadRequestError("Invalid endDate format. Expected YYYY-MM-DD.");
        }
        dateRange.$lte = new Date(`${endDate}T23:59:59.999Z`);
      }

      filter.pendingApprovalRejectionDate = dateRange;
    }

    return filter;
  }
}
