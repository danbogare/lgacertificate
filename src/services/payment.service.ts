import mongoose, { ClientSession } from "mongoose";
import { ITransaction, TransactionStatus, TransactionType } from "../models/transaction.model";
import {
  IPartnerTransaction,
  PaymentMethod,
  PaymentStatus,
  PaymentType,
} from "../models/partnerTransaction.model";
import { ITransactionRepository } from "../repositories/transaction.repository";
import { IPartnerTransactionRepository } from "../repositories/partnerTransaction.repository";
import { IFlutterwaveService } from "./flutterwave.service";
import { IPartnerPaymentService } from "./partner-payment.service";
import { ICryptoService } from "./crypto.service";
import { CheckoutMethod, IPaymentRedirectQuery } from "../interfaces/payment.interface";
import { BadRequestError, NotFoundError, PaymentProviderError } from "../errors/error";
import { IPaymentSettingsService } from "./payment-settings.service";

export interface IFlutterwaveCheckout {
  // What is being paid for; its price comes from the payment settings
  item: TransactionType;
  redirectUrl: string;
  title: string;
  customer: { email: string; name: string; phone: string };
}

export interface IFlutterwaveCheckoutResult {
  transactionRef: string;
  // What the payer is charged, including processing charges
  amount: number;
  paymentLink: string;
}

export interface IPartnerPayer {
  firstName: string;
  lastName: string;
}

export interface IPartnerCheckoutResult {
  // The webhook identifies the payment by this account number and name
  accountNumber: string;
  accountName: string;
  amount: number;
  paymentData: unknown;
}

export type FlutterwaveVerification =
  | { alreadyVerified: true; transaction: ITransaction }
  | { alreadyVerified: false; transaction: ITransaction; transactionId: number; providerRef?: string };

export type ConfirmedFlutterwavePayment = Extract<FlutterwaveVerification, { alreadyVerified: false }>;

export interface IPaymentStatus {
  status: TransactionStatus;
  paymentMethod: CheckoutMethod;
  transaction: ITransaction | IPartnerTransaction;
}

export interface IPaymentService {
  startFlutterwaveCheckout(checkout: IFlutterwaveCheckout): Promise<IFlutterwaveCheckoutResult>;
  startPartnerCheckout(payer: IPartnerPayer, item: TransactionType): Promise<IPartnerCheckoutResult>;
  recordTransaction(data: Partial<ITransaction>, session?: ClientSession): Promise<ITransaction>;
  recordPartnerTransaction(data: Partial<IPartnerTransaction>, session?: ClientSession): Promise<IPartnerTransaction>;
  verifyFlutterwavePayment(query: IPaymentRedirectQuery): Promise<FlutterwaveVerification>;
  verifyFlutterwaveWebhook(transactionRef: string, transactionId: number): Promise<FlutterwaveVerification | null>;
  markTransactionSuccessful(verification: ConfirmedFlutterwavePayment, session?: ClientSession): Promise<void>;
  getPaymentStatus(payerId: string, sourceId: string, source?: string): Promise<IPaymentStatus>;
}

export class PaymentService implements IPaymentService {
  constructor(
    private readonly transactionRepository: ITransactionRepository,
    private readonly partnerTransactionRepository: IPartnerTransactionRepository,
    private readonly flutterwaveService: IFlutterwaveService,
    private readonly partnerPaymentService: IPartnerPaymentService,
    private readonly cryptoService: ICryptoService,
    private readonly paymentSettingsService: IPaymentSettingsService
  ) {}

  public async startFlutterwaveCheckout(checkout: IFlutterwaveCheckout): Promise<IFlutterwaveCheckoutResult> {
    const transactionRef = this.cryptoService.generateTransactionRef();
    const amount = await this.paymentSettingsService.getTotal(checkout.item, "flutterwave");

    const response = await this.flutterwaveService.initializePayment({
      tx_ref: transactionRef,
      amount: amount.toString(),
      currency: "NGN",
      redirect_url: checkout.redirectUrl,
      customer: {
        email: checkout.customer.email,
        name: checkout.customer.name,
        phone_number: checkout.customer.phone,
      },
      customizations: { title: checkout.title },
    });

    if (response.status !== "success") throw new PaymentProviderError();

    return { transactionRef, amount, paymentLink: response.data?.link };
  }

