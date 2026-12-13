import { ClientSession, Model, Types } from "mongoose";
import { ICertificate } from "../models/certificate.model";
import { IApplication } from "../models/application.model";

// Internal application fields that applicants and officials should not see
const APPLICATION_PUBLIC_FIELDS =
  "-pendingPaymentLink -passportPublicId -pendingApprovalRejectionDate";

const CERTIFICATE_PUBLIC_FIELDS =
  "-verificationCode -verificationCodeUses -emailOfVerification -isVerificationCodeGenerated -isVerificationPaymentPending -pendingPaymentLink";

// The application with the official who approved it, plus the official who revoked the certificate
const withReviewers = (reviewerFields: string) => [
  {
    path: "application",
    select: APPLICATION_PUBLIC_FIELDS,
    populate: { path: "approvedBy", select: reviewerFields },
  },
  { path: "revokedBy", select: reviewerFields },
];

export type CertificateWithApplication = Omit<ICertificate, "application"> & { application: IApplication };

export interface ICertificateRepository {
  findById(id: unknown): Promise<ICertificate | null>;
  findByIdWithApplication(id: string): Promise<CertificateWithApplication | null>;
  findByIdForView(id: string, reviewerFields: string): Promise<any | null>;
  findByUserAndApplication(userId: unknown, applicationId: string): Promise<ICertificate | null>;
  findByRef(certificateRef: string): Promise<ICertificate | null>;
  findByRefWithDetails(certificateRef: string): Promise<ICertificate | null>;
  findByHashForVerification(certificateHash: string, reviewerFields: string): Promise<any | null>;
  findByUser(userId: unknown, reviewerFields: string): Promise<unknown[]>;
  findByApplicationForUser(applicationId: string, userId: unknown, reviewerFields: string): Promise<unknown | null>;
  findByApplications(applicationIds: Types.ObjectId[], reviewerFields: string): Promise<unknown[]>;
  create(data: Partial<ICertificate>, session?: ClientSession): Promise<ICertificate>;
  save(certificate: ICertificate, session?: ClientSession): Promise<ICertificate>;
  clearPendingVerificationPayment(ids: Types.ObjectId[]): Promise<void>;
  recordVerificationCodeUse(id: unknown, verificationCode: string, maxUses: number): Promise<number | null>;
  clearVerificationCode(id: unknown, verificationCode: string): Promise<void>;
}

export class CertificateRepository implements ICertificateRepository {
  constructor(private readonly certificateModel: Model<ICertificate>) {}

  public async findById(id: unknown): Promise<ICertificate | null> {
    return await this.certificateModel.findById(id).exec();
  }

  public async findByIdWithApplication(id: string): Promise<CertificateWithApplication | null> {
    return (await this.certificateModel
      .findById(id)
      .populate<{ application: IApplication }>("application")
      .exec()) as CertificateWithApplication | null;
  }

  public async findByIdForView(id: string, reviewerFields: string): Promise<any | null> {
    return await this.certificateModel.findById(id).populate(withReviewers(reviewerFields)).lean().exec();
  }

  public async findByUserAndApplication(userId: unknown, applicationId: string): Promise<ICertificate | null> {
    return await this.certificateModel.findOne({ user: userId, application: applicationId }).exec();
  }

  public async findByRef(certificateRef: string): Promise<ICertificate | null> {
    return await this.certificateModel.findOne({ certificateRef }).exec();
  }

  public async findByRefWithDetails(certificateRef: string): Promise<ICertificate | null> {
    return await this.certificateModel
      .findOne({ certificateRef })
      .populate("application")
      .populate("user", "firstName lastName email")
      .exec();
  }

  // Public lookup, so the verification code and payment state are left out
  public async findByHashForVerification(certificateHash: string, reviewerFields: string): Promise<any | null> {
    return await this.certificateModel
      .findOne({ certificateHash })
      .select(CERTIFICATE_PUBLIC_FIELDS)
      .populate(withReviewers(reviewerFields))
      .lean()
      .exec();
  }

  public async findByUser(userId: unknown, reviewerFields: string): Promise<unknown[]> {
    return await this.certificateModel
      .find({ user: userId })
      .populate(withReviewers(reviewerFields))
      .sort({ createdAt: -1 })
      .lean()
      .exec();
  }

  public async findByApplicationForUser(
    applicationId: string,
    userId: unknown,
    reviewerFields: string
  ): Promise<unknown | null> {
    return await this.certificateModel
      .findOne({ application: applicationId, user: userId })
      .populate(withReviewers(reviewerFields))
      .lean()
      .exec();
  }

  public async findByApplications(applicationIds: Types.ObjectId[], reviewerFields: string): Promise<unknown[]> {
    return await this.certificateModel
      .find({ application: { $in: applicationIds } })
      .sort({ createdAt: -1 })
      .populate(withReviewers(reviewerFields))
      .lean()
      .exec();
  }

  public async create(data: Partial<ICertificate>, session?: ClientSession): Promise<ICertificate> {
    const [certificate] = await this.certificateModel.create([data], { session });
    return certificate as ICertificate;
  }

  public async save(certificate: ICertificate, session?: ClientSession): Promise<ICertificate> {
    return await certificate.save({ session });
  }

  public async clearPendingVerificationPayment(ids: Types.ObjectId[]): Promise<void> {
    await this.certificateModel
      .updateMany(
        { _id: { $in: ids }, isVerificationCodeGenerated: { $ne: true } },
        { $set: { isVerificationPaymentPending: false } }
      )
      .exec();
  }

  // Counts a use atomically so concurrent lookups cannot exceed the limit; null when the code is used up
  public async recordVerificationCodeUse(id: unknown, verificationCode: string, maxUses: number): Promise<number | null> {
    const certificate = await this.certificateModel
      .findOneAndUpdate(
        // $not also matches certificates created before the counter existed
        { _id: id, verificationCode, verificationCodeUses: { $not: { $gte: maxUses } } },
        { $inc: { verificationCodeUses: 1 } },
        { new: true, projection: { verificationCodeUses: 1 } }
      )
      .lean()
      .exec();

    return certificate ? (certificate.verificationCodeUses as number) : null;
  }

  // Only clears the code that was used, in case a new one was issued in between
  public async clearVerificationCode(id: unknown, verificationCode: string): Promise<void> {
    await this.certificateModel
      .updateOne(
        { _id: id, verificationCode },
        {
          $set: {
            verificationCode: null,
            emailOfVerification: null,
            isVerificationCodeGenerated: false,
            verificationCodeUses: 0,
          },
        }
      )
      .exec();
  }
}
