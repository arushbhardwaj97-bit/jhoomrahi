const { z } = require('zod');

const emailField = z
  .string({ required_error: 'Email is required' })
  .trim()
  .toLowerCase()
  .email('Please provide a valid email address');

const passwordField = z
  .string({ required_error: 'Password is required' })
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password cannot exceed 128 characters');

const securityQuestionField = (label) =>
  z
    .string({ required_error: `${label} is required` })
    .trim()
    .min(5, `Please select ${label.toLowerCase()}`)
    .max(200, `${label} cannot exceed 200 characters`);

const securityAnswerField = (label) =>
  z
    .string({ required_error: `${label} is required` })
    .trim()
    .min(1, `${label} cannot be empty`)
    .max(120, `${label} cannot exceed 120 characters`);

const registerSchema = z
  .object({
    name: z
      .string({ required_error: 'Name is required' })
      .trim()
      .min(2, 'Name must be at least 2 characters')
      .max(80, 'Name cannot exceed 80 characters'),
    email: emailField,
    password: passwordField,
    role: z.enum(['STUDENT', 'PROFESSIONAL', 'OWNER']).optional().default('STUDENT'),
    city: z.string().trim().min(2).max(80).optional(),
    avatar: z.string().url('Avatar must be a valid URL').optional(),
    securityQuestion1: securityQuestionField('Security question 1'),
    securityAnswer1: securityAnswerField('Security answer 1'),
    securityQuestion2: securityQuestionField('Security question 2'),
    securityAnswer2: securityAnswerField('Security answer 2'),
  })
  .strict()
  .refine((data) => data.securityQuestion1 !== data.securityQuestion2, {
    message: 'Please choose two different security questions',
    path: ['securityQuestion2'],
  });

const loginSchema = z
  .object({
    email: emailField,
    password: z
      .string({ required_error: 'Password is required' })
      .min(1, 'Password is required'),
  })
  .strict();

const forgotPasswordQuestionsSchema = z
  .object({
    email: emailField,
  })
  .strict();

const verifySecurityAnswersSchema = z
  .object({
    email: emailField,
    securityAnswer1: securityAnswerField('Security answer 1'),
    securityAnswer2: securityAnswerField('Security answer 2'),
  })
  .strict();

const resetPasswordSchema = z
  .object({
    resetToken: z
      .string({ required_error: 'Reset token is required' })
      .min(1, 'Reset token is required'),
    newPassword: passwordField,
  })
  .strict();

module.exports = {
  registerSchema,
  loginSchema,
  forgotPasswordQuestionsSchema,
  verifySecurityAnswersSchema,
  resetPasswordSchema,
};