  // The partner names the account after the payer, so each account number is what makes a payment unique
  public async startPartnerCheckout(payer: IPartnerPayer, item: TransactionType): Promise<IPartnerCheckoutResult> {
    const amount = await this.paymentSettingsService.getTotal(item, "partner");

    const response = await this.partnerPaymentService.createDynamicAccount({
      firstName: payer.firstName,
      lastName: payer.lastName,
      amount: amount.toString(),
    });

    if (!response.success) {
      console.error("Partner dynamic account request failed:", response);
      throw new PaymentProviderError();
    }

    const paymentData = response.data?.result?.data;
    if (!paymentData?.accountNumber || !paymentData?.accountName) {
      console.error("Partner dynamic account response is missing account details:", response);
      throw new PaymentProviderError();
    }

    return { accountNumber: paymentData.accountNumber, accountName: paymentData.accountName, amount, paymentData };
  }

  public async recordTransaction(data: Partial<ITransaction>, session?: ClientSession): Promise<ITransaction> {
    return await this.transactionRepository.create(data, session);
  }

  public async recordPartnerTransaction(
    data: Partial<IPartnerTransaction>,
    session?: ClientSession
  ): Promise<IPartnerTransaction> {
    return await this.partnerTransactionRepository.create(
      { ...data, type: PaymentType.CAPTURE, status: PaymentStatus.PENDING, method: PaymentMethod.BANK_TRANSFER },
      session
    );
  }

  // Checks a Flutterwave redirect against the provider. Failed and pending payments are
  // recorded on the transaction and rejected; a successful one is returned for the caller to finalise.
  public async verifyFlutterwavePayment(query: IPaymentRedirectQuery): Promise<FlutterwaveVerification> {
    const { tx_ref: transactionRef, status, transaction_id } = query;

    if (!transactionRef || !status || !transaction_id) {
      throw new BadRequestError("missing required query parameters");
    }

    const transaction = await this.transactionRepository.findByRef(transactionRef);
    if (!transaction) throw new BadRequestError("wrong transaction reference");

    // Checked first so a replayed "failed" redirect can't undo a payment the webhook already confirmed
    if (transaction.status === TransactionStatus.SUCCESSFUL) {
      return { alreadyVerified: true, transaction };
    }

    if (status === "failed") {
      transaction.status = TransactionStatus.FAILED;
      await this.transactionRepository.save(transaction);
      throw new BadRequestError("transaction failed");
    }

    return await this.confirmWithFlutterwave(transaction, Number(transaction_id));
  }

  // Resolves to null when the reference isn't one of ours, so the webhook can acknowledge and move on
  public async verifyFlutterwaveWebhook(
    transactionRef: string,
    transactionId: number
  ): Promise<FlutterwaveVerification | null> {
    const transaction = await this.transactionRepository.findByRef(transactionRef);
    if (!transaction) return null;

    if (transaction.status === TransactionStatus.SUCCESSFUL) {
      return { alreadyVerified: true, transaction };
    }

    return await this.confirmWithFlutterwave(transaction, transactionId);
  }

  // The redirect query and webhook body only say which charge to look at; Flutterwave's verify API is what
  // decides. The charge must belong to this transaction and cover its full amount.
  private async confirmWithFlutterwave(
    transaction: ITransaction,
    transactionId: number
  ): Promise<FlutterwaveVerification> {
    if (!Number.isInteger(transactionId)) throw new BadRequestError("invalid transaction id");

    const response = await this.flutterwaveService.verifyTransaction(transactionId);
    if (response?.status !== "success") throw new PaymentProviderError();

    const charge = response.data;
    if (charge?.tx_ref !== transaction.transactionRef) throw new BadRequestError("wrong transaction reference");

    transaction.transactionId = transactionId;

    if (charge.status === "pending") {
      await this.transactionRepository.save(transaction);
      throw new BadRequestError("transaction still pending");
    }

    const isFullyPaid = charge.currency === "NGN" && Number(charge.amount) >= Number(transaction.amount);
    if (charge.status !== "successful" || !isFullyPaid) {
      transaction.status = TransactionStatus.FAILED;
      await this.transactionRepository.save(transaction);
      throw new BadRequestError("transaction failed");
    }

    return { alreadyVerified: false, transaction, transactionId, providerRef: charge.flw_ref };
  }

