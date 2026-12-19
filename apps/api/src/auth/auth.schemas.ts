import { z } from 'zod';
import { PASSWORD_MAX_LENGTH } from './password.service.js';

export const loginSchema = z.object({
  email: z.string().trim().max(254).pipe(z.email('Enter a valid email address')),
  // Length is only bounded here; the password policy applies when one is set.
  password: z.string().min(1, 'Enter your password').max(PASSWORD_MAX_LENGTH * 4),
});

export type LoginBody = z.infer<typeof loginSchema>;
