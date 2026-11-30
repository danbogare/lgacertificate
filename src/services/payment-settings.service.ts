import { IProcessingChargeConfig } from "../config/env";
import { IAdmin } from "../models/admin.model";
import { AuditAction, AuditTargetType } from "../models/auditLog.model";
import { IPaymentSettings } from "../models/paymentSettings.model";
import { TransactionType } from "../models/transaction.model";
import { IPaymentSettingsRepository } from "../repositories/paymentSettings.repository";
import { IAuditContext } from "../interfaces/audit.interface";
import { BadRequestError, ForbiddenError } from "../errors/error";
import { isSuperAdmin } from "../utils/admin-scope";
import { IAuditService } from "./audit.service";

export type PaymentGateway = "flutterwave" | "partner";

const GATEWAYS: PaymentGateway[] = ["flutterwave", "partner"];

export interface IPaymentSettingsUpdate {
  applicationAmount?: number;
  certificateAmount?: number;
  platformFee?: number;
  flutterwave?: Partial<IProcessingChargeConfig>;
  partner?: Partial<IProcessingChargeConfig>;
}

export interface IGatewayQuote {
  charge: number;
  total: number;
}

export interface IItemFees {
  amount: number;
  platformFee: number;
  flutterwave: IGatewayQuote;
  partner: IGatewayQuote;
}

export interface IFeeSchedule {
  application: IItemFees;
  certificate: IItemFees;
}

export interface IPaymentSettingsView {
  settings: IPaymentSettings;
  fees: IFeeSchedule;
}

export interface IPaymentSettingsService {
  getFees(): Promise<IFeeSchedule>;
  getTotal(item: TransactionType, gateway: PaymentGateway): Promise<number>;
  getSettings(admin: IAdmin): Promise<IPaymentSettingsView>;
  updateSettings(admin: IAdmin, update: IPaymentSettingsUpdate, context: IAuditContext): Promise<IPaymentSettingsView>;
}

// Grosses up the amount so we still receive it in full after the gateway takes its cut plus VAT:
// C = (N + flat) / (1 - rate), with rate and flat each multiplied by (1 + vat).
// Once the charge would exceed the cap (plus VAT), the payer pays N + cap * (1 + vat).
// Rounded up to the next naira so we never land short.
export function addProcessingCharges(amount: number, { percent, flat, cap, vatPercent }: IProcessingChargeConfig) {
  const vatMultiplier = 1 + vatPercent / 100;
  const effectiveRate = (percent / 100) * vatMultiplier;
  if (effectiveRate >= 1) throw new Error("Processing charge rate must be below 100%");

  const grossed = (amount + flat * vatMultiplier) / (1 - effectiveRate);
  const maxCharge = cap === null ? null : cap * vatMultiplier;
  const total = maxCharge !== null && grossed - amount > maxCharge ? amount + maxCharge : grossed;
  // Trim float noise first so an exact amount isn't pushed up a naira
  return Math.ceil(Number(total.toFixed(2)));
}

export class PaymentSettingsService implements IPaymentSettingsService {
  constructor(
    private readonly paymentSettingsRepository: IPaymentSettingsRepository,
    private readonly auditService: IAuditService
  ) {}

  public async getFees(): Promise<IFeeSchedule> {
    return this.buildFeeSchedule(await this.loadSettings());
  }

  // What the payer is charged: the item's price plus the platform fee, grossed up for the gateway
  public async getTotal(item: TransactionType, gateway: PaymentGateway): Promise<number> {
    const settings = await this.loadSettings();
    return addProcessingCharges(this.baseAmount(settings, item) + settings.platformFee, settings[gateway]);
  }

  public async getSettings(admin: IAdmin): Promise<IPaymentSettingsView> {
    this.assertSuperAdmin(admin);
    const settings = await this.loadSettings();
    return { settings, fees: this.buildFeeSchedule(settings) };
  }

  public async updateSettings(
    admin: IAdmin,
    update: IPaymentSettingsUpdate,
    context: IAuditContext
  ): Promise<IPaymentSettingsView> {
    this.assertSuperAdmin(admin);

    const settings = await this.loadSettings();
    const previous = this.snapshot(settings);

    // Set fields one by one so a partial update keeps whatever it leaves out
    const { flutterwave, partner, ...amounts } = update;
    const changes: [string, unknown][] = [
      ...Object.entries(amounts),
      ...Object.entries(flutterwave ?? {}).map(([field, value]): [string, unknown] => [`flutterwave.${field}`, value]),
      ...Object.entries(partner ?? {}).map(([field, value]): [string, unknown] => [`partner.${field}`, value]),
    ];
    for (const [path, value] of changes) {
      if (value !== undefined) settings.set(path, value);
    }

    for (const gateway of GATEWAYS) {
      const { percent, vatPercent } = settings[gateway];
      if ((percent / 100) * (1 + vatPercent / 100) >= 1) {
        throw new BadRequestError(`${gateway} charge percent including VAT must be below 100%`);
      }
    }

    settings.updatedBy = admin._id as any;
    const saved = await this.paymentSettingsRepository.save(settings);

    await this.auditService.record(
      {
        admin: admin._id as any,
        action: AuditAction.PAYMENT_SETTINGS_UPDATED,
        target: { type: AuditTargetType.PAYMENT_SETTINGS, id: saved._id as any },
        details: { previous, current: this.snapshot(saved) },
      },
      context
    );

    return { settings: saved, fees: this.buildFeeSchedule(saved) };
  }

  private async loadSettings(): Promise<IPaymentSettings> {
    const settings = await this.paymentSettingsRepository.find();
    // Created at boot by the seeder, so this only happens if the document was removed by hand
    if (!settings) throw new Error("Payment settings are missing; restart the server to recreate them");
    return settings;
  }

  private baseAmount(settings: IPaymentSettings, item: TransactionType): number {
    return item === TransactionType.APPLICATION ? settings.applicationAmount : settings.certificateAmount;
  }

  private buildFeeSchedule(settings: IPaymentSettings): IFeeSchedule {
    const itemFees = (item: TransactionType): IItemFees => {
      const amount = this.baseAmount(settings, item);
      const quote = (gateway: PaymentGateway): IGatewayQuote => {
        const total = addProcessingCharges(amount + settings.platformFee, settings[gateway]);
        return { charge: total - amount - settings.platformFee, total };
      };
      return { amount, platformFee: settings.platformFee, flutterwave: quote("flutterwave"), partner: quote("partner") };
    };

    return { application: itemFees(TransactionType.APPLICATION), certificate: itemFees(TransactionType.CERTIFICATE) };
  }

  private snapshot(settings: IPaymentSettings) {
    const { applicationAmount, certificateAmount, platformFee, flutterwave, partner } = settings.toObject();
    return { applicationAmount, certificateAmount, platformFee, flutterwave, partner };
  }

  private assertSuperAdmin(admin: IAdmin): void {
    if (!isSuperAdmin(admin)) throw new ForbiddenError("Only the super admin can manage payment settings");
  }
}
