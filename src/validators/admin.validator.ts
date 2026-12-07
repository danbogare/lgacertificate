import Joi from "joi";
import { escapeHtml, passwordRule, rejectSpecialCharacters } from "./common.validator";

export const createAdminSchema = Joi.object().keys({
  firstName: Joi.string().custom(rejectSpecialCharacters).required(),
  lastName: Joi.string().custom(rejectSpecialCharacters).required(),
  email: Joi.string().email().required(),
  position: Joi.string().custom(rejectSpecialCharacters).required(),
  staffID: Joi.string().custom(rejectSpecialCharacters).required(),
  lga: Joi.string().required(),
  phone: Joi.string().pattern(/^\d{10,15}$/).required(),
});

export const changePasswordSchema = Joi.object().keys({
  // Existing passwords may be shorter than the current rule, so only the new one is checked
  oldPassword: Joi.string().required(),
  newPassword: passwordRule,
  confirmNewPassword: Joi.string().valid(Joi.ref("newPassword")).required().messages({
    "any.only": "Confirm password does not match password",
  }),
});

export const rejectionReasonSchema = Joi.object().keys({
  rejectionReason: Joi.string().min(10).custom(escapeHtml).optional(),
});
