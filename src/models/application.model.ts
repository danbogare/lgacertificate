import mongoose, { Schema, Document, Types } from "mongoose";
import { StorageResourceType } from "../services/storage.service";

export enum ApplicationStatus {
  APPROVED = 'approved',
  REJECTED = 'rejected',
  PENDING = 'pending',
  PENDING_PAYMENT = 'pending_payment',
}

export interface IApplication extends Document {
  fullNames: string;
  placeOfOrigin: string;
  // Home address within the local government
  homeAddress: string;
  // Only given when it differs from the home address
  residentialAddress?: string | null;
  dateOfBirth: Date;
  placeOfBirth: string;
  fatherName: string;
  fatherHomeAddress: string;
  fatherPhone: string;
  motherName: string;
  // Only given when it differs from the father's home address
  motherHomeAddress?: string | null;
  motherMaidenName: string;
  purpose: string;
  phone: string;
  passport: string;
  passportPublicId?: string;
  // Optional letter or attestation from the applicant's community head
  communityHeadName?: string | null;
  communityHeadContact?: string | null;
  communityHeadDocument?: string | null;
  communityHeadDocumentPublicId?: string | null;
  // PDFs are stored as raw files, so deleting one needs to know which kind it was
  communityHeadDocumentResourceType?: StorageResourceType | null;
  stateOfOrigin: string;
  // Fixed by the server; used for the certificate number, LGA logo and signatories
  lga: string;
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
    // Required by the request validator; left optional here so applications saved before these fields
    // existed can still be paid for and reviewed
    placeOfOrigin: { type: String },
    homeAddress: { type: String },
    residentialAddress: { type: String, default: null },
    dateOfBirth: { type: Date, required: true },
    placeOfBirth: { type: String },
    fatherName: { type: String },
    fatherHomeAddress: { type: String },
    fatherPhone: { type: String },
    motherName: { type: String },
    motherHomeAddress: { type: String, default: null },
    motherMaidenName: { type: String },
    purpose: { type: String },
    phone: { type: String },
    passport: { type: String, required: true },
    passportPublicId: { type: String, required: true },
    communityHeadName: { type: String, default: null },
    communityHeadContact: { type: String, default: null },
    communityHeadDocument: { type: String, default: null },
    communityHeadDocumentPublicId: { type: String, default: null },
    communityHeadDocumentResourceType: { type: String, enum: ["image", "raw"], default: null },
    lga: { type: String, required: true },
    stateOfOrigin: { type: String, required: true },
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
// Admin lists by status, newest first
applicationSchema.index({ status: 1, createdAt: -1 });

// Applicant's own applications
applicationSchema.index({ user: 1, createdAt: -1 });
// Admin's filtered applications
applicationSchema.index({ approvedBy: 1, status: 1 });
applicationSchema.index({ rejectedBy: 1, status: 1 });

export const Application = mongoose.model<IApplication>("Application", applicationSchema);
