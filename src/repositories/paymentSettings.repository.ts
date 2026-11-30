import { Model } from "mongoose";
import { IPaymentDefaults } from "../config/env";
import { IPaymentSettings, PAYMENT_SETTINGS_KEY } from "../models/paymentSettings.model";

export interface IPaymentSettingsRepository {
  find(): Promise<IPaymentSettings | null>;
  createIfMissing(defaults: IPaymentDefaults): Promise<void>;
  save(settings: IPaymentSettings): Promise<IPaymentSettings>;
}

export class PaymentSettingsRepository implements IPaymentSettingsRepository {
  constructor(private readonly paymentSettingsModel: Model<IPaymentSettings>) {}

  public async find(): Promise<IPaymentSettings | null> {
    return await this.paymentSettingsModel.findOne({ key: PAYMENT_SETTINGS_KEY }).exec();
  }

  // Upsert so several instances booting together still end up with one document
  public async createIfMissing(defaults: IPaymentDefaults): Promise<void> {
    await this.paymentSettingsModel
      .updateOne({ key: PAYMENT_SETTINGS_KEY }, { $setOnInsert: defaults }, { upsert: true })
      .exec();
  }

  public async save(settings: IPaymentSettings): Promise<IPaymentSettings> {
    return await settings.save();
  }
}
