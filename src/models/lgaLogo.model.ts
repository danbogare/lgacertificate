import mongoose, { Schema, Document, Types } from "mongoose";

export interface ILgaLogo extends Document {
  lga: string;
  logoUrl: string;
  logoPublicId: string;
  updatedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const lgaLogoSchema = new Schema<ILgaLogo>(
  {
    lga: { type: String, required: true, unique: true },
    logoUrl: { type: String, required: true },
    logoPublicId: { type: String, required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: "Admin", required: true },
  },
  { timestamps: true }
);

export const LgaLogo = mongoose.model<ILgaLogo>("LgaLogo", lgaLogoSchema);
