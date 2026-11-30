import mongoose, { Schema, Document, Types } from "mongoose";
import { IProcessingChargeConfig } from "../config/env";

export const PAYMENT_SETTINGS_KEY = "payment";

// A single document holding the prices and gateway charges the super admin manages
export interface IPaymentSettings extends Document {
  key: string;
  applicationAmount: number;
  certificateAmount: number;
  // Flat amount we keep on every payment, whichever gateway is used
  platformFee: number;
  flutterwave: IProcessingChargeConfig;
  partner: IProcessingChargeConfig;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const processingChargeSchema = new Schema<IProcessingChargeConfig>(
  {
    percent: { type: Number, required: true, min: 0 },
    flat: { type: Number, required: true, min: 0 },
    cap: { type: Number, default: null, min: 0 },
    vatPercent: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const paymentSettingsSchema = new Schema<IPaymentSettings>(
  {
    key: { type: String, required: true, unique: true, default: PAYMENT_SETTINGS_KEY },
    applicationAmount: { type: Number, required: true, min: 1 },
    certificateAmount: { type: Number, required: true, min: 1 },
    platformFee: { type: Number, required: true, min: 0 },
    flutterwave: { type: processingChargeSchema, required: true },
    partner: { type: processingChargeSchema, required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: "Admin" },
  },
  { timestamps: true }
);

export const PaymentSettings = mongoose.model<IPaymentSettings>("PaymentSettings", paymentSettingsSchema);
