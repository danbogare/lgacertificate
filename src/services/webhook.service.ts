import { IPartnerTransaction, PaymentStatus } from "../models/partnerTransaction.model";
import { TransactionType } from "../models/transaction.model";
import { IPartnerTransactionRepository } from "../repositories/partnerTransaction.repository";
import { IApplicationRepository } from "../repositories/application.repository";
import { ICertificateRepository } from "../repositories/certificate.repository";
import { IApplicationService } from "./application.service";
import { ICertificateService } from "./certificate.service";
import { IPartnerPaymentService } from "./partner-payment.service";
import { IPaymentService } from "./payment.service";
import { BadRequestError } from "../errors/error";

export interface IWebhookService {
  processPartnerEvent(payload: any): Promise<void>;
  processFlutterwaveEvent(payload: any): Promise<void>;
}

export class WebhookService implements IWebhookService {
  constructor(
    private readonly partnerTransactionRepository: IPartnerTransactionRepository,
    private readonly applicationRepository: IApplicationRepository,
    private readonly certificateRepository: ICertificateRepository,
    private readonly applicationService: IApplicationService,
    private readonly certificateService: ICertificateService,
    private readonly partnerPaymentService: IPartnerPaymentService,
    private readonly paymentService: IPaymentService
  ) {}

  // The only place online payments are settled; Flutterwave's redirect goes straight to the frontend.
  // Whatever the body says, the charge is confirmed with Flutterwave's verify API before anything is paid.
  public async processFlutterwaveEvent(payload: any): Promise<void> {
    if (payload?.event !== "charge.completed") {
      console.log(`Unhandled Flutterwave event: ${payload?.event}`);
      return;
    }

    const transactionRef = payload.data?.tx_ref;
    const transactionId = Number(payload.data?.id);
    if (!transactionRef || !Number.isInteger(transactionId)) {
      console.error("Flutterwave charge.completed event is missing tx_ref or id");
      return;
    }

    let verification;
    try {
      verification = await this.paymentService.verifyFlutterwaveWebhook(String(transactionRef), transactionId);
    } catch (error) {
      // Failed, pending or mismatched charges are already recorded; a retry wouldn't change the outcome.
      // Provider errors still throw so Flutterwave retries later.
      if (error instanceof BadRequestError) {
        console.warn(`Flutterwave charge ${transactionId} (${transactionRef}) not settled: ${error.message}`);
        return;
      }
      throw error;
    }

    if (!verification) {
      console.error(`No transaction matches Flutterwave reference ${transactionRef}`);
      return;
    }
    // Flutterwave delivered the same event more than once
    if (verification.alreadyVerified) return;

    if (verification.transaction.transactionType === TransactionType.APPLICATION) {
      await this.applicationService.completeOnlinePayment(verification);
    } else {
      await this.certificateService.completeOnlinePayment(verification);
    }
  }