  public async markTransactionSuccessful(
    verification: ConfirmedFlutterwavePayment,
    session?: ClientSession
  ): Promise<void> {
    const { transaction } = verification;
    transaction.status = TransactionStatus.SUCCESSFUL;
    transaction.transactionId = verification.transactionId;
    transaction.providerRef = verification.providerRef;
    await this.transactionRepository.save(transaction, session);
  }

  // sourceId is an application or certificate id; without a source both are tried. Online and transfer
  // attempts are looked at together: a successful one wins, otherwise the most recent attempt is reported.
  public async getPaymentStatus(payerId: string, sourceId: string, source?: string): Promise<IPaymentStatus> {
    if (!mongoose.isValidObjectId(sourceId)) throw new BadRequestError("Invalid sourceId");

    let attempts: IPaymentStatus[];
    if (!source) {
      attempts = await this.findPaymentAttempts(TransactionType.APPLICATION, sourceId, payerId);
      if (attempts.length === 0) {
        attempts = await this.findPaymentAttempts(TransactionType.CERTIFICATE, sourceId, payerId);
      }
    } else if (source === TransactionType.APPLICATION || source === TransactionType.CERTIFICATE) {
      attempts = await this.findPaymentAttempts(source, sourceId, payerId);
    } else {
      throw new BadRequestError("Invalid source type");
    }

    if (attempts.length === 0) throw new NotFoundError("Transaction not found");

    return (
      attempts.find((attempt) => attempt.status === TransactionStatus.SUCCESSFUL) ??
      attempts.reduce((latest, attempt) => (createdAt(attempt) > createdAt(latest) ? attempt : latest))
    );
  }

  // Other people's transactions are left out, so they look the same as missing ones
  private async findPaymentAttempts(
    type: TransactionType,
    sourceId: string,
    payerId: string
  ): Promise<IPaymentStatus[]> {
    const [online, transfer] =
      type === TransactionType.APPLICATION
        ? await Promise.all([
            this.transactionRepository.findLatestByApplication(sourceId),
            this.partnerTransactionRepository.findByApplicationId(sourceId),
          ])
        : await Promise.all([
            this.transactionRepository.findLatestByCertificate(sourceId),
            this.partnerTransactionRepository.findByCertificateId(sourceId),
          ]);

    const attempts: IPaymentStatus[] = [];
    if (online && online.user.toString() === payerId) {
      attempts.push({
        status: (online.status as TransactionStatus) ?? TransactionStatus.PENDING,
        paymentMethod: CheckoutMethod.ONLINE,
        transaction: online,
      });
    }
    if (transfer && transfer.payerId.toString() === payerId) {
      attempts.push({
        status: PARTNER_STATUS[transfer.status] ?? TransactionStatus.PENDING,
        paymentMethod: CheckoutMethod.TRANSFER,
        transaction: transfer,
      });
    }
    return attempts;
  }
}

// Partner statuses are reported the same way as Flutterwave ones
const PARTNER_STATUS: Record<string, TransactionStatus> = {
  [PaymentStatus.SUCCESS]: TransactionStatus.SUCCESSFUL,
  [PaymentStatus.PENDING]: TransactionStatus.PENDING,
  [PaymentStatus.FAILED]: TransactionStatus.FAILED,
};

const createdAt = ({ transaction }: IPaymentStatus): number =>
  new Date((transaction as { createdAt?: Date }).createdAt ?? 0).getTime();
