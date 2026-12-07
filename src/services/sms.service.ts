import axios from "axios";
import { ISmtp2goConfig } from "../config/env";
import { SmsDeliveryError } from "../errors/error";

const SMTP2GO_TIMEOUT_MS = 15_000;
const NIGERIA_COUNTRY_CODE = "234";

export interface ISmsService {
  sendPhoneVerificationCode(phone: string, otp: string): Promise<void>;
}

// Applicants register local numbers like 08012345678; SMTP2GO needs the country code
const toInternationalNumber = (phone: string): string => {
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("0")) return `+${NIGERIA_COUNTRY_CODE}${digits.slice(1)}`;
  return `+${digits}`;
};

// Unlike emails, SMS sends are awaited: the applicant is waiting for the code, so a failed send
// is reported to them instead of only being logged.
export class SmsService implements ISmsService {
  constructor(private readonly config: ISmtp2goConfig) {}

  public async sendPhoneVerificationCode(phone: string, otp: string): Promise<void> {
    await this.send(phone, `Your LGA Certificate phone verification code is ${otp}. It expires in 10 minutes.`);
  }

  // Called with axios directly rather than the shared HttpClient, which would store the OTP in request dumps
  private async send(phone: string, content: string): Promise<void> {
    if (!this.config.apiKey) throw new SmsDeliveryError(new Error("SMS is not configured: set SMTP2GO_KEY"));

    const payload = {
      destination: [toInternationalNumber(phone)],
      content,
      ...(this.config.smsSender && { sender: this.config.smsSender }),
    };

    let message;
    try {
      const response = await axios.post(`${this.config.apiUrl}/sms/send`, payload, {
        headers: { "X-Smtp2go-Api-Key": this.config.apiKey, "Content-Type": "application/json" },
        timeout: SMTP2GO_TIMEOUT_MS,
      });
      message = response.data?.data?.messages?.[0];
    } catch (error) {
      // Rethrown without the axios error, whose request config holds the API key
      const reason = axios.isAxiosError(error) ? (error.response?.data?.data?.error ?? error.message) : error;
      throw new SmsDeliveryError(new Error(`SMTP2GO SMS request failed: ${reason}`));
    }

    if (!message || ["failed", "rejected", "cancelled", "expired"].includes(message.status)) {
      throw new SmsDeliveryError(new Error(`SMTP2GO did not accept the SMS: ${JSON.stringify(message ?? null)}`));
    }
  }
}
