import { Model } from "mongoose";
import { ILgaLogo } from "../models/lgaLogo.model";

export interface ILgaLogoRepository {
  findByLga(lga: string): Promise<ILgaLogo | null>;
  upsertByLga(lga: string, data: Pick<ILgaLogo, "logoUrl" | "logoPublicId" | "updatedBy">): Promise<ILgaLogo>;
  deleteByLga(lga: string): Promise<void>;
}

export class LgaLogoRepository implements ILgaLogoRepository {
  constructor(private readonly lgaLogoModel: Model<ILgaLogo>) {}

  public async findByLga(lga: string): Promise<ILgaLogo | null> {
    return await this.lgaLogoModel.findOne({ lga }).exec();
  }

  public async upsertByLga(
    lga: string,
    data: Pick<ILgaLogo, "logoUrl" | "logoPublicId" | "updatedBy">
  ): Promise<ILgaLogo> {
    return await this.lgaLogoModel
      .findOneAndUpdate({ lga }, { ...data, lga }, { upsert: true, new: true, runValidators: true })
      .orFail()
      .exec();
  }

  public async deleteByLga(lga: string): Promise<void> {
    await this.lgaLogoModel.deleteOne({ lga }).exec();
  }
}
