import mongoose, { Schema, Document, Types } from "mongoose";

export enum ApplicationStatus {
  APPROVED = 'approved',
  REJECTED = 'rejected',
  PENDING = 'pending',
  PENDING_PAYMENT = 'pending_payment',
}

export interface IApplication extends Document {
  fullNames: string;
  dateOfBirth: Date;
  nin?: string;
  fatherNames?: string | null;
  motherNames?: string | null;
  nativeTown?: string | null;
  nativePollingUnit?: string | null;
  nativePoliticalWard?: string | null;
  village?: string | null;
  communityHead?: string | null;
  communityHeadContact?: string | null;
  passport: string;
  passportPublicId?: string;
  docFromCommunityHead?: string | null;
  docFromCommunityHeadPublicId?: string | null;
  currentAddress: string;
  stateOfOrigin: string;
  lga: string;
  isResidentOfOgun?: boolean | null;
  lgaOfResident?: string | null;
  status: ApplicationStatus;
  pendingPaymentLink?: string | null;
  pendingApprovalRejectionDate?: Date | null
  user: Types.ObjectId; // reference to User model
  approvedBy?: Types.ObjectId | null;
  rejectedBy?: Types.ObjectId | null;
  // Shown to the applicant so they know what to fix before resubmitting
  rejectionReason?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const applicationSchema = new Schema<IApplication>(
  {
    fullNames: { type: String, required: true },
    dateOfBirth: { type: Date, required: true },
    nin: { type: String },
    fatherNames: { type: String },
    motherNames: { type: String },
    nativeTown: { type: String },
    nativePollingUnit: { type: String },
    nativePoliticalWard: { type: String },
    village: { type: String },
    communityHead: { type: String },
    communityHeadContact: { type: String },
    passport: { type: String, required: true },
    passportPublicId: { type: String, required: true },
    docFromCommunityHead: { type: String },
    docFromCommunityHeadPublicId: { type: String },
    currentAddress: { type: String, required: true },
    lga: { type: String, required: true },
    stateOfOrigin: { type: String, required: true },
    isResidentOfOgun: { type: Boolean },
    lgaOfResident: { type: String },
    status: { type: String, enum: Object.values(ApplicationStatus), required: true },
    pendingPaymentLink: { type: String },
    pendingApprovalRejectionDate: { type: Date, default: null },
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    approvedBy: {
      type: Schema.Types.ObjectId,
      ref: "Admin",
    },
    rejectedBy: {
      type: Schema.Types.ObjectId,
      ref: "Admin",
    },
    rejectionReason: { type: String, default: null },
  },
  { timestamps: true }
);
// Admin list: status + LGA (each $or branch needs its own index)
applicationSchema.index({ status: 1, lga: 1 });
applicationSchema.index({ status: 1, lgaOfResident: 1 });

// Applicant's own applications
applicationSchema.index({ user: 1, createdAt: -1 });
// Admin's filtered applications
applicationSchema.index({ approvedBy: 1, status: 1 });
applicationSchema.index({ rejectedBy: 1, status: 1 });

export const Application = mongoose.model<IApplication>("Application", applicationSchema);