  // A transfer is matched to its transaction by the dynamic account number (stored as paymentRef) and account name.
  public async processPartnerEvent(payload: any): Promise<void> {
    const data = payload?.data;
    console.log(
      "[partner-webhook] event",
      JSON.stringify({
        eventType: payload?.eventType,
        status: payload?.status,
        payloadKeys: Object.keys(payload ?? {}),
        dataKeys: Object.keys(data ?? {}),
        referenceID: data?.referenceID,
        referenceId: data?.referenceId,
        sessionId: data?.sessionId,
        amount: data?.amount,
        beneficiaryAccountNumber: data?.beneficiaryAccountNumber,
        beneficiaryAccountName: data?.beneficiaryAccountName,
        transactionDate: data?.transactionDate,
      })
    );

    if (payload.eventType !== "INFLOW_PAYMENT_SUCCESS") {
      console.log(`Unhandled eventType: ${payload.eventType}`);
      return;
    }

    if (!data) throw new Error("Missing payload data");
    if (!data.referenceID) throw new Error("Missing payment reference");
    if (!data.beneficiaryAccountName) throw new Error("Missing beneficiary account name");
    if (!data.beneficiaryAccountNumber) throw new Error("Missing beneficiary account number");

    // Settled transactions never match, so repeated deliveries of the same event are ignored
    const transaction = await this.findTransactionForTransfer(
      String(data.beneficiaryAccountNumber).trim(),
      data.beneficiaryAccountName
    );
    if (!transaction) {
      console.error(
        `No partner transaction matches account ${data.beneficiaryAccountNumber} (reference ${data.referenceID})`
      );
      return;
    }
    console.log(
      "[partner-webhook] matched transaction",
      JSON.stringify({
        id: transaction._id,
        status: transaction.status,
        amount: transaction.amount,
        paymentRef: transaction.paymentRef,
        accountName: transaction.accountName,
        transactionType: transaction.transactionType,
      })
    );

    // Throwing makes the partner retry later; the transaction stays open so a retry can still settle it
    if (!(await this.isConfirmedByPartner(data))) {
      throw new Error(`Partner could not confirm transfer ${data.referenceID} to account ${data.beneficiaryAccountNumber}`);
    }

    transaction.status = PaymentStatus.SUCCESS;
    transaction.metadata = {
      publishers: payload.publishers,
      transactionDate: data.transactionDate,
      originatingAccountNumber: data.originatingAccountNumber,
      originatingAccountName: data.originatingAccountName,
      status: payload.status,
      channel: payload.channel,
      sessionId: data.sessionId,
      referenceID: data.referenceID,
      beneficiaryAccountName: data.beneficiaryAccountName,
      beneficiaryAccountNumber: data.beneficiaryAccountNumber,
      eventType: payload.eventType || "",
    };
    transaction.settledAt = new Date();
    await this.partnerTransactionRepository.save(transaction);

    // Older transactions were saved without transactionType, so the linked id decides
    if (transaction.applicationId) {
      const application = await this.applicationRepository.findById(transaction.applicationId);
      if (!application) {
        console.error(`Partner payment ${transaction._id} settled but application ${transaction.applicationId} was not found`);
        return;
      }

      if (this.applicationService.markAsPaid(application)) {
        await this.applicationRepository.save(application);
        await this.applicationService.sendAwaitingApprovalEmail(application);
      } else {
        console.error(`Partner payment ${transaction._id} is for an application already paid for; refund needed`);
      }
    } else {
      const certificate = await this.certificateRepository.findById(transaction.certificateId);
      if (!certificate) {
        console.error(`Partner payment ${transaction._id} settled but certificate ${transaction.certificateId} was not found`);
        return;
      }
      if (certificate.isVerificationCodeGenerated) {
        console.error(`Partner payment ${transaction._id} is for a verification already paid for; refund needed`);
        return;
      }

      this.certificateService.applyVerificationPayment(certificate);
      await this.certificateRepository.save(certificate);
    }
  }

  // The signature proves the partner sent the event; the requery proves the money actually arrived.
  // The docs key requery by the NIP session id while the webhook also carries referenceID, so both are tried.
  // A record only counts if it is successful and was paid into the account we issued.
  private async isConfirmedByPartner(data: any): Promise<boolean> {
    const accountNumber = String(data.beneficiaryAccountNumber).trim();
    const candidateIds = [...new Set([data.referenceID, data.sessionId].filter(Boolean).map(String))];

    for (const transactionId of candidateIds) {
      const response = await this.partnerPaymentService.requery(transactionId);
      console.log("[partner-webhook] requery", JSON.stringify({ transactionId, response }));
      const record = response?.success ? response.data : undefined;
      if (!record) continue;

      const confirmed =
        String(record.status).toUpperCase() === "SUCCESSFUL" &&
        String(record.receiverDetails?.accountNumber ?? "").trim() === accountNumber;
      console.log(
        "[partner-webhook] requery decision",
        JSON.stringify({
          transactionId,
          confirmed,
          recordStatus: record.status,
          receiverAccountNumber: record.receiverDetails?.accountNumber,
          expectedAccountNumber: accountNumber,
          recordAmount: record.amount,
        })
      );
      return confirmed;
    }
    return false;
  }

  // Prefers the open payment on this account. A transfer that lands after its payment expired is matched to
  // the expired transaction with the same account name, so a rotated account number never settles another
  // applicant's payment.
  private async findTransactionForTransfer(
    accountNumber: string,
    accountName: unknown
  ): Promise<IPartnerTransaction | null> {
    const pending = await this.partnerTransactionRepository.findPendingByPaymentRef(accountNumber);
    if (pending && isSameAccountName(pending.accountName, accountName)) return pending;

    const expired = await this.partnerTransactionRepository.findExpiredByPaymentRef(accountNumber);
    return expired.find((transaction) => isSameAccountName(transaction.accountName, accountName)) ?? null;
  }
}

const normalizeAccountName = (name: string): string => name.trim().replace(/\s+/g, " ").toLowerCase();

const isSameAccountName = (stored: string | undefined, received: unknown): boolean =>
  !!stored && typeof received === "string" && normalizeAccountName(stored) === normalizeAccountName(received);
