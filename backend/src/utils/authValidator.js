const { z } = require('zod');

const registerSchema = z
  .object({
    name: z
      .string({ required_error: 'Name is required' })
      .trim()
      .min(2, 'Name must be at least 2 characters')
      .max(80, 'Name cannot exceed 80 characters'),
    email: z
      .string({ required_error: 'Email is required' })
      .trim()
      .toLowerCase()
      .email('Please provide a valid email address'),
    password: z
      .string({ required_error: 'Password is required' })
      .min(8, 'Password must be at least 8 characters')
      .max(128, 'Password cannot exceed 128 characters'),
    role: z.enum(['STUDENT', 'PROFESSIONAL', 'OWNER']).optional().default('STUDENT'),
    city: z.string().trim().min(2).max(80).optional(),
    avatar: z.string().url('Avatar must be a valid URL').optional(),
    signupToken: z.string().min(1, 'Signup token is invalid').optional(),
  })
  .strict();

const loginSchema = z
  .object({
    email: z
      .string({ required_error: 'Email is required' })
      .trim()
      .toLowerCase()
      .email('Please provide a valid email address'),
    password: z
      .string({ required_error: 'Password is required' })
      .min(1, 'Password is required'),
  })
  .strict();

const emailField = z
  .string({ required_error: 'Email is required' })
  .trim()
  .toLowerCase()
  .email('Please provide a valid email address');

const otpField = z
  .string({ required_error: 'OTP code is required' })
  .trim()
  .regex(/^\d{6}$/, 'OTP must be a valid 6-digit code');

const sendOtpSchema = z
  .object({
    email: emailField,
    purpose: z.enum(['signup', 'login']).optional(),
  })
  .strict();

const verifyOtpSchema = z
  .object({
    email: emailField,
    otp: otpField.optional(),
    otpCode: otpField.optional(),
  })
  .strict()
  .refine((data) => Boolean(data.otp || data.otpCode), {
    message: 'OTP code is required',
    path: ['otp'],
  });

const loginOtpSchema = z
  .object({
    email: emailField,
    otp: otpField.optional(),
    otpCode: otpField.optional(),
  })
  .strict()
  .refine((data) => Boolean(data.otp || data.otpCode), {
    message: 'OTP code is required',
    path: ['otp'],
  });

module.exports = {
  registerSchema,
  loginSchema,
  sendOtpSchema,
  verifyOtpSchema,
  loginOtpSchema,
};
