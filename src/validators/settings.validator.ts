import Joi from "joi";

const nairaAmount = Joi.number().precision(2);

const processingChargeSchema = Joi.object().keys({
  percent: Joi.number().min(0).max(99).precision(2),
  flat: nairaAmount.min(0),
  // null removes the cap
  cap: nairaAmount.min(0).allow(null),
  vatPercent: Joi.number().min(0).max(100).precision(2),
});

// Partial update: any field left out keeps its current value
export const updatePaymentSettingsSchema = Joi.object()
  .keys({
    applicationAmount: nairaAmount.min(1),
    certificateAmount: nairaAmount.min(1),
    platformFee: nairaAmount.min(0),
    flutterwave: processingChargeSchema.min(1),
    partner: processingChargeSchema.min(1),
  })
  .min(1);
